// The panel on the left while a folder is open: the files of the project as a tree, and search.

import type { ProjectFile } from '../engine/loader'
import { clear, h, icon } from '../ui/dom'
import { searchFiles, symbolsIn, type Hit } from './symbols'
import type { Workspace } from './workspace'

export interface ExplorerHost {
  idOf(f: ProjectFile): string
  open(id: string, pos?: number, end?: number): void
  add(folder?: string): void
  rename(name: string): void
  remove(name: string): void
  close(): void
  /** 2 for errors, 1 for warnings. */
  level(id: string): number
}

interface Node { folders: Map<string, Node>; files: { id: string; f: ProjectFile; own: boolean; outside?: boolean }[] }
const node = (): Node => ({ folders: new Map(), files: [] })
const LIBS = 'Libraries (read-only)'

const KIND: [RegExp, string, string][] = [
  [/^\s*(?:\{[^}]*\}\s*)*PROGRAM\b/i, 'P', 'Program'], [/^\s*(?:\{[^}]*\}\s*)*FUNCTION_BLOCK\b/i, 'FB', 'Function block'], [/^\s*(?:\{[^}]*\}\s*)*FUNCTION\b/i, 'F', 'Function'],
  [/^\s*(?:\{[^}]*\}\s*)*INTERFACE\b/i, 'I', 'Interface'], [/^\s*(?:\{[^}]*\}\s*)*TYPE\b/i, 'T', 'Type'], [/^\s*(?:\{[^}]*\}\s*)*VAR_GLOBAL\b/i, 'G', 'Global variables'],
]
const kindOf = (text: string) => {
  const bare = text.replace(/^(?:\s|\/\/[^\n]*\n|\(\*[\s\S]*?\*\))+/, '')
  return KIND.find(([re]) => re.test(bare)) ?? [null, '·', 'File']
}

export class Explorer {
  el = h('div', { class: 'card explorer' })
  private body = h('div', { class: 'ex-body' })
  private pane: 'files' | 'search' = 'files'
  private open = new Set<string>()      // folders and files that were opened
  private closed = new Set<string>()
  private ws: Workspace | null = null
  private active = ''
  private query = ''
  private whole = false
  private key = ''
  private searchTimer = 0

  constructor(private host: ExplorerHost) {}

  show(ws: Workspace | null, active: string) {
    if (ws !== this.ws) { this.open.clear(); this.closed.clear(); this.query = ''; this.pane = 'files'; this.key = '' }
    this.ws = ws
    this.active = active
    this.el.hidden = !ws
    if (ws) this.paint()
  }
  search(query: string, whole: boolean) {
    this.pane = 'search'; this.query = query; this.whole = whole; this.key = ''
    this.paint()
    const input = this.el.querySelector<HTMLInputElement>('#ex-query')
    input?.focus(); input?.select()
  }
  /** The files changed: paint again, but only when something in the picture did. */
  private paint() {
    const ws = this.ws!
    const key = this.pane + '|' + this.active + '|' + ws.files.map(f => { const id = this.host.idOf(f); return id + (f.library ? '' : (ws.dirty(f.name) ? '*' : '') + this.host.level(id) + (this.open.has(id) ? symbolsIn(f.text).filter(s => s.owner && !s.member).map(s => s.name + s.pos).join() : '')) }).join(';')
    if (key === this.key) return
    this.key = key
    if (this.pane === 'search' && this.el.contains(document.activeElement) && this.el.querySelector('#ex-query')) { this.results(); return }
    clear(this.el)
    const tab = (id: typeof this.pane, label: string) => h('button', { class: 'tool-tab' + (this.pane === id ? ' active' : ''), role: 'tab', 'aria-selected': String(this.pane === id), onclick: () => { this.pane = id; this.key = ''; this.paint(); if (id === 'search') this.el.querySelector<HTMLInputElement>('#ex-query')?.focus() } }, label)
    this.el.append(
      h('div', { class: 'ex-head' },
        h('span', { class: 'ex-title', title: ws.project || ws.disk.name }, ws.title),
        h('button', { class: 'btn ghost icon-only small', title: 'Add a file', 'aria-label': 'Add a file', onclick: () => this.host.add() }, icon('plus')),
        h('button', { class: 'btn ghost icon-only small', title: 'Close this folder', 'aria-label': 'Close this folder', onclick: () => this.host.close() }, icon('close'))),
      h('div', { class: 'tool-tabs', role: 'tablist' }, tab('files', 'Files'), tab('search', 'Search')),
      this.body)
    if (this.pane === 'files') this.tree()
    else this.searchPane()
  }

