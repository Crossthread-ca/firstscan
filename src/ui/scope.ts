// The scope: a timing diagram of chosen variables, sampled once per PLC cycle.
// BOOLs are drawn as logic lanes, numbers as stepped traces with their own scale.

import type { Sym } from '../engine/plc'
import { formatValue, type Type } from '../engine/types'
import { clear, h, icon } from './dom'

const CAP = 12000
const LANE_BOOL = 34
const LANE_NUM = 78
const GAP = 8
const AXIS_H = 22

interface Signal {
  path: string
  name: string
  type: Type
  get: (() => any) | null
  buf: Float64Array
  color: string
  label: HTMLElement
  valueEl: HTMLElement
}

export interface ScopeOptions { onChange: () => void }

export class Scope {
  private sigs: Signal[] = []
  private times = new Float64Array(CAP)
  private head = 0
  private count = 0
  private windowMs = 10000
  private canvas: HTMLCanvasElement
  private labels: HTMLElement
  private body: HTMLElement
  private emptyEl: HTMLElement
  private cursorX: number | null = null
  private colors = { ink: '#000', ink3: '#888', line: '#ddd', on: '#16d', onBg: '#def', panel: '#fff', accent: '#f60', run: '#192', stop: '#d33', warn: '#b70' }
  private dirty = true
  private lastW = 0
  private lastH = 0

  constructor(private host: HTMLElement, private opts: ScopeOptions) {
    const win = h('select', { id: 'scope-window', class: 'mini-select', 'aria-label': 'Time span shown', onchange: (e: Event) => { this.windowMs = +(e.target as HTMLSelectElement).value; this.dirty = true } },
      ...[[2000, '2 s'], [5000, '5 s'], [10000, '10 s'], [30000, '30 s'], [60000, '60 s']].map(([v, l]) => h('option', { value: v, selected: v === this.windowMs }, String(l))))
    this.canvas = h('canvas', { class: 'scope-canvas' })
    this.labels = h('div', { class: 'scope-labels' })
    this.body = h('div', { class: 'scope-body' }, this.labels, h('div', { class: 'scope-plot' }, this.canvas))
    this.emptyEl = h('div', { class: 'empty' },
      h('p', null, 'Nothing is being recorded yet.'),
      h('p', null, 'Open the Watch tab and press the ', h('span', { class: 'inline-ico' }, icon('wave')), ' button next to a variable to draw it here.'))
    host.append(
      h('div', { class: 'scope-head' }, h('label', { for: 'scope-window' }, 'Span'), win,
        h('button', { class: 'btn ghost small', onclick: () => this.clearData() }, 'Clear'),
        h('span', { class: 'scope-hint' }, 'One sample per PLC cycle')),
      this.body, this.emptyEl)
    this.canvas.addEventListener('mousemove', e => { this.cursorX = e.offsetX; this.dirty = true })
    this.canvas.addEventListener('mouseleave', () => { this.cursorX = null; this.dirty = true })
    this.readColors()
    this.syncEmpty()
  }

  readColors() {
    const cs = getComputedStyle(document.documentElement)
    const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d
    this.colors = {
      ink: v('--ink', '#000'), ink3: v('--ink-3', '#888'), line: v('--line', '#ddd'), on: v('--true', '#16d'), onBg: v('--true-bg', '#def'),
      panel: v('--panel', '#fff'), accent: v('--accent', '#f60'), run: v('--run', '#192'), stop: v('--stop', '#d33'), warn: v('--warn', '#b70'),
    }
    this.sigs.forEach((s, i) => { s.color = this.pick(i, s.type); (s.label.querySelector('.swatch') as HTMLElement).style.background = s.color })
    this.dirty = true
  }

  private pick(i: number, t: Type): string {
    if (t.k === 'bool') return this.colors.on
    const c = this.colors
    // numbers get their own colours, counted among the numeric traces only
    const n = this.sigs.slice(0, i).filter(s => s.type.k !== 'bool').length
    return [c.accent, c.run, '#9b6bdf', '#17a2b8', c.warn, c.stop][n % 6]
  }

  has(path: string) { return this.sigs.some(s => s.path === path) }
  paths() { return this.sigs.map(s => s.path) }

  add(sym: Sym) {
    if (this.has(sym.path)) return
    const valueEl = h('span', { class: 'scope-val' })
    const label = h('div', { class: 'scope-label', style: { height: (sym.type.k === 'bool' ? LANE_BOOL : LANE_NUM) + 'px' } },
      h('span', { class: 'swatch' }),
      h('span', { class: 'scope-name', title: sym.path }, sym.path.replace(/^MAIN\./i, '')),
      valueEl,
      h('button', { class: 'x', title: 'Stop recording', 'aria-label': `Remove ${sym.name} from the scope`, onclick: () => { this.remove(sym.path); this.opts.onChange() } }, icon('close')))
    const buf = new Float64Array(CAP).fill(NaN)
    const sig: Signal = { path: sym.path, name: sym.name, type: sym.type, get: sym.get, buf, color: '', label, valueEl }
    sig.color = this.pick(this.sigs.length, sym.type)
    ;(label.querySelector('.swatch') as HTMLElement).style.background = sig.color
    this.sigs.push(sig)
    this.labels.append(label)
    this.syncEmpty()
  }

