// The gateway core: devices, tags, history, alarms and an audit trail.
// It has no dependency on Node or the browser, so the same code runs in the
// gateway server and, as a demo, inside a web page.

import { Plc, type Sym } from '../engine/plc'
import type { SourceFile } from '../engine/compiler'
import { typeName, type Type } from '../engine/types'
import type { SceneDef, SceneIo, SceneModel } from '../scenes/scene'
import { VERSION } from '../version'

export type Quality = 'good' | 'bad'
export type TagKind = 'bool' | 'int' | 'real' | 'time' | 'string' | 'enum'
export interface TagValue { v: boolean | number | string | null; q: Quality; t: number }
export interface TagInfo {
  /** Full path: device, a slash, then the name inside the device. */
  path: string
  device: string
  name: string
  type: string
  kind: TagKind
  writable: boolean
  comment?: string
  unit?: string
  enumNames?: Record<number, string>
  io?: 'in' | 'out'
}
export interface DeviceInfo { id: string; name: string; kind: string; status: 'running' | 'stopped' | 'fault'; detail: string; tags: number }

export interface Device {
  readonly id: string
  /** Goes up whenever the list of tags changed (a controller was browsed, a PLC was reset). */
  tagsVersion?: number
  info(): DeviceInfo
  /** Tags with names relative to the device. */
  tags(): Omit<TagInfo, 'path' | 'device'>[]
  read(name: string): boolean | number | string | null
  write(name: string, value: unknown): void
  /** Called often with the current time in ms; a device does its work here. */
  tick(now: number): void
  start(): void
  stop(): void
  reset(): void
}

const kindOf = (t: Type): TagKind | null =>
  t.k === 'bool' ? 'bool' : t.k === 'int' ? 'int' : t.k === 'real' ? 'real' : t.k === 'time' ? 'time' : t.k === 'string' ? 'string' : t.k === 'enum' ? 'enum' : null

/** "drum level, %" → unit "%". Units are read from the end of a variable's comment. */
function unitFrom(comment?: string): string | undefined {
  const m = /,\s*(%|m3\/h|m3|bar|mbar|kPa|°C|degrees C|rpm|Hz|kW|A|V|s|ms|mm|m|l\/min|kg)\s*$/.exec(comment ?? '')
  return m ? m[1] : undefined
}

// ───────── a simulated PLC as a device ─────────
export interface SimOptions { id: string; name: string; files: SourceFile[]; scene?: SceneDef<any> | null; cycleMs?: number }

/** Runs a Structured Text project in the FirstScan engine, in real time, optionally against a simulated plant. */
export class SimDevice implements Device {
  readonly id: string
  plc: Plc
  model: SceneModel | null = null
  private name: string
  /** Goes up when the PLC memory was rebuilt, so anything holding on to it knows to look again. */
  generation = 0
  private running = true
  private last = 0
  private acc = 0
  private syms = new Map<string, Sym>()
  private list: Omit<TagInfo, 'path' | 'device'>[] = []
  private simRead = new Map<string, () => boolean | number>()
  private simWrite = new Map<string, (v: any) => void>()
  private io: SceneIo = { in: () => {}, out: () => false }

  constructor(private opts: SimOptions) {
    this.id = opts.id
    this.name = opts.name
    this.plc = new Plc(opts.files, { cycleMs: opts.cycleMs ?? 10 })
    this.model = opts.scene ? opts.scene.model() : null
    this.model?.reset()
    this.bind()
  }

