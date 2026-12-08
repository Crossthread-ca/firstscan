// The watch list: every variable of the running PLC as a tree with live values.
// BOOLs toggle on click, other values are edited in place, and the wave button
// sends a variable to the scope.

import type { Plc, Sym } from '../engine/plc'
import { formatValue, parseValue, typeName, type Type } from '../engine/types'
import { clear, h, icon } from './dom'

export interface WatchOptions {
  isScoped: (path: string) => boolean
  toggleScope: (sym: Sym) => void
  onWrite: () => void
}

interface Row { sym: Sym; depth: number; el: HTMLElement; valueEl: HTMLElement | null; last: string; scopeBtn: HTMLElement | null }

const plottable = (t: Type) => t.k === 'bool' || t.k === 'int' || t.k === 'real' || t.k === 'time' || t.k === 'enum'
const editable = (t: Type) => t.k === 'int' || t.k === 'real' || t.k === 'time' || t.k === 'enum' || t.k === 'string'

export class Watch {
  private plc: Plc | null = null
  private rows: Row[] = []
  private expanded = new Set<string>()
  private seen = new Set<string>()
  private list: HTMLElement
  private filterEl: HTMLInputElement
  private editing: string | null = null
  private empty: HTMLElement

  constructor(private host: HTMLElement, private opts: WatchOptions) {
    this.filterEl = h('input', { id: 'watch-filter', class: 'watch-filter', type: 'search', placeholder: 'Find a variable', 'aria-label': 'Find a variable', oninput: () => this.build() })
    this.list = h('div', { class: 'watch-list', role: 'tree' })
    this.empty = h('div', { class: 'empty' })
    host.append(
      h('div', { class: 'watch-head' },
        h('div', { class: 'wcol-name' }, 'Name'), h('div', { class: 'wcol-type' }, 'Type'), h('div', { class: 'wcol-val' }, 'Value'), this.filterEl),
      this.list, this.empty)
  }

  setPlc(plc: Plc | null, message = '') {
    this.plc = plc && plc.ok ? plc : null
    this.empty.textContent = this.plc ? '' : message
    this.empty.style.display = this.plc ? 'none' : ''
    this.build()
  }

  /** Top-level programs and lists start open; so do small function blocks the first time they are seen. */
  private autoExpand(sym: Sym, depth: number) {
    if (this.seen.has(sym.path)) return
    this.seen.add(sym.path)
    if (depth === 0) this.expanded.add(sym.path)
  }

  private build() {
    clear(this.list)
    this.rows = []
    if (!this.plc) return
    const q = this.filterEl.value.trim().toLowerCase()
    const add = (syms: Sym[], depth: number) => {
      for (const sym of syms) {
        this.autoExpand(sym, depth)
        const kids = sym.children
        if (q) {
          // while filtering, show matches at any depth (bounded) with their full path
          if (sym.kind === 'var' && sym.path.toLowerCase().includes(q) && this.rows.length < 300) this.addRow(sym, 0, false, true)
          if (kids && depth < 4 && sym.type.k !== 'array') add(kids(), depth + 1)
          continue
        }
        const open = this.expanded.has(sym.path)
        this.addRow(sym, depth, open, false)
        if (kids && open) add(kids(), depth + 1)
      }
    }
    add(this.plc.symbols(), 0)
    if (q && !this.rows.length) this.list.append(h('div', { class: 'empty' }, `No variable contains “${this.filterEl.value.trim()}”.`))
    this.refresh(true)
  }

