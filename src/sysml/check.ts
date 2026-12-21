// Checks the requirements of a translated model by trying everything: from every state the program can
// be in, one scan with every combination of the inputs, until no new state turns up. The code that runs
// is the generated Structured Text itself, in FirstScan's own engine.
//
// What it can say is exact, and so is the wording. When no new state turns up, every state was visited.
// When a limit stops it, every sequence of inputs up to some length was tried, and that is all.

import type { VarInfo } from '../engine/types'
import { Plc } from '../engine/plc'
import { formatValue } from '../engine/types'
import type { SysmlInput, SysmlResult } from './translate'

export interface CheckOptions {
  /** Time between two scans. Default: the longest up to 100 ms that fits every duration in the model. */
  stepMs?: number
  /** Stop after this many scans in a row. Default: no limit. */
  maxDepth?: number
  maxStates?: number
  /** Stop after this much time, in milliseconds. */
  maxMs?: number
}
export interface TraceRow {
  /** First and last scan of this row: scans in which nothing changes are one row. */
  from: number; to: number; timeMs: number
  inputs: string[]; changes: string[]
}
export interface Broken { name: string; doc: string; scans: number; trace: TraceRow[] }
export interface CheckResult {
  /** Every reachable state was visited. */
  closed: boolean
  /** Why it stopped before that. */
  stopped?: string
  states: number; scans: number; combinations: number; stepMs: number
  /** Every sequence of inputs of up to this many scans was tried. */
  depth: number
  inputs: SysmlInput[]
  broken: Broken[]
  held: { name: string; doc: string }[]
  /** States of the model that never came up. */
  unreached: string[]
}

const BASE = 2_000_000_000   // the PLC clock during the check; timers are kept as the time they have run