  private bind() {
    this.generation++
    this.syms.clear(); this.simRead.clear(); this.simWrite.clear()
    this.list = []
    const plc = this.plc
    if (!plc.ok) return
    const byKey = new Map(plc.io.map(p => [p.key, p.sym]))
    const cache = new Map<string, Sym | null>()
    const find = (n: string) => { let s = cache.get(n); if (s === undefined) { s = byKey.get(n.toLowerCase()) ?? plc.lookup(n) ?? null; cache.set(n, s) } return s }
    this.io = { in: (n, v) => { const s = find(n); if (s?.set) s.set(v) }, out: n => { const s = find(n); return s ? s.get() : false } }
    const visit = (syms: Sym[], depth: number) => {
      for (const s of syms) {
        if (this.list.length >= 5000) return
        const kind = s.kind === 'var' ? kindOf(s.type) : null
        if (kind) {
          this.syms.set(s.path, s)
          const info: Omit<TagInfo, 'path' | 'device'> = {
            name: s.path, type: typeName(s.type), kind, writable: !!s.set && !s.constant, comment: s.comment, unit: unitFrom(s.comment),
            io: s.at ? (s.at.startsWith('%i') ? 'in' : 'out') : undefined,
          }
          if (s.type.k === 'enum') info.enumNames = Object.fromEntries([...s.type.members.values()].map(m => [m.value, m.raw]))
          this.list.push(info)
        } else if (s.children && depth < 6 && !(s.type.k === 'array' && s.type.size > 64) && s.type.k !== 'pointer' && s.type.k !== 'itf') {
          visit(s.children(), depth + 1)
        }
      }
    }
    visit(plc.symbols(), 0)
    for (const t of this.model?.simTags?.() ?? []) {
      const name = 'Sim.' + t.name
      this.simRead.set(name, t.get)
      if (t.set) this.simWrite.set(name, t.set)
      this.list.push({ name, type: t.type, kind: t.type === 'BOOL' ? 'bool' : 'real', writable: !!t.set, comment: t.comment })
    }
  }

  info(): DeviceInfo {
    const plc = this.plc
    const errors = plc.diags.filter(d => d.severity === 'error')
    if (!plc.ok) return { id: this.id, name: this.name, kind: 'Simulated PLC', status: 'fault', detail: `The code does not compile: ${errors[0]?.msg ?? 'unknown error'}`, tags: 0 }
    if (plc.fault) return { id: this.id, name: this.name, kind: 'Simulated PLC', status: 'fault', detail: `Stopped in ${plc.fault.pou}, line ${plc.fault.line}: ${plc.fault.msg}`, tags: this.list.length }
    return {
      id: this.id, name: this.name, kind: 'Simulated PLC', status: this.running ? 'running' : 'stopped', tags: this.list.length,
      detail: `${this.running ? 'Scanning' : 'Stopped'} at ${plc.cycleMs} ms per cycle · cycle ${plc.cycle.toLocaleString('en-US')}`,
    }
  }
  tags() { return this.list }
  read(name: string) {
    const sim = this.simRead.get(name)
    if (sim) return sim()
    const s = this.syms.get(name)
    if (!s) return null
    const v = s.get()
    return v === undefined ? null : v
  }
  write(name: string, value: unknown) {
    const sim = this.simWrite.get(name)
    if (sim) { sim(value); return }
    const s = this.syms.get(name)
    if (!s || !s.set || s.constant) throw new Error(`${name} cannot be written`)
    s.set(value)
  }
  tick(now: number) {
    const plc = this.plc
    if (!this.last) this.last = now
    const dt = Math.min(1000, Math.max(0, now - this.last))
    this.last = now
    if (!this.running || !plc.ok || plc.fault) return
    this.acc += dt
    let n = Math.floor(this.acc / plc.cycleMs)
    this.acc -= n * plc.cycleMs
    if (n > 400) n = 400
    for (let i = 0; i < n; i++) {
      this.model?.step(plc.cycleMs, this.io)
      if (!plc.scan()) break
    }
  }
  get isRunning() { return this.running && this.plc.ok && !this.plc.fault }
  start() { this.running = true }
  stop() { this.running = false }
  reset() { this.plc.reset(); this.model?.reset(); this.bind(); this.acc = 0 }
}

// ───────── history ─────────
export interface Series { path: string; t: number[]; v: number[] }

