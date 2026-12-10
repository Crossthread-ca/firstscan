// A compiled project plus its memory: the thing that scans.

import type { Diagnostic, VarSection } from './ast'
import { Compiler, PlcFault, type Gvl, type InlineProbe, type SourceFile } from './compiler'
import { brokerOf, moveBroker, useBroker, type Broker } from './libs/mqtt'
import { netOf, useNet, type Net } from './libs/tcpip'
import { busOf, moveBus, type EtherCatBus } from './libs/ethercat'
import { eventsOf, moveEvents, useEvents, type EventLog } from './libs/eventlogger'
import { filesOf, moveFiles, useFiles, type Files } from './libs/sysfile'
import { closeSessions, moveOpcUa, opcuaOf, useOpcUa, type OpcUa } from './libs/opcua'
import { Ref, wrapFor, type Callable, type Obj, type PouInfo, type StringType, type Type, type VarInfo } from './types'

export interface PlcError { msg: string; file: number; line: number; col: number; pos: number; end: number; pou: string }
export interface LogEntry { cycle: number; timeMs: number; level: 'hint' | 'warn' | 'error'; msg: string }

export interface Sym {
  name: string
  path: string
  type: Type
  get: () => any
  set?: (v: any) => void
  kind: 'gvl' | 'program' | 'var'
  section?: VarSection
  comment?: string
  at?: string
  constant?: boolean
  /** The attributes written above the variable's declaration. */
  attrs?: string[]
  /** Members, built on demand. Absent for plain values. */
  children?: () => Sym[]
}

export interface IoPoint { name: string; key: string; path: string; dir: 'in' | 'out'; type: Type; sym: Sym; at: string; comment?: string }

export interface PlcOptions {
  cycleMs?: number
  /** What the PLC's calendar clock shows when it starts: milliseconds since 1970 (UTC). Default: now. */
  startTime?: number
  /** Local time minus UTC in minutes, for the blocks that give local time. Default: this computer's. */
  utcOffsetMinutes?: number
  /** The simulated network the socket blocks use. Give two PLCs the same one and they can reach each other. */
  net?: Net
  /** The simulated MQTT broker. Give two PLCs the same one (new Broker()) and they can publish to each other. */
  mqtt?: Broker
  /** The event log. Give two PLCs the same one (new EventLog()) and a listener in one hears what the other sends. */
  events?: EventLog
  /** The OPC UA servers the program can reach (new OpcUa()). Give two PLCs the same one and they reach the same servers. */
  opcua?: OpcUa
  /** The files the program reads and writes (new Files()). Give two PLCs the same one and they share them. */
  disk?: Files
  /** The project's name, as TwinCAT_SystemInfoVarList._AppInfo.ProjectName gives it. Default: FirstScan. */
  projectName?: string
  /** The project's own library name, for code that writes it before its own names (MyLib.FB_X). */
  namespace?: string
}

const MAX_ARRAY_CHILDREN = 2000
const BUDGET_PER_SCAN = 3_000_000

export class Plc {
  c: Compiler
  /** Errors and warnings in the user's files (file = index into the files given). */
  diags: Diagnostic[]
  ok: boolean
  files: SourceFile[]
  cycleMs: number
  cycle = 0
  timeMs = 0
  fault: PlcError | null = null
  log: LogEntry[] = []
  entry: PouInfo[] = []
  io: IoPoint[] = []
  probes: InlineProbe[] = []
  private taskInfo: Obj | null = null
  private projectName = ''
  private preScan: Callable[] = []
  /** During an online change: which old struct, array or instance became which new one. */
  private moved = new Map<any, any>()
  private repoint: (() => void)[] = []
  private roots: Sym[] | null = null

  /**
   * Problems in parts of a library project that this project does not use. They do not stop it:
   * TwinCAT does not build what nothing uses either.
   */
  unused: Diagnostic[] = []