  // ───── files
  private tree() {
    const ws = this.ws!, top = node()
    const into = (path: string[], root = top) => { let n = root; for (const p of path) { let c = n.folders.get(p); if (!c) n.folders.set(p, c = node()); n = c } return n }
    for (const f of ws.files) {
      const id = this.host.idOf(f), u = f.library ? undefined : ws.units.get(f.name)
      if (u) into(ws.inProject(u.disk.path).split('/').slice(0, -1)).files.push({ id, f, own: true })
      else if (f.library) into([LIBS, f.library]).files.push({ id, f, own: false })
      else into(['From the TwinCAT project']).files.push({ id, f, own: false })
    }
    const scroll = this.body.scrollTop
    clear(this.body)
    const list = h('div', { class: 'ex-tree', role: 'tree' })
    this.level(top, '', 0, list, true)
    if (!ws.files.length) list.append(h('div', { class: 'empty' }, h('p', null, 'There are no files here yet.'), h('button', { class: 'btn small', onclick: () => this.host.add() }, icon('plus'), 'Add a file')))
    this.body.append(list)
    this.body.scrollTop = scroll
  }
  private flip(id: string, now: boolean) { this.open.delete(id); this.closed.delete(id); (now ? this.closed : this.open).add(id); this.key = ''; this.paint() }
  private level(n: Node, prefix: string, depth: number, out: HTMLElement, own: boolean) {
    const pad = (d: number) => ({ paddingLeft: 6 + d * 13 + 'px' })
    const names = [...n.folders.keys()].sort((a, b) => (a === LIBS ? 1 : b === LIBS ? -1 : a.localeCompare(b, 'en', { sensitivity: 'base' })))
    for (const name of names) {
      const id = 'dir:' + prefix + name, mine = own && name !== LIBS && name !== 'From the TwinCAT project'
      const isOpen = this.open.has(id) || (mine && !this.closed.has(id))
      out.append(h('div', { class: 'ex-row', style: pad(depth), role: 'treeitem', 'aria-expanded': String(isOpen) },
        h('button', { class: 'ex-name dir', onclick: () => this.flip(id, isOpen) }, h('span', { class: 'chev' + (isOpen ? ' open' : '') }, icon('chevron')), h('span', { class: 'label' }, name)),
        mine ? h('button', { class: 'ex-act', title: `Add a file in ${name}`, 'aria-label': `Add a file in ${name}`, onclick: () => this.host.add(prefix + name) }, icon('plus')) : null))
      if (isOpen) this.level(n.folders.get(name)!, prefix + name + '/', depth + 1, out, mine)
    }
    for (const { id, f, own: mine } of n.files.sort((a, b) => a.f.name.localeCompare(b.f.name, 'en', { sensitivity: 'base' }))) {
      const [, badge, what] = kindOf(f.text)
      const parts = symbolsIn(f.text).filter(s => /^(method|property|action)$/.test(s.kind))
      const isOpen = this.open.has(id), level = this.host.level(id), dirty = mine && this.ws!.dirty(f.name)
      out.append(h('div', { class: 'ex-row' + (id === this.active ? ' active' : ''), style: pad(depth), role: 'treeitem', 'aria-selected': String(id === this.active) },
        parts.length ? h('button', { class: 'chev' + (isOpen ? ' open' : ''), 'aria-label': isOpen ? 'Hide its methods' : 'Show its methods', onclick: () => this.flip(id, isOpen) }, icon('chevron')) : h('span', { class: 'chev-pad' }),
        h('button', { class: 'ex-name' + (level === 2 ? ' bad' : level === 1 ? ' warn' : ''), title: `${what}${f.path ? '\n' + f.path : ''}`, onclick: () => this.host.open(id) },
          h('span', { class: 'kind k-' + badge.toLowerCase() }, badge), h('span', { class: 'label' }, f.name), dirty ? h('span', { class: 'unsaved', title: 'Not saved yet' }) : null),
        mine ? h('button', { class: 'ex-act', title: `Rename ${f.name}`, 'aria-label': `Rename ${f.name}`, onclick: () => this.host.rename(f.name) }, icon('pencil')) : null,
        mine ? h('button', { class: 'ex-act', title: `Delete ${f.name}`, 'aria-label': `Delete ${f.name}`, onclick: () => this.host.remove(f.name) }, icon('trash')) : null))
      if (isOpen) for (const s of parts) out.append(h('div', { class: 'ex-row part', style: pad(depth + 1), role: 'treeitem' }, h('span', { class: 'chev-pad' }), h('button', { class: 'ex-name', title: s.kind, onclick: () => this.host.open(id, s.pos, s.end) }, h('span', { class: 'label' }, s.name))))
    }
  }

  // ───── search
  private searchPane() {
    clear(this.body)
    const input = h('input', { id: 'ex-query', class: 'text-input', type: 'search', placeholder: 'Search all files', 'aria-label': 'Search all files', value: this.query, spellcheck: false,
      oninput: () => { this.query = input.value; clearTimeout(this.searchTimer); this.searchTimer = window.setTimeout(() => this.results(), 120) } })
    this.body.append(
      h('div', { class: 'ex-search' }, input, h('label', { class: 'ex-check' }, h('input', { type: 'checkbox', id: 'ex-whole', checked: this.whole, onchange: (e: Event) => { this.whole = (e.target as HTMLInputElement).checked; this.results() } }), 'Whole words')),
      h('div', { class: 'ex-hits' }))
    this.results()
  }
  private results() {
    const host = this.body.querySelector('.ex-hits')
    if (!host) return
    clear(host)
    const q = this.query.trim()
    if (!q) return
    const files = this.ws!.files.map(f => ({ id: this.host.idOf(f), name: f.name, text: f.text, library: f.library }))
    files.sort((a, b) => +!!a.library - +!!b.library)
    const hits = searchFiles(files, q, this.whole, 500)
    host.append(h('div', { class: 'ex-count' }, hits.length ? `${hits.length >= 500 ? 'The first 500' : hits.length} result${hits.length === 1 ? '' : 's'}` : 'Nothing found'))
    let last = ''
    for (const x of hits) {
      if (x.file !== last) { last = x.file; host.append(h('div', { class: 'ex-file' }, x.file)) }
      host.append(h('button', { class: 'ex-hit', title: `Line ${x.line}`, onclick: () => this.host.open(x.file, x.pos, x.end) }, h('span', { class: 'n' }, String(x.line)), this.marked(x)))
    }
  }
  private marked(x: Hit) {
    const at = x.text.toLowerCase().indexOf(this.query.trim().toLowerCase()), cut = Math.max(0, at - 24), end = at + (x.end - x.pos)
    return h('span', { class: 'line' }, (cut ? '…' : '') + x.text.slice(cut, at).replace(/^\s+/, ''), h('mark', null, x.text.slice(at, end)), x.text.slice(end, end + 80))
  }
}