/** Keeps numeric tag values over time in memory, bounded by age and by count. */
export class Historian {
  private data = new Map<string, { t: number[]; v: number[] }>()
  constructor(public maxAgeMs = 24 * 3600_000, public maxPoints = 150_000) {}
  enabled(path: string) { return this.data.has(path) }
  paths() { return [...this.data.keys()] }
  enable(path: string, on: boolean) { if (on) { if (!this.data.has(path)) this.data.set(path, { t: [], v: [] }) } else this.data.delete(path) }
  record(path: string, t: number, v: number) {
    const s = this.data.get(path)
    if (!s) return
    s.t.push(t); s.v.push(v)
    if (s.t.length > this.maxPoints + 2000 || (s.t.length > 2000 && s.t[0] < t - this.maxAgeMs - 600_000)) {
      let cut = Math.max(0, s.t.length - this.maxPoints)
      while (cut < s.t.length && s.t[cut] < t - this.maxAgeMs) cut++
      s.t.splice(0, cut); s.v.splice(0, cut)
    }
  }
  lastTime(path: string) { const s = this.data.get(path); return s && s.t.length ? s.t[s.t.length - 1] : 0 }

  /** Values between two times, thinned to about `points` while keeping the peaks. */
  query(path: string, from: number, to: number, points = 600): Series {
    const s = this.data.get(path)
    const out: Series = { path, t: [], v: [] }
    if (!s || !s.t.length) return out
    const lower = (x: number) => { let lo = 0, hi = s.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (s.t[m] < x) lo = m + 1; else hi = m } return lo }
    let a = lower(from)
    const b = lower(to + 1)
    if (a > 0) a-- // the value that was in force when the window starts
    const n = b - a
    if (n <= points) { out.t = s.t.slice(a, b); out.v = s.v.slice(a, b); return out }
    const per = n / (points / 2)
    for (let i = 0; i < points / 2; i++) {
      const i0 = a + Math.floor(i * per), i1 = Math.min(b, a + Math.floor((i + 1) * per))
      if (i1 <= i0) continue
      let min = i0, max = i0
      for (let k = i0 + 1; k < i1; k++) { if (s.v[k] < s.v[min]) min = k; if (s.v[k] > s.v[max]) max = k }
      const [p, q] = min < max ? [min, max] : [max, min]
      out.t.push(s.t[p]); out.v.push(s.v[p])
      if (q !== p) { out.t.push(s.t[q]); out.v.push(s.v[q]) }
    }
    return out
  }
  dump() { return [...this.data.entries()].map(([path, s]) => ({ path, t: s.t, v: s.v })) }
  load(series: Series[]) { for (const s of series) if (Array.isArray(s.t) && Array.isArray(s.v)) this.data.set(s.path, { t: s.t, v: s.v }) }
}

// ───────── alarms ─────────
export interface AlarmDef {
  id: string
  tag: string
  name: string
  /** When the alarm is active: the tag is TRUE / FALSE, or above / below the limit. */
  mode: 'true' | 'false' | 'above' | 'below'
  limit?: number
  /** How far the value must come back before the alarm clears. */
  deadband?: number
  /** 1 = critical, 2 = high, 3 = medium, 4 = low */
  priority: 1 | 2 | 3 | 4
}
export interface AlarmState { id: string; name: string; tag: string; priority: number; active: boolean; acked: boolean; since: number; clearedAt?: number; ackedBy?: string; value: unknown }
export interface AlarmEvent { t: number; id: string; name: string; priority: number; kind: 'active' | 'cleared' | 'acked'; value?: unknown; user?: string }
export interface AuditEvent { t: number; user: string; action: string; detail: string }

// ───────── the gateway ─────────
export interface GatewayState {
  name: string
  history: string[]
  alarms: AlarmDef[]
  pinned: string[]
  journal: AlarmEvent[]
  audit: AuditEvent[]
  series?: Series[]
}

export type Update = { values: Record<string, [TagValue['v'], Quality, number]>; alarms: boolean; devices: boolean; tags?: boolean }