  remove(path: string) {
    const i = this.sigs.findIndex(s => s.path === path)
    if (i < 0) return
    this.sigs[i].label.remove()
    this.sigs.splice(i, 1)
    this.syncEmpty()
  }

  removeAll() { for (const s of [...this.sigs]) this.remove(s.path) }

  /** After a recompile: point each trace at the same variable in the new PLC. */
  rebind(lookup: (path: string) => Sym | null) {
    for (const s of [...this.sigs]) {
      const sym = lookup(s.path)
      if (!sym || sym.type.k !== s.type.k) { s.get = null; s.label.classList.add('gone'); s.valueEl.textContent = 'gone' }
      else { s.get = sym.get; s.type = sym.type; s.label.classList.remove('gone') }
    }
    this.dirty = true
  }

  private syncEmpty() {
    const none = this.sigs.length === 0
    this.emptyEl.style.display = none ? '' : 'none'
    this.body.style.display = none ? 'none' : ''
    this.dirty = true
  }

  clearData() {
    this.head = 0
    this.count = 0
    for (const s of this.sigs) s.buf.fill(NaN)
    this.dirty = true
  }

  /** Record one sample for every trace. Called after each PLC cycle. */
  sample(timeMs: number) {
    const i = this.head
    this.times[i] = timeMs
    for (const s of this.sigs) {
      let v = NaN
      if (s.get) { try { const x = s.get(); v = typeof x === 'boolean' ? (x ? 1 : 0) : typeof x === 'number' ? x : NaN } catch { v = NaN } }
      s.buf[i] = v
    }
    this.head = (i + 1) % CAP
    if (this.count < CAP) this.count++
    this.dirty = true
  }