  private addRow(sym: Sym, depth: number, open: boolean, fullPath: boolean) {
    const t = sym.type
    const hasKids = !!sym.children && !(sym.kind === 'var' && (t.k === 'pointer' || t.k === 'ref' || t.k === 'itf') && !sym.get())
    const toggle = () => {
      if (this.expanded.has(sym.path)) this.expanded.delete(sym.path); else this.expanded.add(sym.path)
      this.build()
    }
    const chevron = hasKids && !fullPath
      ? h('button', { class: 'chev' + (open ? ' open' : ''), 'aria-label': open ? 'Collapse' : 'Expand', 'aria-expanded': String(open), onclick: toggle }, icon('chevron'))
      : h('span', { class: 'chev-pad' })
    const badge = sym.at ? h('span', { class: 'io-badge ' + (sym.at.startsWith('%i') ? 'in' : 'out'), title: sym.at.startsWith('%i') ? 'Input from the machine' : 'Output to the machine' }, sym.at.startsWith('%i') ? 'I' : 'Q')
      : sym.section === 'var_input' ? h('span', { class: 'sec-badge', title: 'VAR_INPUT' }, 'in')
        : sym.section === 'var_output' ? h('span', { class: 'sec-badge', title: 'VAR_OUTPUT' }, 'out')
          : sym.section === 'var_in_out' ? h('span', { class: 'sec-badge', title: 'VAR_IN_OUT' }, 'io')
            : sym.constant ? h('span', { class: 'sec-badge', title: 'CONSTANT' }, 'const') : null
    const nameEl = h('div', { class: 'wcol-name', style: { paddingLeft: 8 + depth * 16 + 'px' }, title: sym.comment ? `${sym.path}\n${sym.comment}` : sym.path },
      chevron, h('span', { class: 'wname' + (sym.kind !== 'var' ? ' root' : ''), ondblclick: hasKids ? toggle : null }, fullPath ? sym.path : sym.name), badge)
    const typeText = sym.kind === 'gvl' ? 'global variables' : sym.kind === 'program' ? 'PROGRAM' : typeName(t)
    const typeEl = h('div', { class: 'wcol-type', title: typeText }, typeText)
    let valueEl: HTMLElement | null = null
    let scopeBtn: HTMLElement | null = null
    const valCell = h('div', { class: 'wcol-val' })
    if (sym.kind === 'var') {
      if (t.k === 'bool') {
        valueEl = h('button', {
          class: 'bv', title: sym.set && !sym.constant ? 'Click to switch' : '', disabled: !sym.set || sym.constant,
          onclick: () => { if (sym.set) { sym.set(!sym.get()); this.opts.onWrite(); this.refresh(true) } },
        })
      } else if (editable(t) && sym.set && !sym.constant) {
        valueEl = h('button', { class: 'val editable', title: 'Click to change the value', onclick: () => this.edit(sym, valCell) })
      } else valueEl = h('span', { class: 'val' })
      valCell.append(valueEl)
      if (sym.comment) valCell.append(h('span', { class: 'wcomment' }, sym.comment))
      if (plottable(t)) {
        scopeBtn = h('button', { class: 'scope-btn', title: 'Show in the scope', 'aria-label': `Show ${sym.name} in the scope`, onclick: () => { this.opts.toggleScope(sym); this.syncScopeButtons() } }, icon('wave'))
        valCell.append(scopeBtn)
      }
    }
    const el = h('div', { class: 'wrow' + (sym.kind !== 'var' ? ' wroot' : ''), role: 'treeitem' }, nameEl, typeEl, valCell)
    this.list.append(el)
    this.rows.push({ sym, depth, el, valueEl, last: '\u0000', scopeBtn })
  }

  syncScopeButtons() {
    for (const r of this.rows) if (r.scopeBtn) r.scopeBtn.classList.toggle('on', this.opts.isScoped(r.sym.path))
  }

  private edit(sym: Sym, cell: HTMLElement) {
    if (this.editing) return
    this.editing = sym.path
    const current = formatValue(sym.type, sym.get())
    const input = h('input', { class: 'val-input', id: 'watch-edit', value: sym.type.k === 'string' ? String(sym.get() ?? '') : current, 'aria-label': `New value for ${sym.name}`, spellcheck: false })
    const err = h('span', { class: 'val-err' })
    const row = this.rows.find(r => r.sym === sym)
    const old = row?.valueEl
    const done = () => {
      this.editing = null
      input.remove(); err.remove()
      if (old) old.style.display = ''
      this.refresh(true)
    }
    const commit = () => {
      const r = parseValue(sym.type, input.value)
      if (!r.ok) { err.textContent = r.error; input.classList.add('bad'); return }
      sym.set!(r.value)
      this.opts.onWrite()
      done()
    }
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit() }
      else if (e.key === 'Escape') { e.preventDefault(); done() }
    })
    input.addEventListener('blur', () => { if (this.editing === sym.path) done() })
    if (old) old.style.display = 'none'
    cell.prepend(input, err)
    input.focus()
    input.select()
  }

  /** Update the values of the rows on screen. */
  refresh(force = false) {
    if (!this.plc) return
    for (const r of this.rows) {
      if (!r.valueEl) continue
      let v: any
      try { v = r.sym.get() } catch { v = undefined }
      const t = r.sym.type
      const text = v === undefined ? '' : formatValue(t, v)
      if (!force && text === r.last) continue
      r.last = text
      if (t.k === 'bool') {
        r.valueEl.textContent = text
        r.valueEl.classList.toggle('on', !!v)
      } else r.valueEl.textContent = text
    }
    if (force) this.syncScopeButtons()
  }
}