export class Gateway {
  name = 'FirstScan Gateway'
  started = 0
  devices = new Map<string, Device>()
  infos = new Map<string, TagInfo>()
  values = new Map<string, TagValue>()
  history = new Historian()
  alarmDefs: AlarmDef[] = []
  alarmStates = new Map<string, AlarmState>()
  journal: AlarmEvent[] = []
  audit: AuditEvent[] = []
  pinned: string[] = []
  private listeners = new Set<(u: Update) => void>()
  private lastStored = new Map<string, { t: number; v: number }>()
  private lastStatus = ''
  private tagVersions = new Map<string, number>()

  addDevice(d: Device) {
    this.devices.set(d.id, d)
    this.refreshTags(d)
  }
  private refreshTags(d: Device) {
    for (const [p, i] of this.infos) if (i.device === d.id) { this.infos.delete(p); this.values.delete(p) }
    for (const t of d.tags()) this.infos.set(`${d.id}/${t.name}`, { ...t, path: `${d.id}/${t.name}`, device: d.id })
  }
  onUpdate(cb: (u: Update) => void) { this.listeners.add(cb); return () => this.listeners.delete(cb) }

  /** One round: let the devices work, pick up what changed, store history, evaluate alarms. */
  tick(now: number): Update {
    if (!this.started) this.started = now
    const update: Update = { values: {}, alarms: false, devices: false }
    for (const d of this.devices.values()) {
      d.tick(now)
      if (d.tagsVersion !== undefined && d.tagsVersion !== this.tagVersions.get(d.id)) {
        this.tagVersions.set(d.id, d.tagsVersion)
        this.refreshTags(d)
        update.tags = true
      }
      const bad = d.info().status === 'fault'
      for (const [path, info] of this.infos) {
        if (info.device !== d.id) continue
        const v = d.read(info.name)
        const q: Quality = bad || v === null ? 'bad' : 'good'
        const cur = this.values.get(path)
        if (!cur || cur.v !== v || cur.q !== q) {
          this.values.set(path, { v, q, t: now })
          update.values[path] = [v, q, now]
        }
        if (this.history.enabled(path) && q === 'good' && typeof v !== 'string' && v !== null) {
          const num = typeof v === 'boolean' ? (v ? 1 : 0) : v
          const last = this.lastStored.get(path)
          // on change, at most four times a second; and every 10 s so a flat line still has points
          if (!last || (num !== last.v && now - last.t >= 250) || now - last.t >= 10_000) {
            this.history.record(path, now, num)
            this.lastStored.set(path, { t: now, v: num })
          }
        }
      }
    }
    const status = [...this.devices.values()].map(d => d.info().status).join()
    if (status !== this.lastStatus) { this.lastStatus = status; update.devices = true }
    update.alarms = this.evaluateAlarms(now)
    if (Object.keys(update.values).length || update.alarms || update.devices || update.tags) for (const l of this.listeners) l(update)
    return update
  }

  private evaluateAlarms(now: number): boolean {
    let changed = false
    for (const def of this.alarmDefs) {
      const tv = this.values.get(def.tag)
      if (!tv || tv.q !== 'good') continue
      const v = tv.v
      const st = this.alarmStates.get(def.id)
      const band = def.deadband ?? 0
      let on: boolean
      if (def.mode === 'true') on = v === true
      else if (def.mode === 'false') on = v === false
      else if (def.mode === 'above') on = typeof v === 'number' && (st?.active ? v > (def.limit ?? 0) - band : v > (def.limit ?? 0))
      else on = typeof v === 'number' && (st?.active ? v < (def.limit ?? 0) + band : v < (def.limit ?? 0))
      if (on && !st?.active) {
        this.alarmStates.set(def.id, { id: def.id, name: def.name, tag: def.tag, priority: def.priority, active: true, acked: false, since: now, value: v })
        this.journal.push({ t: now, id: def.id, name: def.name, priority: def.priority, kind: 'active', value: v })
        changed = true
      } else if (!on && st?.active) {
        st.active = false
        st.clearedAt = now
        this.journal.push({ t: now, id: def.id, name: def.name, priority: def.priority, kind: 'cleared', value: v })
        if (st.acked) this.alarmStates.delete(def.id)
        changed = true
      } else if (on && st) st.value = v
    }
    if (this.journal.length > 2000) this.journal.splice(0, this.journal.length - 2000)
    return changed
  }