  constructor(files: SourceFile[], opts: PlcOptions = {}) {
    this.files = files
    this.cycleMs = opts.cycleMs ?? 10
    const c = new Compiler()
    this.c = c
    c.R.epochMs = opts.startTime ?? Date.now()
    c.R.tzMin = opts.utcOffsetMinutes ?? -new Date(c.R.epochMs).getTimezoneOffset()
    if (opts.net) useNet(c, opts.net)
    if (opts.mqtt) useBroker(c, opts.mqtt)
    if (opts.events) useEvents(c, opts.events)
    if (opts.disk) useFiles(c, opts.disk)
    if (opts.opcua) useOpcUa(c, opts.opcua)
    this.projectName = opts.projectName ?? ''
    c.ownNs = (opts.namespace ?? '').toLowerCase()
    try {
      c.compile(files)
    } catch (e) {
      if (!(e instanceof PlcFault)) {
        c.diags.push({ severity: 'error', msg: `FirstScan could not compile this (internal error: ${(e as Error).message}). Please report the code that caused it`, file: c.systemFiles, pos: 0, end: 1, line: 1, col: 1 })
      }
    }
    const sys = c.systemFiles
    // the programs of a library the project refers to do not run by themselves
    const userProgs = [...c.pous.values()].filter(p => p.kind === 'program' && !p.system && !c.libraryOf(p.file))
    const main = userProgs.find(p => p.name === 'main')
    this.entry = main ? [main] : userProgs
    c.R.log = (level, msg) => {
      this.log.push({ cycle: this.cycle, timeMs: this.timeMs, level, msg })
      if (this.log.length > 500) this.log.splice(0, this.log.length - 500)
    }
    if (c.ok) {
      try { c.initStorage() } catch (e) {
        if (e instanceof PlcFault) {
          if (c.ok) c.diags.push({ severity: 'error', msg: e.message, file: e.loc?.file ?? sys, pos: e.loc?.pos ?? 0, end: e.loc?.end ?? 1, line: e.loc?.line ?? 1, col: e.loc?.col ?? 1 })
        } else {
          c.diags.push({ severity: 'error', msg: `FirstScan could not set up the variables (internal error: ${(e as Error).message})`, file: sys, pos: 0, end: 1, line: 1, col: 1 })
        }
      }
    }
    const lib = c.diags.find(d => d.file < sys && d.severity === 'error')
    if (lib) {
      // a project that has its own TIMESTRUCT, say, takes that name away from the library, which may then not fit
      const own = [...new Set(c.replaced)]
      const msg = own.length
        ? `This project declares ${own.slice(0, 4).map(n => `"${n}"`).join(', ')}${own.length > 4 ? ' and more' : ''}, which the built-in library ${c.files[lib.file].name} also declares, and the library does not work with the project's version (${lib.msg}). Give yours another name`
        : `The built-in library failed to compile (${c.files[lib.file].name}, line ${lib.line}: ${lib.msg}). This is a bug in FirstScan`
      c.diags.push({ severity: 'error', msg, file: sys, pos: 0, end: 1, line: 1, col: 1 })
    }
    this.diags = c.diags.filter(d => d.file >= sys).map(d => ({ ...d, file: d.file - sys }))
      .sort((a, b) => a.file - b.file || a.pos - b.pos)
    this.unused = c.unused.map(d => ({ ...d, file: d.file - sys })).sort((a, b) => a.file - b.file || a.pos - b.pos)
    this.ok = !c.diags.some(d => d.severity === 'error')
    if (this.ok) {
      this.afterInit()
      this.probes = c.probes.filter(p => p.file >= sys).map(p => ({ ...p, file: p.file - sys }))
      this.io = this.collectIo()
    }
  }

  private afterInit() {
    const sysGvl = this.c.gvls.find(g => g.system && g.byName.has('_taskinfo'))
    this.taskInfo = sysGvl ? sysGvl.store._taskinfo[0] : null
    // what the libraries want done at the start of every scan (the motion library moves its axes there)
    this.preScan = [...this.c.funcs.values()].filter(f => f.system && f.name.startsWith('__fs_prescan') && f.fn?.body).map(f => f.fn!)
    this.roots = null
    this.writeTaskInfo()
    const app = this.c.gvls.find(g => g.system && g.byName.has('_appinfo'))?.store._appinfo
    if (app && this.projectName) app.projectname = this.projectName.slice(0, 63)
    try { this.writeInstancePaths(app?.projectname ?? '') } catch (e) { this.setFault(e) }
  }

