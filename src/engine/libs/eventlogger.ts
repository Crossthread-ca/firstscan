// FirstScan's own version of Beckhoff's Tc3_EventLogger library: messages and alarms that a
// program sends, with a source, arguments and a text; listeners that receive them; filters.
// The blocks have the names, inputs and results Beckhoff documents. No Beckhoff code is used.
//
// On a controller the events go to the TwinCAT event logger and from there to the engineering
// tools and to HMIs. Here every simulated PLC has an event log of its own (Plc.events): what was
// sent, which alarms are raised, and a way to be told about each event as it happens.

import { reach, writeAt } from '../bytes'
import type { Compiler } from '../compiler'
import { Ref, T, strType, type Frame, type Obj, type Type } from '../types'
import { fn, native, type NativeDef } from './natives'

export type EventKind = 'message' | 'raised' | 'cleared' | 'confirmed'
export const SEVERITY = ['Verbose', 'Info', 'Warning', 'Error', 'Critical'] as const

export interface PlcEvent {
  kind: EventKind
  /** The event class as TwinCAT writes it: {A2DF9140-A915-47B1-9901-35CC79B09E92}. */
  eventClass: string
  /** The name of the class and of the event, when the project's event classes are known. */
  className: string
  eventName: string
  eventId: number
  /** 0 Verbose, 1 Info, 2 Warning, 3 Error, 4 Critical. */
  severity: number
  source: string
  /** The text of the event with its arguments filled in. */
  text: string
  args: (string | number | boolean)[]
  json: string
  /** When it happened, in milliseconds since 1970 (UTC). */
  time: number
}

export interface AlarmState {
  eventClass: string
  eventId: number
  source: string
  severity: number
  raised: boolean
  /** 0 not supported, 1 not required, 2 waiting for confirmation, 3 confirmed, 4 reset. */
  confirmation: number
  timeRaised: number
  timeCleared: number
  timeConfirmed: number
}

interface ClassInfo { name: string; display: string; events: Map<number, { name: string; text: string }> }
/** One condition of a filter, or how two are joined. */
type Token = { k: 'and' | 'or' | 'not' | 'message' | 'alarm' | 'ethercat' } | { k: 'cmp'; field: string; op: string; value: string | number } | { k: 'group'; tokens: Token[] }
interface Listener { filter: Token[]; queue: PlcEvent[] }

const MAX_LOGGED = 1000

/** The event log of one simulated PLC. */
export class EventLog {
  /** What was sent and what happened to the alarms, oldest first. At most the last 1000. */
  logged: PlcEvent[] = []
  private alarmTable = new Map<string, AlarmState>()
  private watchers = new Set<(e: PlcEvent) => void>()
  /** The listener blocks of the program that are subscribed. */
  listeners = new Set<Listener>()
  classes: Map<string, ClassInfo> | null = null

  /** Called for every event as it happens. Gives a function that stops it. */
  onEvent(cb: (e: PlcEvent) => void): () => void { this.watchers.add(cb); return () => { this.watchers.delete(cb) } }
  /** The alarms that are raised or still wait for their confirmation. */
  activeAlarms(): AlarmState[] { return [...this.alarmTable.values()].filter(a => a.raised || a.confirmation === 2) }
  /** The alarm with these values. Without a source: the first one of that class and number, whatever its source. */
  alarm(eventClass: string, eventId: number, source: string): AlarmState | undefined {
    if (source) return this.alarmTable.get(`${eventClass}:${eventId}:${source}`)
    for (const a of this.alarmTable.values()) if (a.eventClass === eventClass && a.eventId === eventId) return a
    return undefined
  }
  alarmFor(eventClass: string, eventId: number, source: string, severity: number, withConfirmation: boolean): AlarmState {
    const key = `${eventClass}:${eventId}:${source}`
    let a = this.alarmTable.get(key)
    if (!a) { a = { eventClass, eventId, source, severity, raised: false, confirmation: withConfirmation ? 4 : 0, timeRaised: 0, timeCleared: 0, timeConfirmed: 0 }; this.alarmTable.set(key, a) }
    return a
  }
  alarms(): AlarmState[] { return [...this.alarmTable.values()] }
  add(e: PlcEvent) {
    this.logged.push(e)
    if (this.logged.length > MAX_LOGGED) this.logged.splice(0, this.logged.length - MAX_LOGGED)
    for (const l of this.listeners) if (matches(l.filter, e)) { l.queue.push(e); if (l.queue.length > MAX_LOGGED) l.queue.shift() }
    for (const cb of this.watchers) cb(e)
  }
  /** As after a cold start: nothing logged, no alarm raised, no listener. Who watches from outside keeps watching. */
  clear() { this.logged = []; this.alarmTable.clear(); this.listeners.clear() }
}

const logs = new WeakMap<object, EventLog>()
export function eventsOf(c: object): EventLog {
  let l = logs.get(c)
  if (!l) { l = new EventLog(); logs.set(c, l) }
  return l
}
/** Give a PLC an event log that another PLC also uses: on a controller all PLC projects share one event logger. */
export function useEvents(c: object, log: EventLog) { logs.set(c, log) }
/** After an online change the new program writes to the same log. */
export function moveEvents(from: object, to: object) { const l = logs.get(from); if (l) { l.classes = null; logs.set(to, l) } }

// ───────── event classes ─────────

const hex = (n: number, digits: number) => (Number(n) >>> 0).toString(16).toUpperCase().padStart(digits, '0')
/** A GUID structure as text. */
export function guidText(g: any): string {
  if (!g || typeof g !== 'object') return '{00000000-0000-0000-0000-000000000000}'
  const d4: number[] = Array.isArray(g.data4) ? g.data4 : []
  const b = (i: number) => hex(d4[i] ?? 0, 2)
  return `{${hex(g.data1, 8)}-${hex(g.data2, 4)}-${hex(g.data3, 4)}-${b(0)}${b(1)}-${b(2)}${b(3)}${b(4)}${b(5)}${b(6)}${b(7)}}`
}

const attrOf = (attrs: string[], name: string): string | undefined => {
  for (const a of attrs) { const m = new RegExp(`^attribute\\s+'${name}'\\s*:=\\s*'([^']*)'`, 'i').exec(a); if (m) { try { return decodeURIComponent(m[1]) } catch { return m[1] } } }
  return undefined
}

/**
 * The event classes of the project: structures marked {attribute 'TcEventClass' := 'guid'} whose
 * members are the events. The command line writes them from the project's .tsproj and .tmc files.
 */
function classesOf(c: Compiler): Map<string, ClassInfo> {
  const log = eventsOf(c)
  if (log.classes) return log.classes
  const out = new Map<string, ClassInfo>()
  for (const t of c.types.values() as Iterable<Type>) {
    if (t.k !== 'struct') continue
    const bare = attrOf(t.decl.attrs, 'TcEventClass')
    if (!bare) continue
    const guid = `{${bare.replace(/[{}]/g, '')}}`
    const info: ClassInfo = { name: t.raw.replace(/^ST_TcEventClass_/i, ''), display: attrOf(t.decl.attrs, 'DisplayName') ?? '', events: new Map() }
    for (const f of t.fields) {
      const id = attrOf(f.decl.attrs, 'TcEventId')
      if (id !== undefined) info.events.set(Number(id), { name: f.raw, text: attrOf(f.decl.attrs, 'DisplayName') ?? '' })
    }
    out.set(guid.toUpperCase(), info)
  }
  log.classes = out
  return out
}

/** The text of an event: its display text with {0}, {1} … replaced by the arguments. */
function textOf(c: Compiler, eventClass: string, id: number, args: (string | number | boolean)[]): string {
  const ev = classesOf(c).get(eventClass.toUpperCase())?.events.get(id)
  const text = ev?.text || ev?.name || `Event ${id}`
  return text.replace(/\{(\d+)\}/g, (all, n: string) => (args[+n] === undefined ? all : String(args[+n])))
}

// ───────── filters ─────────