  draw() {
    if (!this.sigs.length || !this.body.offsetParent) return
    const plot = this.canvas.parentElement!
    const w = plot.clientWidth
    const lanesH = this.sigs.reduce((a, s) => a + (s.type.k === 'bool' ? LANE_BOOL : LANE_NUM) + GAP, 0)
    const hgt = lanesH + AXIS_H
    if (w !== this.lastW || hgt !== this.lastH) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      this.canvas.width = Math.max(1, Math.round(w * dpr))
      this.canvas.height = Math.max(1, Math.round(hgt * dpr))
      this.canvas.style.width = w + 'px'
      this.canvas.style.height = hgt + 'px'
      this.lastW = w; this.lastH = hgt
      this.dirty = true
    }
    if (!this.dirty) return
    this.dirty = false
    const ctx = this.canvas.getContext('2d')!
    const dpr = this.canvas.width / Math.max(1, w)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, hgt)
    const c = this.colors
    const n = this.count
    const last = n ? this.times[(this.head - 1 + CAP) % CAP] : 0
    const t1 = Math.max(last, this.windowMs)
    const t0 = t1 - this.windowMs
    const X = (t: number) => ((t - t0) / this.windowMs) * w

    // time grid
    const stepMs = this.windowMs <= 2000 ? 250 : this.windowMs <= 5000 ? 500 : this.windowMs <= 10000 ? 1000 : this.windowMs <= 30000 ? 5000 : 10000
    ctx.font = '11px "JetBrains Mono Variable", ui-monospace, monospace'
    ctx.textBaseline = 'middle'
    ctx.lineWidth = 1
    for (let t = Math.ceil(t0 / stepMs) * stepMs; t <= t1; t += stepMs) {
      const x = Math.round(X(t)) + 0.5
      ctx.strokeStyle = c.line
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, lanesH); ctx.stroke()
      ctx.fillStyle = c.ink3
      const label = (t / 1000).toFixed(stepMs < 1000 ? 2 : 0) + ' s'
      const tw = ctx.measureText(label).width
      if (x - tw / 2 > 2 && x + tw / 2 < w - 2) ctx.fillText(label, x - tw / 2, lanesH + AXIS_H / 2)
    }

    // which samples are in view (oldest → newest)
    const start = (this.head - n + CAP) % CAP
    let first = 0
    // binary search for the first sample at or after t0 (times are increasing in ring order)
    let lo = 0, hi = n
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.times[(start + mid) % CAP] < t0) lo = mid + 1; else hi = mid }
    first = Math.max(0, lo - 1)

    const cursorT = this.cursorX !== null ? t0 + (this.cursorX / w) * this.windowMs : null
    let y = 0
    for (const s of this.sigs) {
      const isBool = s.type.k === 'bool'
      const laneH = isBool ? LANE_BOOL : LANE_NUM
      const top = y + 4, bottom = y + laneH - 4
      // lane baseline
      ctx.strokeStyle = c.line
      ctx.beginPath(); ctx.moveTo(0, y + laneH + GAP / 2 + 0.5); ctx.lineTo(w, y + laneH + GAP / 2 + 0.5); ctx.stroke()
      let min = Infinity, max = -Infinity
      if (!isBool) {
        for (let k = first; k < n; k++) { const v = s.buf[(start + k) % CAP]; if (v === v) { if (v < min) min = v; if (v > max) max = v } }
        if (min === Infinity) { min = 0; max = 1 }
        const lo = min
        if (max - min < 1e-9) { const pad = Math.abs(max) > 1 ? Math.abs(max) * 0.1 : 1; min -= pad; max += pad }
        else { const pad = (max - min) * 0.08; min -= pad; max += pad }
        // a signal that never goes below zero keeps zero as its floor
        if (lo >= 0 && min < 0) min = 0
      } else { min = 0; max = 1 }
      const Y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top)

      // trace: sample-and-hold steps
      ctx.beginPath()
      let started = false
      let px = 0, py = 0
      let cursorVal = NaN
      for (let k = first; k < n; k++) {
        const idx = (start + k) % CAP
        const v = s.buf[idx]
        const t = this.times[idx]
        if (cursorT !== null && t <= cursorT) cursorVal = v
        if (v !== v) { started = false; continue }
        const x = Math.max(0, X(t)), yy = Y(v)
        if (!started) { ctx.moveTo(x, yy); started = true }
        else { ctx.lineTo(x, py); ctx.lineTo(x, yy) }
        px = x; py = yy
      }
      if (started) ctx.lineTo(Math.min(w, X(last + 1)), py)
      void px
      ctx.strokeStyle = s.color
      ctx.lineWidth = 1.6
      ctx.lineJoin = 'round'
      ctx.stroke()
      if (isBool && started) {
        // fill the TRUE stretches
        ctx.save()
        ctx.globalAlpha = 0.16
        ctx.fillStyle = s.color
        let onFrom: number | null = null
        for (let k = first; k <= n; k++) {
          const idx = (start + k) % CAP
          const v = k < n ? s.buf[idx] : 0
          const x = k < n ? Math.max(0, X(this.times[idx])) : Math.min(w, X(last + 1))
          if (v === 1 && onFrom === null) onFrom = x
          else if (v !== 1 && onFrom !== null) { ctx.fillRect(onFrom, top, x - onFrom, bottom - top); onFrom = null }
        }
        ctx.restore()
      }
      if (!isBool) {
        // scale labels sit on a small patch so the trace does not run through them
        for (const [label, ly] of [[short(max, s.type), top + 6], [short(min, s.type), bottom - 6]] as [string, number][]) {
          const tw = ctx.measureText(label).width
          ctx.fillStyle = c.panel
          ctx.globalAlpha = 0.82
          ctx.fillRect(1, ly - 7, tw + 7, 14)
          ctx.globalAlpha = 1
          ctx.fillStyle = c.ink3
          ctx.fillText(label, 4, ly)
        }
      }
      // value read-out: at the cursor, or the latest
      const shown = cursorT !== null ? cursorVal : n ? s.buf[(this.head - 1 + CAP) % CAP] : NaN
      const text = shown !== shown ? '' : isBool ? (shown ? 'TRUE' : 'FALSE') : formatValue(s.type, shown)
      if (s.get && s.valueEl.textContent !== text) s.valueEl.textContent = text
      if (isBool) s.valueEl.classList.toggle('on', shown === 1)
      y += laneH + GAP
    }
    if (this.cursorX !== null && cursorT !== null) {
      const x = Math.round(this.cursorX) + 0.5
      ctx.strokeStyle = c.ink
      ctx.globalAlpha = 0.55
      ctx.lineWidth = 1
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, lanesH); ctx.stroke()
      ctx.globalAlpha = 1
      const label = (cursorT / 1000).toFixed(3) + ' s'
      const tw = ctx.measureText(label).width + 10
      const lx = Math.min(w - tw, Math.max(0, x - tw / 2))
      ctx.fillStyle = c.ink
      ctx.fillRect(lx, lanesH + 2, tw, AXIS_H - 4)
      ctx.fillStyle = c.panel
      ctx.fillText(label, lx + 5, lanesH + AXIS_H / 2)
    }
  }

  markDirty() { this.dirty = true }
  dispose() { clear(this.host) }
}

function short(v: number, t: Type): string {
  if (t.k === 'time' && (t.name === 'TIME' || t.name === 'TOD')) return (v / 1000).toFixed(v >= 10000 ? 0 : 1) + ' s'
  if (t.k === 'int' || t.k === 'enum' || t.k === 'time') return String(Math.round(v))
  const a = Math.abs(v)
  return a >= 1000 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2)
}