  /**
   * A STRING marked {attribute 'instance-path'} holds the path of the function block instance it
   * is in, with the project's name in front: 'Line1.MAIN.fbPump'. It is written once everything
   * is set up, so FB_init does not see it yet.
   */
  private writeInstancePaths(project: string) {
    const marked = (v: VarInfo) => v.type.k === 'string' && !v.byRef && v.decl.attrs.some(a => /'instance-path'/i.test(a))
    if (![...this.c.pous.values()].some(p => p.allVars.some(marked))) return
    const memo = new Map<Type, boolean>()
    // can a value of this type have such a variable somewhere inside it?
    const holds = (t: Type): boolean => {
      const known = memo.get(t)
      if (known !== undefined) return known
      memo.set(t, false)
      const yes = t.k === 'fb' ? t.pou.allVars.some(v => marked(v) || (!v.byRef && holds(v.type)))
        : t.k === 'struct' ? t.fields.some(f => holds(f.type))
        : t.k === 'array' ? holds(t.elem) : false
      memo.set(t, yes)
      return yes
    }
    const walk = (value: any, t: Type, path: string, depth: number) => {
      if (value === null || typeof value !== 'object' || depth > 24 || !holds(t)) return
      if (t.k === 'array' && Array.isArray(value)) {
        const one = t.dims.length === 1
        for (let i = 0; i < value.length; i++) walk(value[i], t.elem, one ? `${path}[${t.dims[0].lo + i}]` : `${path}[${i}]`, depth + 1)
      } else if (t.k === 'struct') {
        for (const f of t.fields) walk(value[f.name], f.type, `${path}.${f.raw}`, depth + 1)
      } else if (t.k === 'fb') {
        // the instance's own type decides: it may be a block that extends the declared one
        const pou: PouInfo = value.$t ?? t.pou
        for (const v of pou.allVars) {
          if (marked(v)) value[v.key] = path.slice(0, (v.type as StringType).len)
          else if (!v.byRef) walk(value[v.key], v.type, `${path}.${v.raw}`, depth + 1)
        }
      }
    }
    const front = project ? `${project}.` : ''
    for (const p of this.c.pous.values()) {
      if (p.kind !== 'program' || !p.inst) continue
      for (const v of p.allVars) if (!v.byRef) walk(p.inst[v.key], v.type, `${front}${p.raw}.${v.raw}`, 0)
    }
    for (const g of this.c.gvls) for (const v of g.vars) walk(g.store?.[v.key], v.type, `${front}${g.raw ? g.raw + '.' : ''}${v.raw}`, 0)
  }

  private writeTaskInfo() {
    const t = this.taskInfo
    if (!t) return
    t.cycletime = Math.round(this.cycleMs * 10000)
    t.cyclecount = this.cycle >>> 0
    t.firstcycle = this.cycle === 0
    t.taskname = 'PlcTask'
    t.adsport = 350
    t.priority = 20
    t.dctasktime = Math.round(this.timeMs * 1e6)
  }

  /** The MQTT broker inside this PLC: listen to what the program publishes, or publish to it. */
  get mqtt(): Broker { return brokerOf(this.c) }

  /** The simulated network: connect to what the program listens on, or listen for it to connect. */
  get net(): Net { return netOf(this.c) }

  /** The simulated EtherCAT bus: describe its slaves, change their state, give them parameters to read. */
  get ethercat(): EtherCatBus { return busOf(this.c) }

  /** The event log: the messages the program sent, the alarms it raised, and a way to be told as it happens. */
  get events(): EventLog { return eventsOf(this.c) }
  /** The files the program reads and writes. They are kept in memory, not on this computer's disk. */
  get disk(): Files { return filesOf(this.c) }
  /** The OPC UA servers the program's client blocks can reach. They exist inside the simulation only. */
  get opcua(): OpcUa { return opcuaOf(this.c) }