const LIKE = (pattern: string) => new RegExp('^' + pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i')
const compare = (op: string, have: string | number, want: string | number): boolean => {
  switch (op) {
    case 'eq': return typeof have === 'string' ? have.toUpperCase() === String(want).toUpperCase() : have === Number(want)
    case 'ne': return !compare('eq', have, want)
    case 'gt': return Number(have) > Number(want)
    case 'lt': return Number(have) < Number(want)
    case 'like': return LIKE(String(want)).test(String(have))
  }
  return false
}
function one(t: Token, e: PlcEvent): boolean {
  switch (t.k) {
    case 'message': return e.kind === 'message'
    case 'alarm': return e.kind !== 'message'
    case 'ethercat': return false                     // nothing here comes from an EtherCAT device
    case 'group': return matches(t.tokens, e)
    case 'cmp': {
      const have = t.field === 'class' ? e.eventClass : t.field === 'id' ? e.eventId : t.field === 'severity' ? e.severity : t.field === 'source' ? e.source : t.field === 'time' ? e.time : ''
      return compare(t.op, have, t.value)
    }
  }
  return true
}
/** Does an event pass a filter? An empty filter lets everything through. AND binds before OR. */
function matches(tokens: Token[], e: PlcEvent): boolean {
  if (!tokens.length) return true
  let any = false, all = true, negate = false, seen = false
  for (const t of tokens) {
    if (t.k === 'or') { any ||= all && seen; all = true; seen = false; continue }
    if (t.k === 'and') continue
    if (t.k === 'not') { negate = !negate; continue }
    const v = one(t, e)
    all &&= negate ? !v : v
    negate = false
    seen = true
  }
  return any || (all && seen)
}

// ───────── what the blocks ask for ─────────

const FT_1970 = 11644473600000
const args = (self: Obj): { list: (string | number | boolean)[] } => native(self, () => ({ list: [] }))
const filter = (self: Obj): { tokens: Token[] } => native(self, () => ({ tokens: [] }))
const listener = (self: Obj): Listener & { on: boolean } => native(self, () => ({ filter: [], queue: [], on: false }))
const received = (self: Obj): { e: PlcEvent | null } => native(self, () => ({ e: null }))
const KINDS: EventKind[] = ['message', 'raised', 'cleared', 'confirmed']

function guidTo(p: any, text: string) {
  const o = p instanceof Ref ? p.v : null
  if (!o || typeof o !== 'object') return
  const h = text.replace(/[^0-9a-fA-F]/g, '').padEnd(32, '0')
  o.data1 = parseInt(h.slice(0, 8), 16); o.data2 = parseInt(h.slice(8, 12), 16); o.data3 = parseInt(h.slice(12, 16), 16)
  if (Array.isArray(o.data4)) for (let i = 0; i < 8; i++) o.data4[i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16)
}
function putText(p: any, room: number, text: string): boolean {
  if (!(p instanceof Ref) || typeof p.v !== 'string') return false
  p.v = text.slice(0, Math.max(0, Number(room) - 1))
  return text.length < Number(room)
}

function op(fr: Frame, c: Compiler, what: string, a: any, b: any, x: any, y: any, z: any, f: any, g: any, h: any): any {
  const log = eventsOf(c)
  const now = () => c.R.epochMs + c.R.timeMs
  // a time stamp as the blocks give it: 100 ns since 1601, or 0 for "now"
  const ms = (stamp: any) => (Number(stamp) > 0 ? Math.floor(Number(stamp) / 1e4) - FT_1970 : now())
  const stamp = (t: number) => (t ? (t + FT_1970) * 1e4 : 0)
  switch (what) {
    // ── arguments: fr.self is an FB_TcArguments ──
    case 'argAdd': args(fr.self).list.push(typeof a === 'number' || typeof a === 'boolean' ? a : String(a)); return 1
    case 'argClear': args(fr.self).list = []; return 1
    case 'argCount': return args(fr.self).list.length
    // ── sending: a = kind (0 message, 1 raised, 2 cleared, 3 confirmed), b = event class, x = id, y = severity, z = source, f = the arguments block, g = JSON attribute, h = time stamp
    case 'send': {
      const cls = guidText(b), list = f && typeof f === 'object' ? [...args(f).list] : []
      const info = classesOf(c).get(cls.toUpperCase())
      const e: PlcEvent = {
        kind: KINDS[Number(a)] ?? 'message', eventClass: cls, className: info?.name ?? '', eventName: info?.events.get(Number(x))?.name ?? '', eventId: Number(x), severity: Number(y), source: String(z),
        text: textOf(c, cls, Number(x), list), args: list, json: String(g ?? ''), time: ms(h),
      }
      log.add(e)
      // and into the PLC's messages, so that it is seen where ADSLOGSTR output is seen
      const what = e.kind === 'message' ? SEVERITY[e.severity] ?? 'Event' : `Alarm ${e.kind}`
      c.R.log(e.severity >= 3 ? 'error' : e.severity === 2 ? 'warn' : 'hint', `${what}: ${e.text}  (${e.source})`)
      return 1
    }
    case 'now': return stamp(now())
    // ── alarms: a = event class, b = id, x = source ──
    // y = severity, z = with confirmation?: makes the alarm known
    case 'alarmNew': log.alarmFor(guidText(a), Number(b), String(x), Number(y), !!z); return 1
    // y = what to ask: 0 raised?, 1 confirmation state, 2 time raised, 3 time cleared, 4 time confirmed, 5 known?
    case 'alarmGet': {
      const al = log.alarm(guidText(a), Number(b), String(x))
      if (!al) return 0
      return [al.raised ? 1 : 0, al.confirmation, stamp(al.timeRaised), stamp(al.timeCleared), stamp(al.timeConfirmed), 1][Number(y)] ?? 0
    }
    // y = 1 raise, 2 clear, 3 confirm, z = time stamp, f = reset the confirmation? Gives 1 when something changed.
    case 'alarmSet': {
      const al = log.alarm(guidText(a), Number(b), String(x))
      if (!al) return 0
      const t = ms(z)
      if (Number(y) === 1) { if (al.raised) return 0; al.raised = true; al.timeRaised = t; if (al.confirmation !== 0) al.confirmation = 2; return 1 }
      if (Number(y) === 2) { if (!al.raised) return 0; al.raised = false; al.timeCleared = t; if (f && al.confirmation !== 0) al.confirmation = 4; return 1 }
      if (Number(y) === 3) { if (al.confirmation !== 2) return 0; al.confirmation = 3; al.timeConfirmed = t; return 1 }
      return 0
    }
    // every alarm that is raised (a = 2) or waits for its confirmation (a = 3), and passes the filter block b: how many, and the i-th (x) of them into y, z, f (class, id pointer… ) is done one by one from the block
    case 'alarmPick': {
      const want = Number(a), tokens = b && typeof b === 'object' ? filter(b).tokens : []
      const hit = log.alarms().filter(al => (want === 2 ? al.raised : al.confirmation === 2)
        && matches(tokens, { kind: 'raised', eventClass: al.eventClass, className: '', eventName: '', eventId: al.eventId, severity: al.severity, source: al.source, text: '', args: [], json: '', time: al.timeRaised }))
      const al = hit[Number(x)]
      if (!al) return 0
      guidTo(y, al.eventClass)
      if (z instanceof Ref) z.v = al.eventId
      putText(f, 256, al.source)
      if (g instanceof Ref) g.v = al.severity
      return 1
    }
    // ── the log ──
    case 'logged': return log.logged.length
    // a = a filter block or nothing: forget the logged events that pass it
    case 'clearLogged': {
      const tokens = a && typeof a === 'object' ? filter(a).tokens : []
      const before = log.logged.length
      log.logged = log.logged.filter(e => !matches(tokens, e))
      return before - log.logged.length
    }
    // ── texts: a = event class, b = id, x = the arguments block ──
    case 'text': return textOf(c, guidText(a), Number(b), x && typeof x === 'object' ? args(x).list : [])
    case 'className': { const info = classesOf(c).get(guidText(a).toUpperCase()); return info ? info.display || info.name : '' }
    // a = pointer to a string, b = its size, x = the text
    case 'put': return putText(a, Number(b), String(x)) ? 1 : 0
    // ── a filter: fr.self is an FB_TcEventFilter ──
    case 'fClear': filter(fr.self).tokens = []; return 1
    // a = and | or | not | message | alarm | ethercat
    case 'fWord': filter(fr.self).tokens.push({ k: String(a) as 'and' }); return 1
    // a = field, b = eq | ne | gt | lt | like, x = the value (a GUID structure for the event class)
    case 'fCmp': filter(fr.self).tokens.push({ k: 'cmp', field: String(a), op: String(b), value: String(a) === 'class' ? guidText(x) : typeof x === 'number' ? x : String(x) }); return 1
    // a = another filter block
    case 'fGroup': filter(fr.self).tokens.push({ k: 'group', tokens: a && typeof a === 'object' ? [...filter(a).tokens] : [] }); return 1
    case 'fCount': return filter(fr.self).tokens.length
    // ── a listener: fr.self is an FB_ListenerBase2 ──
    // a = a filter block, or nothing for everything
    case 'subscribe': {
      const l = listener(fr.self)
      l.filter = a && typeof a === 'object' ? [...filter(a).tokens] : []
      l.on = true
      log.listeners.add(l)
      return 1
    }
    case 'unsubscribe': { const l = listener(fr.self); l.on = false; l.queue = []; log.listeners.delete(l); return 1 }
    case 'subscribed': { const l = listener(fr.self); if (l.on) log.listeners.add(l); return l.on ? 1 : 0 }
    case 'pending': return listener(fr.self).queue.length
    // a = the FB_TcEvent that gets the oldest event: 1 message, 2 raised, 3 cleared, 4 confirmed, 0 none
    case 'take': {
      const e = listener(fr.self).queue.shift()
      if (!e || !a || typeof a !== 'object') return 0
      received(a).e = e
      return KINDS.indexOf(e.kind) + 1
    }
    // ── a received event: fr.self is an FB_TcEvent ──
    // a = 0 id, 1 severity, 2 time stamp, 3 number of arguments
    case 'evNum': { const e = received(fr.self).e; return e ? [e.eventId, e.severity, stamp(e.time), e.args.length][Number(a)] ?? 0 : 0 }
    // a = 0 source, 1 text, 2 JSON attribute, 3 class name
    case 'evStr': { const e = received(fr.self).e; return e ? [e.source, e.text, e.json, e.className][Number(a)] ?? '' : '' }
    // a = pointer to a GUID
    case 'evGuid': guidTo(a, received(fr.self).e?.eventClass ?? ''); return 1
    // a = the FB_TcArguments that gets the arguments of the event
    case 'evArgs': { const e = received(fr.self).e; if (a && typeof a === 'object') args(a).list = e ? [...e.args] : []; return 1 }
  }
  return 0
}

void reach; void writeAt

const ARGS = ['op', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
export const EVENT_NATIVES: Record<string, NativeDef> = {
  __fs_ev: fn('__FS_EV', ARGS, 'sxxxxxxxx', T.LINT, (fr, c, what, a, b, x, y, z, f, g, h) => Number(op(fr, c, what, a, b, x, y, z, f, g, h)) || 0, 1),
  __fs_ev_s: fn('__FS_EV_S', ARGS, 'sxxxxxxxx', strType(255), (fr, c, what, a, b, x, y, z, f, g, h) => String(op(fr, c, what, a, b, x, y, z, f, g, h)), 1),
}

// ───────── event classes from a TwinCAT project ─────────

export interface EventClassDef { name: string; guid: string; display: string; events: { name: string; id: number; display: string; severity: string }[] }

/** The event classes a .tsproj or .tmc file defines. */
export function eventClassesIn(xml: string): EventClassDef[] {
  const out: EventClassDef[] = []
  const cdata = (s: string) => (/<!\[CDATA\[([\s\S]*?)\]\]>/.exec(s)?.[1] ?? s.replace(/<[^>]*>/g, '')).trim()
  for (const m of xml.matchAll(/<DataType\b[^>]*>([\s\S]*?)<\/DataType>/g)) {
    const body = m[1]
    if (!/<EventId\b/.test(body)) continue
    const head = /<Name\b[^>]*\bGUID="(\{[0-9A-Fa-f-]+\})"[^>]*>([^<]*)<\/Name>/.exec(body)
    if (!head || !/^[A-Za-z_]\w*$/.test(head[2].trim())) continue
    const def: EventClassDef = { name: head[2].trim(), guid: head[1].toUpperCase(), display: cdata(/<DisplayName\b[^>]*>([\s\S]*?)<\/DisplayName>/.exec(body.split('<EventId')[0])?.[1] ?? ''), events: [] }
    for (const e of body.matchAll(/<EventId\b[^>]*>([\s\S]*?)<\/EventId>/g)) {
      const n = /<Name\b[^>]*\bId="(\d+)"[^>]*>([^<]*)<\/Name>/.exec(e[1])
      if (!n || !/^[A-Za-z_]\w*$/.test(n[2].trim())) continue
      def.events.push({ name: n[2].trim(), id: +n[1], display: cdata(/<DisplayName\b[^>]*>([\s\S]*?)<\/DisplayName>/.exec(e[1])?.[1] ?? ''), severity: /<Severity>\s*(\w+)\s*<\/Severity>/.exec(e[1])?.[1] ?? 'Info' })
    }
    if (def.events.length && !out.some(o => o.name.toLowerCase() === def.name.toLowerCase())) out.push(def)
  }
  return out
}

/** TC_EVENTS as Structured Text: what TwinCAT generates from the event classes of a project. */
export function eventClassesSt(defs: EventClassDef[]): string {
  const quote = (s: string) => encodeURIComponent(s).replace(/'/g, '%27')
  const guid = (g: string) => {
    const h = g.replace(/[^0-9A-Fa-f]/g, '').padEnd(32, '0')
    const d4 = Array.from({ length: 8 }, (_, i) => `16#${h.slice(16 + i * 2, 18 + i * 2)}`).join(', ')
    return `(Data1 := 16#${h.slice(0, 8)}, Data2 := 16#${h.slice(8, 12)}, Data3 := 16#${h.slice(12, 16)}, Data4 := [${d4}])`
  }
  const sev = (s: string) => (SEVERITY as readonly string[]).find(x => x.toLowerCase() === s.toLowerCase()) ?? 'Info'
  // a pragma ends at the first closing brace, so the class is written without its braces
  const types = defs.map(d => `{attribute 'TcEventClass' := '${d.guid.replace(/[{}]/g, '')}'}
{attribute 'DisplayName' := '${quote(d.display)}'}
TYPE ST_TcEventClass_${d.name} :
STRUCT
${d.events.map(e => `    {attribute 'TcEventId' := '${e.id}'}
    {attribute 'DisplayName' := '${quote(e.display)}'}
    ${e.name} : TcEventEntry := (uuidEventClass := ${guid(d.guid)}, nEventId := ${e.id}, eSeverity := TcEventSeverity.${sev(e.severity)});`).join('\n')}
END_STRUCT
END_TYPE
`).join('\n')
  return `// The event classes of the TwinCAT project, as its PLC code sees them: TC_EVENTS.<class>.<event>.
// Written by FirstScan from the project's .tsproj and .tmc files.
${types}
VAR_GLOBAL CONSTANT
${defs.map(d => `    ${d.name} : ST_TcEventClass_${d.name};`).join('\n')}
END_VAR
`
}

// ───────── the Structured Text ─────────

const E_FAIL = '-2147467259'
/** The Add… methods of the arguments: [name, type]. */
const ADD: [string, string][] = [
  ['Bool', 'BOOL'], ['Byte', 'BYTE'], ['DInt', 'DINT'], ['DWord', 'DWORD'], ['Int', 'INT'], ['LInt', 'LINT'], ['LReal', 'LREAL'], ['Real', 'REAL'],
  ['SInt', 'SINT'], ['UDInt', 'UDINT'], ['UInt', 'UINT'], ['ULInt', 'ULINT'], ['USInt', 'USINT'], ['Word', 'WORD'],
]
const addDecl = (body: boolean) => ADD.map(([n, t]) => `METHOD Add${n} : I_TcArguments
VAR_INPUT
    value : ${t};
END_VAR
${body ? `__FS_EV('argAdd', value);\nAdd${n} := THIS^;\n` : ''}END_METHOD`).join('\n')
const ARG_REST = (body: boolean) => `METHOD AddString : I_TcArguments
VAR_IN_OUT CONSTANT
    value : STRING;
END_VAR
${body ? `__FS_EV('argAdd', value);\nAddString := THIS^;\n` : ''}END_METHOD
METHOD AddWString : I_TcArguments
VAR_IN_OUT CONSTANT
    value : WSTRING;
END_VAR
${body ? `__FS_EV('argAdd', WSTRING_TO_STRING(value));\nAddWString := THIS^;\n` : ''}END_METHOD
METHOD AddBlob : I_TcArguments
VAR_INPUT
    pData : PVOID;
    cbData : UINT;
END_VAR
${body ? `__FS_EV('argAdd', DATA_TO_HEXSTR(pData, cbData, FALSE));\nAddBlob := THIS^;\n` : ''}END_METHOD
METHOD AddEventReferenceId : I_TcArguments
VAR_INPUT
    nEventId : UDINT;
END_VAR
${body ? `__FS_EV('argAdd', nEventId);\nAddEventReferenceId := THIS^;\n` : ''}END_METHOD
METHOD AddEventReferenceIdGuid : I_TcArguments
VAR_INPUT
    nEventId : UDINT;
    EventClass : GUID;
END_VAR
${body ? `__FS_EV('argAdd', __FS_EV_S('text', EventClass, nEventId, 0));\nAddEventReferenceIdGuid := THIS^;\n` : ''}END_METHOD
METHOD AddEventReferenceEx : I_TcArguments
VAR_INPUT
    stEventEntry : TcEventEntry;
END_VAR
${body ? `__FS_EV('argAdd', __FS_EV_S('text', stEventEntry.uuidEventClass, stEventEntry.nEventId, 0));\nAddEventReferenceEx := THIS^;\n` : ''}END_METHOD
METHOD Clear : I_TcArguments
${body ? `__FS_EV('argClear');\nClear := THIS^;\n` : ''}END_METHOD`

/** What every event has: the methods of I_TcEventBase, with (body) or without their code. */
const BASE_METHODS = (body: boolean) => `METHOD EqualsTo : BOOL
VAR_INPUT
    ipOther : I_TcEventBase;
END_VAR
${body ? `EqualsTo := ipOther <> 0 AND_THEN (ipOther.nEventId = _id AND ipOther.eSeverity = _severity AND __FS_GUIDEQ(ipOther.EventClass, _class));\n` : ''}END_METHOD
METHOD EqualsToEventClass : BOOL
VAR_INPUT
    OtherEventClass : GUID;
END_VAR
${body ? `EqualsToEventClass := __FS_GUIDEQ(OtherEventClass, _class);\n` : ''}END_METHOD
METHOD EqualsToEventEntry : BOOL
VAR_INPUT
    OtherEventClass : GUID;
    nOtherEventID : UDINT;
    eOtherSeverity : TcEventSeverity;
END_VAR
${body ? `EqualsToEventEntry := nOtherEventID = _id AND eOtherSeverity = _severity AND __FS_GUIDEQ(OtherEventClass, _class);\n` : ''}END_METHOD
METHOD EqualsToEventEntryEx : BOOL
VAR_INPUT
    stOther : TcEventEntry;
END_VAR
${body ? `EqualsToEventEntryEx := stOther.nEventId = _id AND stOther.eSeverity = _severity AND __FS_GUIDEQ(stOther.uuidEventClass, _class);\n` : ''}END_METHOD
METHOD GetJsonAttribute : HRESULT
VAR_INPUT
    sJsonAttribute : REFERENCE TO STRING;
    nJsonAttribute : UDINT;
END_VAR
${body ? `GetJsonAttribute := SEL(__FS_EV('put', ADR(sJsonAttribute), nJsonAttribute, _json) <> 0, ${E_FAIL}, 0);\n` : ''}END_METHOD
METHOD RequestEventClassName : BOOL
VAR_INPUT
    nLangId : DINT;
    sResult : REFERENCE TO STRING;
    nResultSize : UDINT;
END_VAR
VAR_OUTPUT
    bError : BOOL;
    hrErrorCode : HRESULT;
END_VAR
${body ? `bError := __FS_EV('put', ADR(sResult), nResultSize, __FS_EV_S('className', _class)) = 0;\nIF bError THEN hrErrorCode := ${E_FAIL}; END_IF\nRequestEventClassName := TRUE;\n` : ''}END_METHOD
METHOD RequestEventText : BOOL
VAR_INPUT
    nLangId : DINT;
    sResult : REFERENCE TO STRING;
    nResultSize : UDINT;
END_VAR
VAR_OUTPUT
    bError : BOOL;
    hrErrorCode : HRESULT;
END_VAR
${body ? `bError := __FS_EV('put', ADR(sResult), nResultSize, __FS_EV_S('text', _class, _id, _args)) = 0;\nIF bError THEN hrErrorCode := ${E_FAIL}; END_IF\nRequestEventText := TRUE;\n` : ''}END_METHOD`

const BASE_PROPS = `PROPERTY eSeverity : TcEventSeverity
END_PROPERTY
PROPERTY stEventEntry : TcEventEntry
END_PROPERTY
PROPERTY EventClass : GUID
END_PROPERTY
PROPERTY nEventId : UDINT
END_PROPERTY
PROPERTY ipArguments : I_TcArguments
END_PROPERTY
PROPERTY ipSourceInfo : I_TcSourceInfo
END_PROPERTY`

/** A comparison of a filter: the block that stands behind fbFilter.Severity, fbFilter.EventId and so on. */
const compareBlock = (name: string, itf: string, type: string, ops: [string, string][], value = 'value') => `
INTERFACE ${itf}
${ops.map(([m]) => `METHOD ${m} : I_TcLogicalExpression\nVAR_INPUT\n    value : ${type};\nEND_VAR\nEND_METHOD`).join('\n')}
END_INTERFACE

{attribute 'hide'}
FUNCTION_BLOCK ${name} IMPLEMENTS ${itf}
VAR
    {attribute 'hide'} _filter : POINTER TO FB_TcEventFilter;
    {attribute 'hide'} _field : STRING(15);
END_VAR
{attribute 'hide'}
METHOD __Of : ${itf}
VAR_INPUT
    pFilter : POINTER TO FB_TcEventFilter;
    sField : STRING(15);
END_VAR
_filter := pFilter;
_field := sField;
__Of := THIS^;
END_METHOD
${ops.map(([m, o]) => `METHOD ${m} : I_TcLogicalExpression\nVAR_INPUT\n    value : ${type};\nEND_VAR\n${m} := _filter^.__Cmp(_field, '${o}', ${value});\nEND_METHOD`).join('\n')}
END_FUNCTION_BLOCK
`
const NUMBER_OPS: [string, string][] = [['EqualTo', 'eq'], ['NotEqualTo', 'ne'], ['GreaterThan', 'gt'], ['LessThan', 'lt']]

export const EVENT_LIB = `
{attribute 'qualified_only'}
TYPE TcEventSeverity : (Verbose := 0, Info := 1, Warning := 2, Error := 3, Critical := 4); END_TYPE

{attribute 'qualified_only'}
TYPE TcEventConfirmationState : (NotSupported := 0, NotRequired := 1, WaitForConfirmation := 2, Confirmed := 3, Reset := 4); END_TYPE

// Language numbers, for the methods that ask for one. The texts here have one language only.
{attribute 'qualified_only'}
TYPE TcLcid : (cs_CZ := 1029, da_DK := 1030, de_DE := 1031, en_US := 1033, fi_FI := 1035, fr_FR := 1036, it_IT := 1040, ja_JP := 1041, ko_KR := 1042,
    nl_NL := 1043, nb_NO := 1044, pl_PL := 1045, pt_BR := 1046, ru_RU := 1049, sv_SE := 1053, tr_TR := 1055, zh_CN := 2052, en_GB := 2057, es_ES := 3082) DINT;
END_TYPE

// An event: its class, its number in the class and how serious it is.
TYPE TcEventEntry :
STRUCT
    uuidEventClass : GUID;
    nEventId : UDINT;
    eSeverity : TcEventSeverity;
END_STRUCT
END_TYPE

VAR_GLOBAL CONSTANT
    EMPTY_EVENT_CLASS : GUID := (Data1 := 16#0, Data2 := 16#0, Data3 := 16#0, Data4 := [16#0, 16#0, 16#0, 16#0, 16#0, 16#0, 16#0, 16#0]);
    EMPTY_EVENT_ID : UDINT := 16#0;
    EMPTY_SEVERITY : TcEventSeverity := TcEventSeverity.Verbose;
    SUCCESS_EVENT : TcEventEntry := (uuidEventClass := (Data1 := 16#0, Data2 := 16#0, Data3 := 16#0, Data4 := [16#0, 16#0, 16#0, 16#0, 16#0, 16#0, 16#0, 16#0]), nEventId := 16#0, eSeverity := TcEventSeverity.Verbose);
END_VAR

VAR_GLOBAL
    nLangId_OnlineMonitoring : DINT := 1033;
END_VAR

FUNCTION __FS_GUIDEQ : BOOL
VAR_INPUT
    a : GUID;
    b : GUID;
END_VAR
__FS_GUIDEQ := a.Data1 = b.Data1 AND a.Data2 = b.Data2 AND a.Data3 = b.Data3 AND a.Data4[0] = b.Data4[0] AND a.Data4[1] = b.Data4[1] AND a.Data4[2] = b.Data4[2]
    AND a.Data4[3] = b.Data4[3] AND a.Data4[4] = b.Data4[4] AND a.Data4[5] = b.Data4[5] AND a.Data4[6] = b.Data4[6] AND a.Data4[7] = b.Data4[7];
END_FUNCTION

// ───────── arguments ─────────
// The values that fill the {0}, {1} … of an event's text. The Add methods can be chained:
// fbMsg.ipArguments.Clear().AddDInt(42).AddString('abc').

INTERFACE I_TcArguments
${addDecl(false)}
${ARG_REST(false)}
END_INTERFACE

FUNCTION_BLOCK FB_TcArguments IMPLEMENTS I_TcArguments
${addDecl(true)}
${ARG_REST(true)}
METHOD IsEmpty : BOOL
IsEmpty := __FS_EV('argCount') = 0;
END_METHOD
PROPERTY nCount : UDINT
GET
nCount := LINT_TO_UDINT(__FS_EV('argCount'));
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

// ───────── where an event comes from ─────────

INTERFACE I_TcSourceInfo
METHOD EqualsTo : BOOL
VAR_INPUT
    ipOther : I_TcSourceInfo;
END_VAR
END_METHOD
PROPERTY guid : GUID
END_PROPERTY
PROPERTY nId : UDINT
END_PROPERTY
PROPERTY sName : STRING(255)
END_PROPERTY
END_INTERFACE

FUNCTION_BLOCK FB_TcSourceInfo IMPLEMENTS I_TcSourceInfo
VAR
    {attribute 'hide'} _name : STRING(255);
    {attribute 'hide'} _id : UDINT;
    {attribute 'hide'} _guid : GUID;
END_VAR
PROPERTY sName : STRING(255)
GET
sName := _name;
END_GET
SET
_name := sName;
END_SET
END_PROPERTY
PROPERTY nId : UDINT
GET
nId := _id;
END_GET
SET
_id := nId;
END_SET
END_PROPERTY
PROPERTY guid : GUID
GET
guid := _guid;
END_GET
SET
_guid := guid;
END_SET
END_PROPERTY
METHOD EqualsTo : BOOL
VAR_INPUT
    ipOther : I_TcSourceInfo;
END_VAR
EqualsTo := ipOther <> 0 AND_THEN (ipOther.sName = _name AND ipOther.nId = _id AND __FS_GUIDEQ(ipOther.guid, _guid));
END_METHOD
METHOD Clear
_name := '';
_id := 0;
_guid := EMPTY_EVENT_CLASS;
END_METHOD
METHOD ExtendName : BOOL
VAR_INPUT
    sExtension : STRING(255);
END_VAR
ExtendName := LEN(_name) + LEN(sExtension) <= 255;
IF ExtendName THEN _name := CONCAT(_name, sExtension); END_IF
END_METHOD
// The name of the place in the program this block is declared at.
METHOD ResetToDefault
_name := __FS_JS_S('symName', '', ADR(THIS^));
_id := 0;
_guid := EMPTY_EVENT_CLASS;
END_METHOD
END_FUNCTION_BLOCK

// ───────── what every event has ─────────

INTERFACE I_TcEventBase
${BASE_METHODS(false)}
${BASE_PROPS}
END_INTERFACE

INTERFACE I_TcMessage EXTENDS I_TcEventBase
METHOD Send : HRESULT
VAR_INPUT
    nTimeStamp : ULINT;
END_VAR
END_METHOD
END_INTERFACE

FUNCTION_BLOCK FB_TcEventBase IMPLEMENTS I_TcEventBase
VAR
    {attribute 'hide'} _class : GUID;
    {attribute 'hide'} _id : UDINT;
    {attribute 'hide'} _severity : TcEventSeverity;
    {attribute 'hide'} _json : STRING(255);
    {attribute 'hide'} _source : I_TcSourceInfo;
    {attribute 'hide'} _sourceName : STRING(255);
    {attribute 'hide'} _own : FB_TcSourceInfo;
    {attribute 'hide'} _args : FB_TcArguments;
    {attribute 'hide'} _made : BOOL;
END_VAR
${BASE_METHODS(true)}
PROPERTY eSeverity : TcEventSeverity
GET
eSeverity := _severity;
END_GET
END_PROPERTY
PROPERTY EventClass : GUID
GET
EventClass := _class;
END_GET
END_PROPERTY
PROPERTY nEventId : UDINT
GET
nEventId := _id;
END_GET
END_PROPERTY
PROPERTY nUniqueId : UDINT
GET
nUniqueId := _id;
END_GET
END_PROPERTY
PROPERTY stEventEntry : TcEventEntry
GET
stEventEntry.uuidEventClass := _class;
stEventEntry.nEventId := _id;
stEventEntry.eSeverity := _severity;
END_GET
END_PROPERTY
PROPERTY ipArguments : I_TcArguments
GET
ipArguments := _args;
END_GET
END_PROPERTY
PROPERTY ipSourceInfo : I_TcSourceInfo
GET
ipSourceInfo := _source;
END_GET
END_PROPERTY
METHOD Release : HRESULT
_made := FALSE;
END_METHOD
// what Create and CreateEx share: without a source of its own, the event names the place it is declared at
{attribute 'hide'}
METHOD __Make
VAR_INPUT
    eventClass : GUID;
    nId : UDINT;
    eSev : TcEventSeverity;
    ipSource : I_TcSourceInfo;
END_VAR
_class := eventClass;
_id := nId;
_severity := eSev;
IF ipSource = 0 THEN
    _own.sName := __FS_JS_S('symName', '', ADR(THIS^));
    _source := _own;
ELSE
    _source := ipSource;
END_IF
_sourceName := _source.sName;
_made := TRUE;
END_METHOD
END_FUNCTION_BLOCK

// ───────── a message ─────────

FUNCTION_BLOCK FB_TcMessage EXTENDS FB_TcEventBase IMPLEMENTS I_TcMessage
VAR
    {attribute 'hide'} _sent : ULINT;
END_VAR
METHOD Create : HRESULT
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    eSeverity : TcEventSeverity;
    ipSourceInfo : I_TcSourceInfo := 0;
END_VAR
__Make(eventClass, nEventId, eSeverity, ipSourceInfo);
END_METHOD
METHOD CreateEx : HRESULT
VAR_INPUT
    stEventEntry : TcEventEntry;
    ipSourceInfo : I_TcSourceInfo := 0;
END_VAR
__Make(stEventEntry.uuidEventClass, stEventEntry.nEventId, stEventEntry.eSeverity, ipSourceInfo);
END_METHOD
METHOD SetJsonAttribute : HRESULT
VAR_IN_OUT CONSTANT
    sJsonAttribute : STRING;
END_VAR
_json := sJsonAttribute;
END_METHOD
// 0 as the time stamp means now.
METHOD Send : HRESULT
VAR_INPUT
    nTimeStamp : ULINT;
END_VAR
IF NOT _made THEN Send := ${E_FAIL}; RETURN; END_IF
_sourceName := _source.sName;
IF nTimeStamp = 0 THEN _sent := LINT_TO_ULINT(__FS_EV('now')); ELSE _sent := nTimeStamp; END_IF
__FS_EV('send', 0, _class, _id, _severity, _sourceName, _args, _json, nTimeStamp);
END_METHOD
PROPERTY nTimeSent : ULINT
GET
nTimeSent := _sent;
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

// ───────── an alarm ─────────
// It is raised and cleared, and with bWithConfirmation somebody has to confirm it as well.

FUNCTION_BLOCK FB_TcAlarm EXTENDS FB_TcEventBase
VAR
    {attribute 'hide'} _confirm : BOOL;
END_VAR
METHOD Create : HRESULT
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    eSeverity : TcEventSeverity;
    bWithConfirmation : BOOL;
    ipSourceInfo : I_TcSourceInfo := 0;
END_VAR
__Make(eventClass, nEventId, eSeverity, ipSourceInfo);
_confirm := bWithConfirmation;
__FS_EV('alarmNew', _class, _id, _sourceName, _severity, _confirm);
END_METHOD
METHOD CreateEx : HRESULT
VAR_INPUT
    stEventEntry : TcEventEntry;
    bWithConfirmation : BOOL;
    ipSourceInfo : I_TcSourceInfo := 0;
END_VAR
__Make(stEventEntry.uuidEventClass, stEventEntry.nEventId, stEventEntry.eSeverity, ipSourceInfo);
_confirm := bWithConfirmation;
__FS_EV('alarmNew', _class, _id, _sourceName, _severity, _confirm);
END_METHOD
METHOD SetJsonAttribute : HRESULT
VAR_IN_OUT CONSTANT
    sJsonAttribute : STRING;
END_VAR
_json := sJsonAttribute;
END_METHOD
// As CreateEx, for an alarm that needs no confirmation. It is not in Beckhoff's manual; their
// samples call it with an event entry and the source.
METHOD CreateEx2 : HRESULT
VAR_INPUT
    stEventEntry : TcEventEntry;
    ipSourceInfo : I_TcSourceInfo := 0;
END_VAR
__Make(stEventEntry.uuidEventClass, stEventEntry.nEventId, stEventEntry.eSeverity, ipSourceInfo);
_confirm := FALSE;
__FS_EV('alarmNew', _class, _id, _sourceName, _severity, _confirm);
END_METHOD
// The alarm as an event, once it was created; nothing (0) before.
PROPERTY ipEvent : I_TcEventBase
GET
IF _made THEN ipEvent := THIS^; ELSE ipEvent := 0; END_IF
END_GET
END_PROPERTY
// S_FALSE when the alarm was raised already.
METHOD Raise : HRESULT
VAR_INPUT
    nTimeStamp : ULINT;
END_VAR
IF NOT _made THEN Raise := ${E_FAIL}; RETURN; END_IF
IF __FS_EV('alarmSet', _class, _id, _sourceName, 1, nTimeStamp, FALSE) = 0 THEN Raise := 1; RETURN; END_IF
__FS_EV('send', 1, _class, _id, _severity, _sourceName, _args, _json, nTimeStamp);
END_METHOD
METHOD Clear : HRESULT
VAR_INPUT
    nTimeStamp : ULINT;
    bResetConfirmation : BOOL := FALSE;
END_VAR
IF NOT _made THEN Clear := ${E_FAIL}; RETURN; END_IF
IF __FS_EV('alarmSet', _class, _id, _sourceName, 2, nTimeStamp, bResetConfirmation) = 0 THEN Clear := 1; RETURN; END_IF
__FS_EV('send', 2, _class, _id, _severity, _sourceName, _args, _json, nTimeStamp);
END_METHOD
METHOD Confirm : HRESULT
VAR_INPUT
    nTimeStamp : ULINT;
END_VAR
IF NOT _made THEN Confirm := ${E_FAIL}; RETURN; END_IF
IF __FS_EV('alarmSet', _class, _id, _sourceName, 3, nTimeStamp, FALSE) = 0 THEN Confirm := 1; RETURN; END_IF
__FS_EV('send', 3, _class, _id, _severity, _sourceName, _args, _json, nTimeStamp);
END_METHOD
PROPERTY bRaised : BOOL
GET
bRaised := __FS_EV('alarmGet', _class, _id, _sourceName, 0) <> 0;
END_GET
END_PROPERTY
// Raised, or still waiting for its confirmation.
PROPERTY bActive : BOOL
GET
bActive := __FS_EV('alarmGet', _class, _id, _sourceName, 0) <> 0 OR __FS_EV('alarmGet', _class, _id, _sourceName, 1) = 2;
END_GET
END_PROPERTY
PROPERTY eConfirmationState : TcEventConfirmationState
GET
eConfirmationState := LINT_TO_DINT(__FS_EV('alarmGet', _class, _id, _sourceName, 1));
END_GET
END_PROPERTY
PROPERTY nTimeRaised : ULINT
GET
nTimeRaised := LINT_TO_ULINT(__FS_EV('alarmGet', _class, _id, _sourceName, 2));
END_GET
END_PROPERTY
PROPERTY nTimeCleared : ULINT
GET
nTimeCleared := LINT_TO_ULINT(__FS_EV('alarmGet', _class, _id, _sourceName, 3));
END_GET
END_PROPERTY
PROPERTY nTimeConfirmed : ULINT
GET
nTimeConfirmed := LINT_TO_ULINT(__FS_EV('alarmGet', _class, _id, _sourceName, 4));
END_GET
END_PROPERTY
// for FB_TcEventLogger.GetAlarm: become the alarm that is known under these values
{attribute 'hide'}
METHOD __Attach
VAR_INPUT
    eventClass : GUID;
    nId : UDINT;
    eSev : TcEventSeverity;
    sSource : STRING(255);
END_VAR
_class := eventClass;
_id := nId;
_severity := eSev;
_own.sName := sSource;
_source := _own;
_sourceName := sSource;
_made := TRUE;
END_METHOD
END_FUNCTION_BLOCK

// ───────── an event as a listener receives it ─────────

FUNCTION_BLOCK FB_TcEvent EXTENDS FB_TcEventBase
{attribute 'hide'}
METHOD __Load
__FS_EV('evGuid', ADR(_class));
_id := LINT_TO_UDINT(__FS_EV('evNum', 0));
_severity := LINT_TO_DINT(__FS_EV('evNum', 1));
_json := __FS_EV_S('evStr', 2);
_own.sName := __FS_EV_S('evStr', 0);
_source := _own;
_sourceName := _own.sName;
__FS_EV('evArgs', _args);
_made := TRUE;
END_METHOD
PROPERTY nTimestamp : ULINT
GET
nTimestamp := LINT_TO_ULINT(__FS_EV('evNum', 2));
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

// ───────── filters ─────────
// fbFilter.Clear().IsMessage().AND_OP().Severity.GreaterThan(TcEventSeverity.Warning)
// Conditions are joined with AND_OP and OR_OP (AND first), NOT_OP turns the next one round.

INTERFACE I_TcEventFilterBase
END_INTERFACE

INTERFACE I_TcLogicalExpression EXTENDS I_TcEventFilterBase
METHOD AND_OP : I_TcBinaryExpression
END_METHOD
METHOD OR_OP : I_TcBinaryExpression
END_METHOD
END_INTERFACE
${compareBlock('__FB_TcGuidCompare', 'I_TcGuidCompare', 'GUID', [['EqualTo', 'eq'], ['NotEqualTo', 'ne']])}${compareBlock('__FB_TcUDIntCompare', 'I_TcUDIntCompare', 'UDINT', NUMBER_OPS)}${compareBlock('__FB_TcULIntCompare', 'I_TcULIntCompare', 'ULINT', NUMBER_OPS)}${compareBlock('__FB_TcSeverityCompare', 'I_TcSeverityCompare', 'TcEventSeverity', NUMBER_OPS)}${compareBlock('__FB_TcStringCompare', 'I_TcStringCompare', 'STRING(255)', [['EqualTo', 'eq'], ['NotEqualTo', 'ne'], ['Like', 'like']])}
INTERFACE I_TcSourceInfoExpression
PROPERTY Name : I_TcStringCompare
END_PROPERTY
PROPERTY Id : I_TcUDIntCompare
END_PROPERTY
END_INTERFACE

INTERFACE I_TcEtherCATDeviceExpression
METHOD IsEtherCATDevice : I_TcLogicalExpression
END_METHOD
END_INTERFACE

INTERFACE I_TcExpressionBase EXTENDS I_TcEventFilterBase
METHOD FilterExpression : I_TcLogicalExpression
VAR_INPUT
    ipExpression : I_TcEventFilterBase;
END_VAR
END_METHOD
METHOD IsAlarm : I_TcLogicalExpression
END_METHOD
METHOD IsMessage : I_TcLogicalExpression
END_METHOD
METHOD NOT_OP : I_TcBinaryExpression
END_METHOD
PROPERTY EventClass : I_TcGuidCompare
END_PROPERTY
PROPERTY EventId : I_TcUDIntCompare
END_PROPERTY
PROPERTY Severity : I_TcSeverityCompare
END_PROPERTY
PROPERTY Source : I_TcSourceInfoExpression
END_PROPERTY
PROPERTY TimeRaised : I_TcULIntCompare
END_PROPERTY
PROPERTY EtherCATDevice : I_TcEtherCATDeviceExpression
END_PROPERTY
END_INTERFACE

INTERFACE I_TcBinaryExpression EXTENDS I_TcExpressionBase
END_INTERFACE

INTERFACE I_TcEventFilter EXTENDS I_TcEventFilterBase
METHOD Clear : I_TcBinaryExpression
END_METHOD
END_INTERFACE

FUNCTION_BLOCK FB_TcEventFilter IMPLEMENTS I_TcEventFilter, I_TcBinaryExpression, I_TcLogicalExpression, I_TcSourceInfoExpression, I_TcEtherCATDeviceExpression
VAR
    {attribute 'hide'} _guid : __FB_TcGuidCompare;
    {attribute 'hide'} _udint : __FB_TcUDIntCompare;
    {attribute 'hide'} _ulint : __FB_TcULIntCompare;
    {attribute 'hide'} _sev : __FB_TcSeverityCompare;
    {attribute 'hide'} _str : __FB_TcStringCompare;
END_VAR
METHOD Clear : I_TcBinaryExpression
__FS_EV('fClear');
Clear := THIS^;
END_METHOD
METHOD IsAlarm : I_TcLogicalExpression
__FS_EV('fWord', 'alarm');
IsAlarm := THIS^;
END_METHOD
METHOD IsMessage : I_TcLogicalExpression
__FS_EV('fWord', 'message');
IsMessage := THIS^;
END_METHOD
METHOD NOT_OP : I_TcBinaryExpression
__FS_EV('fWord', 'not');
NOT_OP := THIS^;
END_METHOD
METHOD AND_OP : I_TcBinaryExpression
__FS_EV('fWord', 'and');
AND_OP := THIS^;
END_METHOD
METHOD OR_OP : I_TcBinaryExpression
__FS_EV('fWord', 'or');
OR_OP := THIS^;
END_METHOD
METHOD FilterExpression : I_TcLogicalExpression
VAR_INPUT
    ipExpression : I_TcEventFilterBase;
END_VAR
__FS_EV('fGroup', ipExpression);
FilterExpression := THIS^;
END_METHOD
METHOD IsEtherCATDevice : I_TcLogicalExpression
__FS_EV('fWord', 'ethercat');
IsEtherCATDevice := THIS^;
END_METHOD
{attribute 'hide'}
METHOD __Cmp : I_TcLogicalExpression
VAR_INPUT
    sField : STRING(15);
    sOp : STRING(7);
    value : ANY;
END_VAR
VAR
    g : GUID;
    n : ULINT;
    s : STRING(255);
END_VAR
IF sField = 'class' THEN
    MEMCPY(ADR(g), value.pValue, SIZEOF(g));
    __FS_EV('fCmp', sField, sOp, g);
ELSIF value.TypeClass = __SYSTEM.TYPE_CLASS.TYPE_STRING THEN
    MEMCPY(ADR(s), value.pValue, MIN(DINT_TO_UDINT(value.diSize), SIZEOF(s)));
    __FS_EV('fCmp', sField, sOp, s);
ELSE
    MEMCPY(ADR(n), value.pValue, MIN(DINT_TO_UDINT(value.diSize), 8));
    __FS_EV('fCmp', sField, sOp, ULINT_TO_LREAL(n));
END_IF
__Cmp := THIS^;
END_METHOD
PROPERTY EventClass : I_TcGuidCompare
GET
EventClass := _guid.__Of(ADR(THIS^), 'class');
END_GET
END_PROPERTY
PROPERTY EventId : I_TcUDIntCompare
GET
EventId := _udint.__Of(ADR(THIS^), 'id');
END_GET
END_PROPERTY
PROPERTY Severity : I_TcSeverityCompare
GET
Severity := _sev.__Of(ADR(THIS^), 'severity');
END_GET
END_PROPERTY
PROPERTY TimeRaised : I_TcULIntCompare
GET
TimeRaised := _ulint.__Of(ADR(THIS^), 'time');
END_GET
END_PROPERTY
PROPERTY Source : I_TcSourceInfoExpression
GET
Source := THIS^;
END_GET
END_PROPERTY
PROPERTY EtherCATDevice : I_TcEtherCATDeviceExpression
GET
EtherCATDevice := THIS^;
END_GET
END_PROPERTY
PROPERTY Name : I_TcStringCompare
GET
Name := _str.__Of(ADR(THIS^), 'source');
END_GET
END_PROPERTY
PROPERTY Id : I_TcUDIntCompare
GET
Id := _udint.__Of(ADR(THIS^), 'sourceId');
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

// ───────── a listener ─────────
// A block that EXTENDS this one and has its own OnMessageSent, OnAlarmRaised … is told about the
// events that pass its filter. Call Execute every cycle.

FUNCTION_BLOCK FB_ListenerBase2
VAR
    {attribute 'hide'} _event : FB_TcEvent;
    {attribute 'hide'} _n : LINT;
    {attribute 'hide'} _kind : LINT;
END_VAR
METHOD Subscribe2 : HRESULT
VAR_INPUT
    ipEventFilter : I_TcEventFilterBase;
END_VAR
__FS_EV('subscribe', ipEventFilter);
END_METHOD
// The older way to subscribe, with filter configurations of the TwinCAT system: here it means every event.
METHOD Subscribe : HRESULT
VAR_INPUT
    ipMessageFilterConfig : PVOID;
    ipAlarmFilterConfig : PVOID;
END_VAR
__FS_EV('subscribe', 0);
END_METHOD
METHOD Unsubscribe : HRESULT
__FS_EV('unsubscribe');
END_METHOD
PROPERTY bSubscribed : BOOL
GET
bSubscribed := __FS_EV('subscribed') <> 0;
END_GET
END_PROPERTY
METHOD Execute : HRESULT
_n := __FS_EV('pending');
WHILE _n > 0 DO
    _kind := __FS_EV('take', _event);
    _event.__Load();
    CASE LINT_TO_INT(_kind) OF
        1: THIS^.OnMessageSent(_event);
        2: THIS^.OnAlarmRaised(_event);
        3: THIS^.OnAlarmCleared(_event);
        4: THIS^.OnAlarmConfirmed(_event);
    END_CASE
    _n := _n - 1;
END_WHILE
END_METHOD
METHOD OnMessageSent : HRESULT
VAR_INPUT
    fbEvent : REFERENCE TO FB_TcEvent;
END_VAR
END_METHOD
METHOD OnAlarmRaised : HRESULT
VAR_INPUT
    fbEvent : REFERENCE TO FB_TcEvent;
END_VAR
END_METHOD
METHOD OnAlarmCleared : HRESULT
VAR_INPUT
    fbEvent : REFERENCE TO FB_TcEvent;
END_VAR
END_METHOD
METHOD OnAlarmConfirmed : HRESULT
VAR_INPUT
    fbEvent : REFERENCE TO FB_TcEvent;
END_VAR
END_METHOD
METHOD OnAlarmDisposed : HRESULT
VAR_INPUT
    fbEvent : REFERENCE TO FB_TcEvent;
END_VAR
END_METHOD
END_FUNCTION_BLOCK

// ───────── asking for a text ─────────
// On a controller the text comes later; here it is there at once, in the one language the project has.

FUNCTION_BLOCK FB_AsyncStrResult
VAR
    {attribute 'hide'} _text : STRING(255);
    {attribute 'hide'} _have : BOOL;
END_VAR
PROPERTY bBusy : BOOL
GET
bBusy := FALSE;
END_GET
END_PROPERTY
PROPERTY bError : BOOL
GET
bError := NOT _have;
END_GET
END_PROPERTY
PROPERTY hrErrorCode : HRESULT
GET
IF NOT _have THEN hrErrorCode := ${E_FAIL}; END_IF
END_GET
END_PROPERTY
METHOD GetString : BOOL
VAR_INPUT
    sResult : REFERENCE TO STRING;
    nResult : UDINT;
END_VAR
GetString := _have AND_THEN __FS_EV('put', ADR(sResult), nResult, _text) <> 0;
END_METHOD
METHOD Clear
_text := '';
_have := FALSE;
END_METHOD
{attribute 'hide'}
METHOD __Set
VAR_INPUT
    sText : STRING(255);
END_VAR
_text := sText;
_have := TRUE;
END_METHOD
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_RequestEventText EXTENDS FB_AsyncStrResult
METHOD Request : BOOL
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    nLangId : DINT;
    ipArgs : I_TcArguments;
END_VAR
__Set(__FS_EV_S('text', eventClass, nEventId, ipArgs));
Request := TRUE;
END_METHOD
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_RequestEventClassName EXTENDS FB_AsyncStrResult
METHOD Request : HRESULT
VAR_INPUT
    eventClass : GUID;
    nLangId : DINT;
END_VAR
__Set(__FS_EV_S('className', eventClass));
END_METHOD
END_FUNCTION_BLOCK

FUNCTION F_GetEventText : HRESULT
VAR_INPUT
    nLangId : DINT;
    fbEventBase : REFERENCE TO FB_TcEventBase;
END_VAR
VAR_IN_OUT
    fbResult : FB_AsyncStrResult;
END_VAR
fbResult.__Set(__FS_EV_S('text', fbEventBase.EventClass, fbEventBase.nEventId, fbEventBase.ipArguments));
END_FUNCTION

FUNCTION F_GetEventClassName : HRESULT
VAR_INPUT
    nLangId : DINT;
    fbEventBase : REFERENCE TO FB_TcEventBase;
END_VAR
VAR_IN_OUT
    fbResult : FB_AsyncStrResult;
END_VAR
fbResult.__Set(__FS_EV_S('className', fbEventBase.EventClass));
END_FUNCTION

// ───────── settings for clearing and exporting ─────────

INTERFACE I_TcClearLoggedEventsSettings
END_INTERFACE
INTERFACE I_TcEventExportSettings
END_INTERFACE

FUNCTION_BLOCK FB_TcClearLoggedEventsSettings IMPLEMENTS I_TcClearLoggedEventsSettings
VAR
    {attribute 'hide'} _filter : I_TcEventFilterBase;
END_VAR
METHOD AddFilter : HRESULT
VAR_INPUT
    ipFilter : I_TcEventFilterBase;
END_VAR
_filter := ipFilter;
END_METHOD
METHOD Clear : HRESULT
_filter := 0;
END_METHOD
{attribute 'hide'}
METHOD __Filter : I_TcEventFilterBase
__Filter := _filter;
END_METHOD
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_TcEventCsvExportSettings IMPLEMENTS I_TcEventExportSettings
METHOD AddFilter : HRESULT
VAR_INPUT
    ipFilter : I_TcEventFilterBase;
END_VAR
END_METHOD
METHOD AddLanguage : HRESULT
VAR_INPUT
    nLangId : DINT;
END_VAR
VAR_IN_OUT CONSTANT
    sName : STRING;
END_VAR
END_METHOD
METHOD Clear : HRESULT
END_METHOD
END_FUNCTION_BLOCK

// ───────── the logger ─────────

FUNCTION_BLOCK FB_TcEventLogger
VAR
    {attribute 'hide'} _g : GUID;
    {attribute 'hide'} _id : UDINT;
    {attribute 'hide'} _src : STRING(255);
    {attribute 'hide'} _sev : DINT;
    {attribute 'hide'} _i : LINT;
    {attribute 'hide'} _noArgs : FB_TcArguments;
END_VAR
{attribute 'hide'}
METHOD __Send : HRESULT
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    eSeverity : TcEventSeverity;
    ipSourceInfo : I_TcSourceInfo;
    nTimeStamp : ULINT;
    ipArguments : I_TcArguments;
    sJson : STRING(255);
END_VAR
IF ipSourceInfo <> 0 THEN _src := ipSourceInfo.sName; ELSE _src := __FS_JS_S('symName', '', ADR(THIS^)); END_IF
__FS_EV('send', 0, eventClass, nEventId, eSeverity, _src, ipArguments, sJson, nTimeStamp);
END_METHOD
METHOD SendMessage : HRESULT
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    eSeverity : TcEventSeverity;
    ipSourceInfo : I_TcSourceInfo := 0;
    nTimeStamp : ULINT := 0;
    ipArguments : I_TcArguments := 0;
END_VAR
__Send(eventClass, nEventId, eSeverity, ipSourceInfo, nTimeStamp, ipArguments, '');
END_METHOD
METHOD SendMessage2 : HRESULT
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    eSeverity : TcEventSeverity;
    ipSourceInfo : I_TcSourceInfo := 0;
    nTimeStamp : ULINT := 0;
    ipArguments : I_TcArguments := 0;
END_VAR
VAR_IN_OUT CONSTANT
    sJsonAttribute : STRING;
END_VAR
__Send(eventClass, nEventId, eSeverity, ipSourceInfo, nTimeStamp, ipArguments, sJsonAttribute);
END_METHOD
METHOD SendMessageEx : HRESULT
VAR_INPUT
    stEventEntry : TcEventEntry;
    ipSourceInfo : I_TcSourceInfo := 0;
    nTimeStamp : ULINT := 0;
    ipArguments : I_TcArguments := 0;
END_VAR
__Send(stEventEntry.uuidEventClass, stEventEntry.nEventId, stEventEntry.eSeverity, ipSourceInfo, nTimeStamp, ipArguments, '');
END_METHOD
METHOD SendMessageEx2 : HRESULT
VAR_INPUT
    stEventEntry : TcEventEntry;
    ipSourceInfo : I_TcSourceInfo := 0;
    nTimeStamp : ULINT := 0;
    ipArguments : I_TcArguments := 0;
END_VAR
VAR_IN_OUT CONSTANT
    sJsonAttribute : STRING;
END_VAR
__Send(stEventEntry.uuidEventClass, stEventEntry.nEventId, stEventEntry.eSeverity, ipSourceInfo, nTimeStamp, ipArguments, sJsonAttribute);
END_METHOD
METHOD IsAlarmRaised : BOOL
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    ipSourceInfo : I_TcSourceInfo := 0;
END_VAR
IF ipSourceInfo <> 0 THEN _src := ipSourceInfo.sName; ELSE _src := ''; END_IF
IsAlarmRaised := __FS_EV('alarmGet', eventClass, nEventId, _src, 0) <> 0;
END_METHOD
METHOD IsAlarmRaisedEx : BOOL
VAR_INPUT
    stEventEntry : TcEventEntry;
    ipSourceInfo : I_TcSourceInfo := 0;
END_VAR
IF ipSourceInfo <> 0 THEN _src := ipSourceInfo.sName; ELSE _src := ''; END_IF
IsAlarmRaisedEx := __FS_EV('alarmGet', stEventEntry.uuidEventClass, stEventEntry.nEventId, _src, 0) <> 0;
END_METHOD
// The alarm that some block created with these values: fbAlarm then stands for it.
METHOD GetAlarm : HRESULT
VAR_INPUT
    eventClass : GUID;
    nEventId : UDINT;
    ipSourceInfo : I_TcSourceInfo := 0;
    fbAlarm : REFERENCE TO FB_TcAlarm;
END_VAR
IF ipSourceInfo <> 0 THEN _src := ipSourceInfo.sName; ELSE _src := ''; END_IF
IF __FS_EV('alarmGet', eventClass, nEventId, _src, 5) = 0 THEN GetAlarm := ${E_FAIL}; RETURN; END_IF
fbAlarm.__Attach(eventClass, nEventId, TcEventSeverity.Info, _src);
END_METHOD
METHOD GetAlarmEx : HRESULT
VAR_INPUT
    stEventEntry : TcEventEntry;
    ipSourceInfo : I_TcSourceInfo := 0;
    fbAlarm : REFERENCE TO FB_TcAlarm;
END_VAR
IF ipSourceInfo <> 0 THEN _src := ipSourceInfo.sName; ELSE _src := ''; END_IF
IF __FS_EV('alarmGet', stEventEntry.uuidEventClass, stEventEntry.nEventId, _src, 5) = 0 THEN GetAlarmEx := ${E_FAIL}; RETURN; END_IF
fbAlarm.__Attach(stEventEntry.uuidEventClass, stEventEntry.nEventId, stEventEntry.eSeverity, _src);
END_METHOD
// what = 2: clear every raised alarm that passes the filter; 3: confirm every one that waits
{attribute 'hide'}
METHOD __Each : HRESULT
VAR_INPUT
    what : DINT;
    ipFilter : I_TcEventFilterBase;
    nTimeStamp : ULINT;
    bReset : BOOL;
END_VAR
_i := 0;
WHILE _i < 10000 AND_THEN __FS_EV('alarmPick', what, ipFilter, 0, ADR(_g), ADR(_id), ADR(_src), ADR(_sev)) <> 0 DO
    IF __FS_EV('alarmSet', _g, _id, _src, what, nTimeStamp, bReset) = 0 THEN EXIT; END_IF
    __FS_EV('send', what, _g, _id, _sev, _src, _noArgs, '', nTimeStamp);
    _i := _i + 1;
END_WHILE
END_METHOD
METHOD ClearAlarms : HRESULT
VAR_INPUT
    nTimeStamp : ULINT := 0;
    bResetConfirmation : BOOL := FALSE;
    ipFilter : I_TcEventFilterBase;
END_VAR
__Each(2, ipFilter, nTimeStamp, bResetConfirmation);
END_METHOD
METHOD ClearAllAlarms : HRESULT
VAR_INPUT
    nTimeStamp : ULINT := 0;
    bResetConfirmation : BOOL := FALSE;
END_VAR
__Each(2, 0, nTimeStamp, bResetConfirmation);
END_METHOD
METHOD ConfirmAlarms : HRESULT
VAR_INPUT
    nTimeStamp : ULINT := 0;
    ipFilter : I_TcEventFilterBase;
END_VAR
__Each(3, ipFilter, nTimeStamp, FALSE);
END_METHOD
METHOD ConfirmAllAlarms : HRESULT
VAR_INPUT
    nTimeStamp : ULINT := 0;
END_VAR
__Each(3, 0, nTimeStamp, FALSE);
END_METHOD
// TRUE when it is done, which here is at once.
METHOD ClearLoggedEvents : BOOL
VAR_INPUT
    ipClearSettings : I_TcClearLoggedEventsSettings;
END_VAR
VAR_OUTPUT
    bError : BOOL;
    hrErrorCode : HRESULT;
END_VAR
VAR
    fbSettings : POINTER TO FB_TcClearLoggedEventsSettings;
END_VAR
IF ipClearSettings <> 0 AND_THEN __QUERYPOINTER(ipClearSettings, fbSettings) THEN
    __FS_EV('clearLogged', fbSettings^.__Filter());
ELSE
    __FS_EV('clearLogged', 0);
END_IF
ClearLoggedEvents := TRUE;
END_METHOD
// There are no files here, so nothing is written: it is done at once, with an error.
METHOD ExportLoggedEvents : BOOL
VAR_IN_OUT CONSTANT
    sFileName : STRING;
END_VAR
VAR_INPUT
    ipExportSettings : I_TcEventExportSettings;
END_VAR
VAR_OUTPUT
    bError : BOOL;
    hrErrorCode : HRESULT;
END_VAR
bError := TRUE;
hrErrorCode := -2147467263;
ExportLoggedEvents := TRUE;
END_METHOD
END_FUNCTION_BLOCK
`