  ack(id: string, user: string, now: number) {
    const st = this.alarmStates.get(id)
    if (!st || st.acked) return
    st.acked = true
    st.ackedBy = user
    this.journal.push({ t: now, id, name: st.name, priority: st.priority, kind: 'acked', user })
    if (!st.active) this.alarmStates.delete(id)
    for (const l of this.listeners) l({ values: {}, alarms: true, devices: false })
  }

  write(path: string, value: unknown, user: string, now: number) {
    const info = this.infos.get(path)
    if (!info) throw new Error(`There is no tag ${path}`)
    if (!info.writable) throw new Error(`${path} cannot be written`)
    let v: unknown = value
    if (info.kind === 'bool') {
      if (typeof v === 'string') v = /^(true|1|on)$/i.test(v.trim())
      v = !!v
    } else if (info.kind === 'string') v = String(v)
    else {
      const n = typeof v === 'number' ? v : Number(String(v).trim())
      if (!Number.isFinite(n)) throw new Error(`"${value}" is not a number`)
      v = info.kind === 'real' ? n : Math.trunc(n)
    }
    const before = this.values.get(path)?.v
    this.devices.get(info.device)!.write(info.name, v)
    this.log(user, 'write', `${path}: ${before} → ${v}`, now)
  }

  log(user: string, action: string, detail: string, now: number) {
    this.audit.push({ t: now, user, action, detail })
    if (this.audit.length > 2000) this.audit.splice(0, this.audit.length - 2000)
  }

  alarmList(): AlarmState[] {
    return [...this.alarmStates.values()].sort((a, b) => Number(b.active && !b.acked) - Number(a.active && !a.acked) || a.priority - b.priority || b.since - a.since)
  }

  save(withSeries = true): GatewayState {
    return { name: this.name, history: this.history.paths(), alarms: this.alarmDefs, pinned: this.pinned, journal: this.journal.slice(-500), audit: this.audit.slice(-1000), series: withSeries ? this.history.dump() : undefined }
  }
  load(s: Partial<GatewayState>) {
    if (typeof s.name === 'string') this.name = s.name
    if (Array.isArray(s.history)) for (const p of s.history) this.history.enable(p, true)
    if (Array.isArray(s.alarms)) this.alarmDefs = s.alarms
    if (Array.isArray(s.pinned)) this.pinned = s.pinned
    if (Array.isArray(s.journal)) this.journal = s.journal
    if (Array.isArray(s.audit)) this.audit = s.audit
    if (Array.isArray(s.series)) this.history.load(s.series)
  }
}

// ───────── what a client may ask for ─────────
export type Role = 'viewer' | 'operator' | 'admin'
export interface Who { name: string; role: Role }
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 }
const NEED: Record<string, Role> = {
  status: 'viewer', tags: 'viewer', values: 'viewer', history: 'viewer', alarms: 'viewer',
  write: 'operator', ack: 'operator', ackAll: 'operator', pin: 'operator',
  setAlarm: 'admin', removeAlarm: 'admin', setHistory: 'admin', audit: 'admin', device: 'admin', rename: 'admin',
}
export { VERSION }