  /** Cold start: every variable back to its start value, clock at zero. */
  reset() {
    if (!this.ok) return
    this.cycle = 0
    this.timeMs = 0
    this.fault = null
    this.log = []
    brokerOf(this.c).clear()
    netOf(this.c).closeAll(this.c)
    busOf(this.c).restart()
    eventsOf(this.c).clear()
    filesOf(this.c).closeAll()
    closeSessions(this.c)
    try { this.c.initStorage() } catch (e) { this.setFault(e) }
    this.afterInit()
    // symbol accessors read through the instances, which were rebuilt
    this.io = this.collectIo()
  }

  private setFault(e: unknown) {
    const sys = this.c.systemFiles
    if (e instanceof PlcFault) {
      const l = e.loc
      this.fault = { msg: e.message, file: l ? l.file - sys : -1, line: l?.line ?? 0, col: l?.col ?? 0, pos: l?.pos ?? 0, end: l?.end ?? 0, pou: e.pou }
    } else if (e instanceof RangeError) {
      const l = this.c.R.at
      this.fault = { msg: 'The calls are nested too deeply. A function or method probably calls itself without an end', file: l ? l.file - sys : -1, line: l?.line ?? 0, col: l?.col ?? 0, pos: l?.pos ?? 0, end: l?.end ?? 0, pou: this.c.R.pou }
    } else {
      const l = this.c.R.at
      this.fault = { msg: `Internal error while running: ${(e as Error)?.message ?? e}`, file: l ? l.file - sys : -1, line: l?.line ?? 0, col: l?.col ?? 0, pos: l?.pos ?? 0, end: l?.end ?? 0, pou: this.c.R.pou }
    }
  }

  /** Run one PLC cycle. Returns false when the program stopped with a fault. */
  scan(): boolean {
    if (!this.ok || this.fault) return false
    const R = this.c.R
    R.timeMs = this.timeMs
    R.budget = BUDGET_PER_SCAN
    R.depth = 0
    this.writeTaskInfo()
    try {
      for (const f of this.preScan) this.c.invoke(f, {}, {})
      for (const p of this.entry) {
        R.pou = p.raw
        p.body!({ self: p.inst!, loc: {} })
      }
    } catch (e) {
      this.setFault(e)
      return false
    }
    this.cycle++
    this.timeMs = Math.round((this.timeMs + this.cycleMs) * 1000) / 1000
    return true
  }

  // ───────── symbols ─────────
  symbols(): Sym[] {
    if (this.roots) return this.roots
    const out: Sym[] = []
    for (const p of this.c.pous.values()) {
      if (p.kind !== 'program' || p.system || this.c.libraryOf(p.file)) continue
      out.push({ name: p.raw, path: p.raw, type: p.type, kind: 'program', get: () => p.inst, children: () => this.varSyms(p.allVars, () => p.inst!, p.raw) })
    }
    for (const g of this.c.gvls) {
      if (g.system || this.c.isDead(g.file)) continue
      // the lists of a library carry its name: TcoCore.GVL
      const lib = this.c.libraryOf(g.file), name = lib ? `${lib}.${g.raw}` : g.raw
      out.push({ name, path: name, type: { k: 'void' }, kind: 'gvl', get: () => g.store, children: () => this.varSyms(g.vars, () => g.store, name) })
    }
    this.roots = out
    return out
  }

  private varSyms(vars: VarInfo[], obj: () => Obj, prefix: string): Sym[] {
    const out: Sym[] = []
    for (const v of vars) {
      if (v.hidden) continue
      const key = v.key
      const type: Type = v.byRef ? { k: 'ref', to: v.type } : v.type
      out.push(this.makeSym(v.raw, `${prefix}.${v.raw}`, type, () => obj()[key], x => { obj()[key] = x }, {
        section: v.section, comment: v.decl.comment, at: v.decl.at, constant: v.constant, attrs: v.decl.attrs,
      }))
    }
    return out
  }

