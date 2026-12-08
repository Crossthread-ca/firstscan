// A scene is a small virtual machine wired to the PLC's inputs and outputs.
// The model holds the physics and runs without a browser (so it can be tested);
// the view draws it as SVG.

import { s } from '../ui/dom'

export interface SceneIo {
  /** Write a PLC input (a variable declared AT %I*). Unknown names are ignored. */
  in(name: string, v: boolean | number): void
  /** Read a PLC output (declared AT %Q*). Missing outputs read as FALSE / 0. */
  out(name: string): any
}

export interface Goal { text: string; done: boolean }

/** A value of the simulated plant itself (not of the PLC) that the gateway shows as a tag. */
export interface SimTag { name: string; type: 'BOOL' | 'REAL'; comment?: string; get: () => boolean | number; set?: (v: any) => void }

export interface SceneModel {
  /** Optional handles on the plant for the gateway. */
  simTags?(): SimTag[]
  reset(): void
  /** Advance by one PLC cycle: read outputs, move the machine, write inputs. */
  step(dtMs: number, io: SceneIo): void
  goals(): Goal[]
}

export interface SceneView {
  render(): void
  destroy(): void
}

export interface SceneDef<M extends SceneModel = SceneModel> {
  id: string
  title: string
  /** Name and Structured Text of the read-only I/O list this machine is wired to. */
  ioName: string
  ioFile: string
  model(): M
  view(host: HTMLElement, model: M): SceneView
}

/** Small deterministic random generator, so a scene replays the same after Reset. */
export function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

// ───────── drawing helpers ─────────
export function svgRoot(host: HTMLElement, w: number, h: number, label: string): SVGSVGElement {
  const svg = s('svg', { viewBox: `0 0 ${w} ${h}`, class: 'scene-svg', role: 'img', 'aria-label': label, preserveAspectRatio: 'xMidYMid meet' })
  host.append(svg)
  return svg
}

export function text(x: number, y: number, str: string, cls = 'sc-label', anchor: 'start' | 'middle' | 'end' = 'start'): SVGTextElement {
  const t = s('text', { x, y, class: cls, 'text-anchor': anchor })
  t.textContent = str
  return t
}

export interface Lamp { el: SVGGElement; set(on: boolean): void }
/** A pilot lamp: a lens that lights up in the given colour class (green, red, yellow, blue, white). */
export function lamp(x: number, y: number, r: number, color: string): Lamp {
  const g = s('g', { class: `sc-lamp ${color}`, transform: `translate(${x} ${y})` },
    s('circle', { r: r + 3, class: 'bezel' }),
    s('circle', { r, class: 'lens' }),
    s('circle', { r: r * 0.45, cx: -r * 0.28, cy: -r * 0.3, class: 'shine' }))
  let state = false
  return { el: g, set(on) { if (on !== state) { state = on; g.classList.toggle('on', on) } } }
}

/** A momentary push button. Pointer down presses it, release or leaving lets go. */
export function pushButton(x: number, y: number, r: number, color: string, label: string, onChange: (down: boolean) => void): SVGGElement {
  const g = s('g', { class: `sc-btn ${color}`, transform: `translate(${x} ${y})`, tabindex: 0, role: 'button', 'aria-label': label },
    s('circle', { r: r + 5, class: 'collar' }),
    s('circle', { r, class: 'cap' }))
  let down = false
  const set = (d: boolean) => { if (d !== down) { down = d; g.classList.toggle('down', d); onChange(d) } }
  g.addEventListener('pointerdown', e => { e.preventDefault(); (g as any).setPointerCapture?.(e.pointerId); set(true) })
  g.addEventListener('pointerup', () => set(false))
  g.addEventListener('pointercancel', () => set(false))
  g.addEventListener('lostpointercapture', () => set(false))
  g.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); set(true) } })
  g.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') set(false) })
  g.addEventListener('blur', () => set(false))
  return g
}

/** A clickable element that toggles: selector switches, latching buttons. */
export function toggle(el: SVGElement, label: string, onToggle: () => void) {
  el.setAttribute('tabindex', '0')
  el.setAttribute('role', 'button')
  el.setAttribute('aria-label', label)
  el.classList.add('sc-click')
  el.addEventListener('click', e => { e.preventDefault(); onToggle() })
  el.addEventListener('keydown', e => { const k = (e as KeyboardEvent).key; if (k === ' ' || k === 'Enter') { e.preventDefault(); onToggle() } })
}