/** The single entry point for clients: checks the role, then does the work. Throws an Error with a plain message. */
export function call(gw: Gateway, who: Who, method: string, a: any, now: number): any {
  const need = NEED[method]
  if (!need) throw new Error(`Unknown request "${method}"`)
  if (RANK[who.role] < RANK[need]) throw new Error(`You are signed in as ${who.role}. This needs the ${need} role.`)
  switch (method) {
    case 'status': {
      const list = gw.alarmList()
      return {
        name: gw.name, version: VERSION, uptimeMs: gw.started ? now - gw.started : 0, now,
        devices: [...gw.devices.values()].map(d => d.info()), tags: gw.infos.size, historyTags: gw.history.paths().length,
        alarms: { active: list.filter(x => x.active).length, unacked: list.filter(x => !x.acked).length },
        pinned: gw.pinned, user: who,
      }
    }
    case 'tags': return [...gw.infos.values()].map(i => ({ ...i, history: gw.history.enabled(i.path) }))
    case 'values': return Object.fromEntries([...gw.values.entries()].map(([p, v]) => [p, [v.v, v.q, v.t]]))
    case 'history': {
      const paths: string[] = Array.isArray(a?.paths) ? a.paths.slice(0, 12) : []
      const to = Number(a?.to) || now, from = Number(a?.from) || to - 600_000
      return paths.map(p => gw.history.query(String(p), from, to, Math.min(2000, Number(a?.points) || 600)))
    }
    case 'alarms': return { active: gw.alarmList(), journal: gw.journal.slice(-200).reverse(), defs: gw.alarmDefs }
    case 'write': gw.write(String(a?.path), a?.value, who.name, now); return true
    case 'ack': gw.ack(String(a?.id), who.name, now); return true
    case 'ackAll': for (const s of gw.alarmList()) gw.ack(s.id, who.name, now); return true
    case 'pin': {
      const p = String(a?.path)
      if (!gw.infos.has(p)) throw new Error(`There is no tag ${p}`)
      gw.pinned = gw.pinned.filter(x => x !== p)
      if (a?.on) gw.pinned.push(p)
      return gw.pinned
    }
    case 'setHistory': {
      const p = String(a?.path)
      const info = gw.infos.get(p)
      if (!info) throw new Error(`There is no tag ${p}`)
      if (info.kind === 'string') throw new Error('Text tags cannot be recorded')
      gw.history.enable(p, !!a?.on)
      gw.log(who.name, 'history', `${p}: recording ${a?.on ? 'on' : 'off'}`, now)
      return true
    }
    case 'setAlarm': {
      const d = a?.def as AlarmDef
      if (!d || !gw.infos.has(d.tag)) throw new Error('An alarm needs an existing tag')
      if (!d.name?.trim()) throw new Error('An alarm needs a name')
      if (!['true', 'false', 'above', 'below'].includes(d.mode)) throw new Error('Unknown alarm condition')
      const def: AlarmDef = { id: d.id || 'a' + now.toString(36) + Math.floor(Math.random() * 1e4), tag: d.tag, name: d.name.trim(), mode: d.mode, limit: Number(d.limit) || 0, deadband: Math.abs(Number(d.deadband) || 0), priority: ([1, 2, 3, 4].includes(d.priority) ? d.priority : 3) as 1 | 2 | 3 | 4 }
      gw.alarmDefs = gw.alarmDefs.filter(x => x.id !== def.id).concat(def)
      gw.log(who.name, 'alarm', `set "${def.name}" on ${def.tag}`, now)
      return def
    }
    case 'removeAlarm': {
      const def = gw.alarmDefs.find(x => x.id === a?.id)
      gw.alarmDefs = gw.alarmDefs.filter(x => x.id !== a?.id)
      gw.alarmStates.delete(String(a?.id))
      if (def) gw.log(who.name, 'alarm', `removed "${def.name}"`, now)
      return true
    }
    case 'audit': return gw.audit.slice(-300).reverse()
    case 'device': {
      const d = gw.devices.get(String(a?.id))
      if (!d) throw new Error('There is no such device')
      if (a?.action === 'start') d.start(); else if (a?.action === 'stop') d.stop(); else if (a?.action === 'reset') d.reset(); else throw new Error('Unknown action')
      gw.log(who.name, 'device', `${a.action} ${d.id}`, now)
      return d.info()
    }
    case 'rename': {
      const n = String(a?.name ?? '').trim()
      if (!n) throw new Error('The gateway needs a name')
      gw.name = n.slice(0, 60)
      return true
    }
  }
}