  private makeSym(name: string, path: string, type: Type, get: () => any, rawSet: (v: any) => void, extra: Partial<Sym> = {}): Sym {
    const s: Sym = { name, path, type, get, kind: 'var', ...extra }
    switch (type.k) {
      case 'bool': s.set = v => rawSet(!!v); break
      case 'int': { const w = wrapFor(type); s.set = v => rawSet(w(Math.trunc(Number(v)))); break }
      case 'real': s.set = type.bits === 32 ? v => rawSet(Math.fround(Number(v))) : v => rawSet(Number(v)); break
      case 'time': { const w = wrapFor(type); s.set = v => rawSet(w(Math.trunc(Number(v)))); break }
      case 'enum': s.set = v => rawSet(Math.trunc(Number(v))); break
      case 'string': { const n = type.len; s.set = v => rawSet(String(v).slice(0, n)); break }
      case 'struct':
        s.children = () => type.fields.map(f => this.makeSym(f.raw, `${path}.${f.raw}`, f.type, () => get()?.[f.name], x => { const o = get(); if (o) o[f.name] = x }, { comment: f.decl.comment, attrs: f.decl.attrs }))
        break
      case 'fb':
        s.children = () => this.varSyms(type.pou.allVars, get, path)
        break
      case 'array': {
        s.children = () => {
          const out: Sym[] = []
          const n = Math.min(type.size, MAX_ARRAY_CHILDREN)
          for (let i = 0; i < n; i++) {
            // row-major index back to [a, b, …]
            const idx: number[] = []
            let rest = i
            for (let d = type.dims.length - 1; d >= 0; d--) {
              const len = type.dims[d].hi - type.dims[d].lo + 1
              idx.unshift(type.dims[d].lo + (rest % len))
              rest = Math.floor(rest / len)
            }
            const label = `[${idx.join(', ')}]`
            out.push(this.makeSym(label, `${path}${label.replace(/ /g, '')}`, type.elem, () => get()?.[i], x => { const a = get(); if (a) a[i] = x }))
          }
          return out
        }
        break
      }
      case 'pointer': case 'ref':
        s.children = () => {
          const r = get()
          if (!(r instanceof Ref)) return []
          const target = this.makeSym(type.k === 'pointer' ? '^' : name, type.k === 'pointer' ? `${path}^` : path, type.to, () => { const rr = get(); return rr instanceof Ref ? rr.v : undefined }, x => { const rr = get(); if (rr instanceof Ref) rr.v = x })
          return target.children ? target.children() : [target]
        }
        break
      case 'itf':
        s.children = () => {
          const o = get()
          if (!o || !o.$t) return []
          const pou: PouInfo = o.$t
          return this.varSyms(pou.allVars, get, path)
        }
        break
    }
    return s
  }