/** The memory of the program: what the next scan depends on besides the inputs. */
class Memory {
  private slots: { o: any; k: string }[] = []
  private timers: any[] = []
  constructor(plc: Plc, model: SysmlResult, private step: number) {
    const fb = (o: any, vars: VarInfo[], type: string) => {
      if (type === 'ton') { this.timers.push(o); return }
      if (type === 'r_trig') { this.slots.push({ o, k: 'm' }); return }
      const skip = new Set(model.transient[type] ?? [])
      for (const v of vars) {
        if (v.constant || v.byRef || skip.has(v.name)) continue
        if (v.type.k === 'fb') fb(o[v.key], v.type.pou.allVars, v.type.pou.name)
        else this.slots.push({ o, k: v.key })
      }
    }
    const main = plc.c.pous.get('main')!
    fb(main.inst, main.allVars, 'main')
  }
  read(): any[] {
    const out: any[] = []
    for (const s of this.slots) out.push(s.o[s.k])
    // a timer that is off, one that is done, or how long it has run when the next scan starts
    for (const t of this.timers) out.push(!t.m ? -1 : t.q ? -2 : BASE + this.step - t.starttime)
    return out
  }
  write(v: any[]) {
    let i = 0
    for (const s of this.slots) s.o[s.k] = v[i++]
    for (const t of this.timers) {
      const run = v[i++]
      t.m = t.in = run !== -1
      t.q = run === -2
      t.et = 0
      t.starttime = run >= 0 ? BASE - run : 0
    }
  }
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
/** The longest time between scans, up to 100 ms, that every duration is a multiple of. */
export function defaultStep(times: number[]): number {
  const g = times.filter(t => t > 0).reduce(gcd, 0)
  if (!g) return 10
  for (let n = Math.ceil(g / 100); ; n++) if (g % n === 0) return g / n
}

const sources = (m: SysmlResult) => m.files.map(f => ({ name: f.name + '.st', text: f.text }))

/** Check every requirement of a translated model. */
export function checkModel(model: SysmlResult, opts: CheckOptions = {}): CheckResult {
  if (!model.ok) throw new Error('The model has errors, so there is nothing to check')
  const stepMs = opts.stepMs ?? defaultStep(model.times)
  const plc = new Plc(sources(model), { cycleMs: stepMs, startTime: 0 })
  if (!plc.ok) throw new Error(`The generated code does not compile: ${plc.diags.find(d => d.severity === 'error')?.msg ?? 'unknown error'}. This is a bug in FirstScan`)
  // an input that is a text keeps its start value
  const inputs = model.inputs.filter(i => i.values.length)
  const set = inputs.map(i => plc.lookup(i.path)!.set!)
  const combinations = inputs.reduce((n, i) => n * i.values.length, 1)
  const res: CheckResult = { closed: false, states: 0, scans: 0, combinations, stepMs, depth: 0, inputs: model.inputs, broken: [], held: [], unreached: [] }
  const reqs = model.requirements.map(r => ({ r, get: plc.lookup(r.path)!.get, broken: false }))
  if (combinations > 65536) {
    res.stopped = `the inputs have ${combinations.toLocaleString('en-US')} combinations, more than the 65,536 this check can handle`
    res.held = []
    return res
  }
  const combo = (n: number) => { const out: number[] = []; for (const i of inputs) { out.push(n % i.values.length); n = Math.floor(n / i.values.length) } return out }
  const combos = Array.from({ length: combinations }, (_, n) => combo(n).map((v, i) => inputs[i].values[v].v))
  const machines = model.machines.map(m => ({ m, get: plc.lookup(m.path)!.get, seen: new Set<number>() }))

  const mem = new Memory(plc, model, stepMs)
  const seen = new Map<string, number>()
  const states: { v: any[]; from: number; by: number; depth: number }[] = []
  const add = (v: any[], from: number, by: number, depth: number) => {
    const key = v.map(x => (typeof x === 'string' ? JSON.stringify(x) : x)).join('|')
    if (seen.has(key)) return
    seen.set(key, states.length)
    states.push({ v, from, by, depth })
  }
  add(mem.read(), -1, -1, 0)
  const maxStates = opts.maxStates ?? 300_000, maxMs = opts.maxMs ?? 60_000, t0 = Date.now()
  const paths: { name: string; doc: string; at: number; by: number }[] = []
  let faulted = false
  let i = 0
  search: for (; i < states.length; i++) {
    const s = states[i]
    if (opts.maxDepth !== undefined && s.depth >= opts.maxDepth) { res.stopped = `it was told to stop after ${opts.maxDepth} scans`; break }
    for (let c = 0; c < combos.length; c++) {
      if ((res.scans & 1023) === 0 && Date.now() - t0 > maxMs) { res.stopped = `it had run for ${Math.round(maxMs / 1000)} s`; break search }
      mem.write(s.v)
      for (let k = 0; k < set.length; k++) set[k](combos[c][k])
      plc.timeMs = BASE
      res.scans++
      if (!plc.scan()) {
        if (!faulted) paths.push({ name: 'The PLC stopped', doc: plc.fault!.msg, at: i, by: c })
        faulted = true
        plc.fault = null
        continue
      }
      if (plc.log.length) plc.log.length = 0
      for (const q of reqs) if (!q.broken && !q.get()) { q.broken = true; paths.push({ name: q.r.name, doc: q.r.doc, at: i, by: c }) }
      for (const m of machines) m.seen.add(m.get())
      add(mem.read(), i, c, s.depth + 1)
    }
    if (states.length > maxStates) { res.stopped = `it had found ${maxStates.toLocaleString('en-US')} states`; i++; break }
  }
  res.states = states.length
  res.closed = !res.stopped
  // the states are visited in order of depth, so everything less deep than the first one left was tried in full
  res.depth = res.closed ? states[states.length - 1].depth : states[i]?.depth ?? states[states.length - 1].depth
  res.held = reqs.filter(q => !q.broken).map(q => ({ name: q.r.name, doc: q.r.doc }))
  res.unreached = machines.flatMap(m => m.m.states.filter((_, n) => !m.seen.has(n)).map(l => `${m.m.label}: ${l}`))
  for (const p of paths) {
    const by = [p.by]
    for (let n = p.at; states[n].from >= 0; n = states[n].from) by.unshift(states[n].by)
    res.broken.push({ name: p.name, doc: p.doc, scans: by.length, trace: replay(model, stepMs, by.map(c => combo(c)), inputs, p.name) })
  }
  return res
}

/** Run a sequence of inputs from a cold start in a fresh PLC, and tell what happens. It has to end in the broken requirement. */
function replay(model: SysmlResult, stepMs: number, steps: number[][], inputs: SysmlInput[], name: string): TraceRow[] {
  const plc = new Plc(sources(model), { cycleMs: stepMs, startTime: 0 })
  const rows: TraceRow[] = []
  const watch = [...model.machines.map(m => ({ label: m.label, sym: plc.lookup(m.path)!, name: (v: number) => m.states[v] })), ...model.outputs.map(o => { const sym = plc.lookup(o.path)!; return { label: o.label, sym, name: (v: any) => formatValue(sym.type, v) } })]
  const req = model.requirements.find(r => r.name === name)
  let before: (string | null)[] = watch.map(() => null), was: number[] = []
  steps.forEach((step, n) => {
    const set: string[] = []
    step.forEach((v, k) => {
      plc.lookup(inputs[k].path)!.set!(inputs[k].values[v].v)
      if (was[k] !== v) set.push(`${inputs[k].label} = ${inputs[k].values[v].text}`)
    })
    was = step
    const timeMs = plc.timeMs
    const ran = plc.scan()
    const now = watch.map(w => w.name(w.sym.get()))
    const changes = ran ? watch.flatMap((w, k) => (now[k] === before[k] ? [] : [`${w.label}: ${before[k] === null ? '' : `${before[k]} → `}${now[k]}`])) : []
    before = now
    const last = rows[rows.length - 1]
    if (!set.length && !changes.length && last && n < steps.length - 1 && !last.inputs.length && !last.changes.length) last.to = n + 1
    else rows.push({ from: n + 1, to: n + 1, timeMs, inputs: set, changes })
  })
  if (req ? plc.lookup(req.path)!.get() : !plc.fault) throw new Error(`The check found a way to break "${name}", but running it again from the start did not. This is a bug in FirstScan's check`)
  return rows
}

const count = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${+(ms / 1000).toFixed(3)} s`)

/** The outcome in words: what was tried, what was found, and what that does not say. */
export function describeCheck(r: CheckResult): { ok: boolean; found: string[]; covered: string[] } {
  const found: string[] = [], covered: string[] = []
  for (const b of r.broken) {
    found.push(`BROKEN  ${b.name}${b.doc ? `: ${b.doc}` : ''}`)
    found.push(`        It takes ${count(b.scans, 'scan')} from a cold start:`)
    for (const t of b.trace) {
      const scans = t.from === t.to ? `scan ${t.from}` : `scans ${t.from} to ${t.to}`
      const what = [t.inputs.length ? `set ${t.inputs.join(', ')}` : '', t.changes.length ? t.changes.join(', ') : ''].filter(Boolean).join('  =>  ')
      found.push(`          ${scans.padEnd(14)} ${`at ${duration(t.timeMs)}`.padEnd(12)} ${what || 'nothing changes'}`)
    }
  }
  const held = !r.closed ? 'NOT BROKEN SO FAR ' : r.inputs.every(i => i.complete) ? 'HOLDS ' : 'HOLDS FOR THE VALUES TRIED '
  if (r.scans) for (const h of r.held) found.push(`${held}  ${h.name}${h.doc ? `: ${h.doc}` : ''}`)

  if (r.scans === 0) covered.push(`Nothing was checked: ${r.stopped}.`)
  else {
    const each = r.combinations === 1 ? 'one scan' : `one scan with each of the ${count(r.combinations, 'combination')} of the inputs below`
    if (r.closed) covered.push(`Every state the program can reach was visited: ${count(r.states, 'state')}. From each, ${each} was tried (${count(r.scans, 'scan')}), with ${duration(r.stepMs)} between scans.`)
    else covered.push(`Not every state was visited: the check stopped because ${r.stopped}. Every sequence of up to ${count(r.depth, 'scan')} (${duration(r.depth * r.stepMs)} of PLC time) of the inputs below was tried from a cold start. Longer ones were not.`)
    for (const i of r.inputs) covered.push(`  ${i.label}: ${i.values.length ? i.values.map(v => v.text).join(', ') : 'its start value'}${i.complete ? (i.limits ? ' (at, between and beyond the limits it is compared with)' : i.values.length === 1 ? ' (nothing depends on it)' : '') : ` ONLY: ${i.why}`}`)
    if (r.inputs.some(i => !i.complete)) covered.push('So this covers the values listed above, not every value the inputs marked ONLY can have.')
    if (r.unreached.length) covered.push(`${r.closed ? 'States that can never be reached' : 'States that did not come up'}: ${r.unreached.join(', ')}.`)
  }
  covered.push('This is about the model in the FirstScan simulator, where inputs change only between scans. It says nothing about the wiring, the sensors or the real controller.')
  return { ok: !r.broken.length && r.scans > 0, found, covered }
}