  /** Find a symbol by path: MAIN.fbTimer.Q, GVL_IO.bStart, aValues[3], or a bare global name. */
  lookup(path: string): Sym | null {
    const parts = path.replace(/\s+/g, '').match(/[^.\[\]]+|\[[^\]]*\]/g)
    if (!parts || !this.ok) return null
    const roots = this.symbols()
    let cur: Sym | undefined = roots.find(r => r.name.toLowerCase() === parts[0].toLowerCase())
    let i = 1
    if (!cur && parts.length > 1) {
      // a list of a library: TcoCore.GVL.x
      cur = roots.find(r => r.name.toLowerCase() === `${parts[0]}.${parts[1]}`.toLowerCase())
      if (cur) i = 2
    }
    if (!cur) {
      // bare global variable name
      for (const g of roots) {
        if (g.kind !== 'gvl') continue
        cur = g.children!().find(c => c.name.toLowerCase() === parts[0].toLowerCase())
        if (cur) break
      }
      if (!cur) {
        // or a variable of the entry program
        const m = roots.find(r => r.kind === 'program' && r.name.toLowerCase() === (this.entry[0]?.name ?? ''))
        cur = m?.children!().find(c => c.name.toLowerCase() === parts[0].toLowerCase())
      }
    }
    for (; cur && i < parts.length; i++) {
      const p = parts[i]
      const kids: Sym[] = cur.children ? cur.children() : []
      const want = p.startsWith('[') ? p.replace(/\s/g, '').replace(/,/g, ', ') : p
      cur = kids.find(c => c.name.toLowerCase() === want.toLowerCase())
    }
    return cur ?? null
  }

  private collectIo(): IoPoint[] {
    const out: IoPoint[] = []
    const visit = (syms: Sym[], depth: number) => {
      for (const s of syms) {
        if (s.at && (s.at.startsWith('%i') || s.at.startsWith('%q'))) {
          out.push({ name: s.name, key: s.name.toLowerCase(), path: s.path, dir: s.at.startsWith('%i') ? 'in' : 'out', type: s.type, sym: s, at: s.at, comment: s.comment })
        } else if (depth < 1 && (s.kind === 'gvl' || s.kind === 'program') && s.children) visit(s.children(), depth + 1)
      }
    }
    visit(this.symbols(), 0)
    return out
  }

  // ───────── online change ─────────
  /**
   * Take over the values of a running PLC after its code was edited, the way a
   * TwinCAT online change keeps the machine running. Returns how many variables
   * could not be carried over and start from their initial value.
   *
   * One deliberate difference from TwinCAT: a variable whose start value was
   * edited takes the new start value. In a playground, changing ":= T#500MS"
   * to ":= T#100MS" and seeing nothing happen would only confuse.
   */
  adopt(old: Plc): { kept: number; reinit: string[] } {
    const stats = { kept: 0, reinit: [] as string[] }
    if (!this.ok || !old.ok) return stats
    this.cycle = old.cycle
    this.timeMs = old.timeMs
    this.log = old.log
    this.c.R.epochMs = old.c.R.epochMs
    this.c.R.tzMin = old.c.R.tzMin
    moveBroker(old.c, this.c)
    moveBus(old.c, this.c)
    moveEvents(old.c, this.c)
    moveFiles(old.c, this.c)
    moveOpcUa(old.c, this.c)
    useNet(this.c, netOf(old.c))
    netOf(this.c).reown(old.c, this.c)
    this.moved = new Map()
    this.repoint = []
    const oldGvls = new Map<string, Gvl>(old.c.gvls.map(g => [g.name, g]))
    for (const g of this.c.gvls) {
      const og = oldGvls.get(g.name)
      if (!og) continue
      // a library's own bookkeeping (which axes exist, which test suites) is rebuilt, not carried over
      const vars = g.system ? g.vars.filter(v => !v.name.startsWith('__')) : g.vars
      this.adoptVars(vars, g.store, og.vars, og.store, g.raw, stats, old)
    }
    for (const p of this.c.pous.values()) {
      if (p.kind !== 'program') continue
      const op = old.c.pous.get(p.name)
      if (!op || op.kind !== 'program' || !op.inst || !p.inst) continue
      this.adoptVars(p.allVars, p.inst, op.allVars, op.inst, p.raw, stats, old)
    }
    for (const fix of this.repoint) fix()
    this.moved = new Map()
    this.repoint = []
    this.writeTaskInfo()
    return stats
  }

  /** The start value of a variable as it is written in the source. */
  private initText(v: VarInfo): string {
    const i = v.decl.init, a = v.decl.ctorArgs
    const text = this.c.files[v.file]?.text ?? ''
    return (i ? text.slice(i.loc.pos, i.loc.end) : '') + (a ? '|' + a.map(x => (x.value ? text.slice(x.value.loc.pos, x.value.loc.end) : '')).join(',') : '')
  }

  private adoptVars(vars: VarInfo[], obj: Obj, oldVars: VarInfo[], oldObj: Obj, path: string, stats: { kept: number; reinit: string[] }, old: Plc) {
    const oldByKey = new Map(oldVars.map(v => [v.key, v]))
    this.moved.set(oldObj, obj)
    for (const v of vars) {
      const ov = oldByKey.get(v.key)
      if (!ov) continue // a new variable keeps its start value
      if (v.constant) continue
      if (v.byRef || ov.byRef) {
        // a REFERENCE TO keeps what it refers to; a VAR_IN_OUT is bound again on the next call anyway
        if (v.byRef && ov.byRef) this.adoptValue({ k: 'ref', to: v.type }, obj, v.key, { k: 'ref', to: ov.type }, oldObj[ov.key], `${path}.${v.raw}`, { kept: 0, reinit: [] }, old)
        continue
      }
      if (this.initText(v).replace(/\s+/g, '') !== old.initText(ov).replace(/\s+/g, '')) {
        // its start value was edited: use the new one
        if (stats.reinit.length < 50) stats.reinit.push(`${path}.${v.raw}`)
        continue
      }
      this.adoptValue(v.type, obj, v.key, ov.type, oldObj[ov.key], `${path}.${v.raw}`, stats, old)
    }
  }

  private adoptValue(t: Type, obj: any, key: string | number, ot: Type, ov: any, path: string, stats: { kept: number; reinit: string[] }, old: Plc) {
    if (ov === undefined) return
    const drop = () => { if (stats.reinit.length < 50) stats.reinit.push(path) }
    switch (t.k) {
      case 'bool': if (ot.k === 'bool') { obj[key] = ov; stats.kept++ } else drop(); return
      case 'int': if (ot.k === 'int' && ot.name === t.name) { obj[key] = ov; stats.kept++ } else drop(); return
      case 'real': if (ot.k === 'real' && ot.bits === t.bits) { obj[key] = ov; stats.kept++ } else drop(); return
      case 'time': if (ot.k === 'time' && ot.name === t.name) { obj[key] = ov; stats.kept++ } else drop(); return
      case 'string': if (ot.k === 'string' && ot.wide === t.wide) { obj[key] = String(ov).slice(0, t.len); stats.kept++ } else drop(); return
      case 'enum':
        if (ot.k === 'enum' && ot.name === t.name) {
          // follow the member by name, so reordering an enum keeps the state
          const member = ot.byValue.get(ov)
          const nv = member !== undefined ? t.members.get(member)?.value : undefined
          if (nv !== undefined) { obj[key] = nv; stats.kept++ } else if (t.byValue.has(ov)) { obj[key] = ov; stats.kept++ } else drop()
        } else drop()
        return
      case 'struct':
        if (ot.k === 'struct' && ot.name === t.name && obj[key] && ov) {
          this.moved.set(ov, obj[key])
          for (const f of t.fields) { const of = ot.byName.get(f.name); if (of) this.adoptValue(f.type, obj[key], f.name, of.type, ov[of.name], `${path}.${f.raw}`, stats, old) }
        } else drop()
        return
      case 'fb':
        if (ot.k === 'fb' && ot.name === t.name && obj[key] && ov) {
          this.adoptVars(t.pou.allVars, obj[key], ot.pou.allVars, ov, path, stats, old)
          // what a library keeps for the instance outside its variables (a queue, a connection) comes along
          if (ov.__native !== undefined) obj[key].__native = ov.__native
        } else drop()
        return
      case 'array':
        if (ot.k === 'array' && ot.dims.length === t.dims.length && obj[key] && ov) {
          this.moved.set(ov, obj[key])
          if (t.dims.length === 1) {
            const lo = Math.max(t.dims[0].lo, ot.dims[0].lo), hi = Math.min(t.dims[0].hi, ot.dims[0].hi)
            for (let i = lo; i <= hi; i++) this.adoptValue(t.elem, obj[key], i - t.dims[0].lo, ot.elem, ov[i - ot.dims[0].lo], `${path}[${i}]`, stats, old)
          } else if (t.size === ot.size && t.dims.every((d, i) => d.lo === ot.dims[i].lo && d.hi === ot.dims[i].hi)) {
            for (let i = 0; i < t.size; i++) this.adoptValue(t.elem, obj[key], i, ot.elem, ov[i], `${path}[#${i}]`, stats, old)
          } else drop()
        } else drop()
        return
      default:
        // A pointer or an interface variable pointed into the old program. Once everything has been
        // matched up, it is pointed at the same thing in the new one.
        if (ov === null || ov === undefined) return
        if (t.k !== 'itf' && t.k !== 'pointer' && t.k !== 'ref') { drop(); return }
        this.repoint.push(() => {
          if (ov instanceof Ref) {
            const o = this.moved.get(ov.o)
            if (o && ov.k in o) { obj[key] = new Ref(o, ov.k, ov.t); stats.kept++ } else drop()
          } else {
            const o = typeof ov === 'object' ? this.moved.get(ov) : undefined
            if (o) { obj[key] = o; stats.kept++ } else drop()
          }
        })
    }
  }
}

export { PlcFault }
