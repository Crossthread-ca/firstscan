// Turns a SysML v2 model into Structured Text: a function block for every part, an enum and a CASE for
// every state machine, a timer for every "accept after", and a program that checks the requirements in
// every scan. The names and the comments of the model come along.

import { KEYWORDS } from '../engine/lexer'
import type { ProjectFile } from '../engine/loader'
import { parseSysml, type El, type Expr, type Loc, type Problem, type Ref, type Stmt, type Transition } from './parser'

type Ty = { k: 'bool' } | { k: 'int'; min?: number } | { k: 'real'; unit: string } | { k: 'time' } | { k: 'str' } | { k: 'enum'; el: El; st: string }
type Const = number | boolean | string

/** A value in Structured Text: how it is written, its type, and what it is when that is known beforehand. */
interface Val { st: string; ty: Ty; cv?: Const; atom: boolean; op?: string; attr?: Attr }

/** An attribute of a part, or an attribute in one of its ports. */
interface Attr {
  name: string; st: string; ty: Ty; dir: 'in' | 'out' | null; doc: string; at: Loc
  value?: { op: '=' | ':='; e: Expr }; scope: El
  mode: 'open' | 'busy' | 'const' | 'derived' | 'var' | 'in'
  start?: Const
  signalOf?: El
  port?: string
  /** The constants it is compared with, what it is copied to, and whether it is used in any other way. */
  cuts: Set<number>; flows: Attr[]; free: boolean
  /** Read by another block before its own block has run in a scan: then the value of the last scan matters. */
  early?: boolean
}
interface Child { name: string; st: string; part: Part; doc: string }
interface Link { child: Child | null; attr: Attr; from: { child: Child | null; attr: Attr }; at: Loc }
interface State { name: string; label: string; member: string; up: State | null; kids: State[]; first: State | null; s: StateParts }
interface Move { t: Transition; from: State; to: State; timer?: string; signal?: Attr }
interface Machine { name: string; st: string; type: string; root: State; leaves: State[]; moves: Move[]; doc: string }
interface Part {
  name: string; st: string; el: El; bases: Set<El>; members: El[]; doc: string
  attrs: Attr[]; ports: Map<string, { conj: boolean; def: El }>; children: Child[]; links: Link[]; machines: Machine[]
  signals: Map<Attr, string>; used: Set<string>; timers: string[]; text?: string
}
interface StateParts { entry: Stmt[]; do: Stmt[]; exit: Stmt[]; initial?: Ref; moves: Transition[]; kids: El[]; scope: El }
interface Instance { part: Part; st: string; names: string[] }
interface Cx {
  scope: El
  part?: Part
  /** How the part is reached from where the text goes: '' inside its own function block. */
  prefix: string
  /** Write calculated attributes out in full, because their variable may be a moment old. */
  inline?: boolean
  subject?: { name: string; inst: Instance }
  locals?: Map<string, { e: Expr; scope: El }>
}

export interface SysmlInput {
  /** The variable, the name in the model, and the values that are tried when every combination is checked. */
  path: string; label: string; values: { v: number | boolean; text: string }[]
  /** Do these values stand for every value the input can have? If not, why not. */
  complete: boolean; why?: string
  /** The values lie at, between and beyond the limits it is compared with. */
  limits?: boolean
}
export interface SysmlRequirement { name: string; doc: string; path: string; line: number }
export interface SysmlMachine { label: string; path: string; states: string[] }
export interface SysmlResult {
  /** No errors: the files hold a complete translation. */
  ok: boolean
  problems: Problem[]
  files: ProjectFile[]
  inputs: SysmlInput[]
  outputs: { path: string; label: string }[]
  requirements: SysmlRequirement[]
  machines: SysmlMachine[]
  /** Every duration in the model, in milliseconds. */
  times: number[]
  /** Variables that are written afresh in every scan, by function block: no part of the memory of the machine. */
  transient: Record<string, string[]>
}

const SCALAR: Record<string, Ty> = {
  Boolean: { k: 'bool' }, Integer: { k: 'int' }, Natural: { k: 'int', min: 0 }, Positive: { k: 'int', min: 1 },
  Real: { k: 'real', unit: '' }, Rational: { k: 'real', unit: '' }, String: { k: 'str' },
}
const QUANTITY: Record<string, string> = {
  LengthValue: 'm', MassValue: 'kg', SpeedValue: 'm/s', VolumeValue: 'm³', PressureValue: 'Pa', TemperatureValue: 'K', ThermodynamicTemperatureValue: 'K',
  PowerValue: 'W', ForceValue: 'N', FrequencyValue: 'Hz', ElectricCurrentValue: 'A', ElectricPotentialValue: 'V',
}
/** Units of the SI package: the unit they are kept in, and the factor to it. Time is kept in milliseconds. */
const UNITS: Record<string, [string, number]> = {
  s: ['time', 1000], second: ['time', 1000], min: ['time', 60000], minute: ['time', 60000], h: ['time', 3600000], hour: ['time', 3600000],
  m: ['m', 1], metre: ['m', 1], mm: ['m', 0.001], millimetre: ['m', 0.001], cm: ['m', 0.01], centimetre: ['m', 0.01], km: ['m', 1000], kilometre: ['m', 1000],
  kg: ['kg', 1], kilogram: ['kg', 1], g: ['kg', 0.001], gram: ['kg', 0.001], K: ['K', 1], kelvin: ['K', 1], Pa: ['Pa', 1], pascal: ['Pa', 1], N: ['N', 1], newton: ['N', 1],
  W: ['W', 1], watt: ['W', 1], kW: ['W', 1000], kilowatt: ['W', 1000], A: ['A', 1], ampere: ['A', 1], V: ['V', 1], volt: ['V', 1], Hz: ['Hz', 1], hertz: ['Hz', 1],
  'm³': ['m³', 1], L: ['m³', 0.001], litre: ['m³', 0.001], 'm/s': ['m/s', 1],
}
const LIBS: Record<string, (n: string) => boolean> = {
  ScalarValues: n => n in SCALAR,
  ISQ: n => n in QUANTITY || n === 'DurationValue' || n === 'TimeValue',
  SI: n => n in UNITS,
}
/** Library packages whose names a model may import; only what is in LIBS can be used from them. */
const KNOWN_LIBS = new Set([...Object.keys(LIBS), 'Time', 'Quantities', 'MeasurementReferences', 'ISQBase', 'ISQSpaceTime', 'NumericalFunctions', 'RealFunctions', 'SequenceFunctions', 'BaseFunctions', 'ControlFunctions', 'USCustomaryUnits'])

type Found = { el: El } | { lib: string; name: string } | { pkg: string }

class Bad extends Error { constructor(public at: Loc, msg: string) { super(msg) } }

const cap = (name: string) => {
  const words = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/æ/gi, 'ae').replace(/ø/gi, 'oe').split(/[^A-Za-z0-9]+/).filter(Boolean)
  return words.map(w => w[0].toUpperCase() + w.slice(1)).join('') || 'X'
}
const PREFIX: Record<Ty['k'], string> = { bool: 'b', int: 'n', real: 'f', time: 't', str: 's', enum: 'e' }
const stType = (t: Ty) => (t.k === 'bool' ? 'BOOL' : t.k === 'int' ? 'DINT' : t.k === 'real' ? 'LREAL' : t.k === 'time' ? 'TIME' : t.k === 'str' ? 'STRING' : t.st)
const tyName = (t: Ty) => (t.k === 'bool' ? 'Boolean' : t.k === 'int' ? 'a whole number' : t.k === 'real' ? (t.unit ? `a number in ${t.unit}` : 'a number') : t.k === 'time' ? 'a duration' : t.k === 'str' ? 'a String' : t.el.name)
const isNum = (t: Ty) => t.k === 'int' || t.k === 'real' || t.k === 'time'
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const comment = (s: string, pad = '') => s.split('\n').map(l => `${pad}// ${l.trimEnd()}`.trimEnd()).join('\n')
const tail = (s: string) => (s ? `    // ${oneLine(s)}` : '')

function timeText(ms: number): string { return ms % 1000 === 0 ? `T#${ms / 1000}S` : `T#${ms}MS` }
function realText(v: number): string { const s = String(v); return /e/i.test(s) ? s.replace(/^(-?\d+)e/i, '$1.0e').toUpperCase() : s.includes('.') ? s : s + '.0' }
/** A constant as Structured Text. */
function literal(v: Const, ty: Ty): string {
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'string') return ty.k === 'enum' ? `${ty.st}.${v}` : `'${v.replace(/\$/g, '$$$$').replace(/'/g, "$'").replace(/\n/g, '$N')}'`
  return ty.k === 'time' ? timeText(v) : ty.k === 'real' ? realText(v) : String(v)
}

class Translator {
  problems: Problem[] = []
  root!: El
  parts = new Map<El, Part>()
  building = new Set<El>()
  units: ProjectFile[] = []
  unitNames = new Set<string>(['main', 'gvl_io', 'prg_requirements'])
  enums = new Map<El, string>()
  times = new Set<number>()
  requirements: SysmlRequirement[] = []
  usedInline: El[] = []
  /** States and actions that ended up in the code. */
  reached = new Set<El>()

  // ───────── problems ─────────
  error(at: Loc, msg: string) { this.problems.push({ severity: 'error', line: at.line, col: at.col, msg }) }
  note(at: Loc, msg: string) { this.problems.push({ severity: 'note', line: at.line, col: at.col, msg }) }
  /** Do one step; a problem in it is noted, and the rest goes on, so that all problems show at once. */
  step(f: () => void) { try { f() } catch (e) { if (!(e instanceof Bad)) throw e; this.error(e.at, e.message) } }

  unique(want: string, used: Set<string>): string {
    let name = KEYWORDS.has(want.toLowerCase()) ? want + '_' : want
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${want}_${n}`
    used.add(name.toLowerCase())
    return name
  }

  // ───────── names ─────────
  inBody(el: El, name: string): El | undefined { return el.body.find(m => m.kind !== 'import' && (m.name === name || (m.short !== '' && m.short === name))) }

  lookup(name: string, scope: El | null, seen = new Set<El>()): Found | null {
    for (let s = scope; s; s = s.parent) {
      const own = this.inBody(s, name)
      if (own) return { el: own }
      for (const i of s.body) {
        if (i.kind !== 'import' || seen.has(i)) continue
        const path = i.ref!.path, last = path[path.length - 1]
        if (!i.all) { if (last === name) return this.find(i.ref!, s.parent ?? s, new Set([...seen, i])); continue }
        const target = this.find(i.ref!, s, new Set([...seen, i]))
        if (!target) continue
        if ('pkg' in target) { if (LIBS[target.pkg]?.(name)) return { lib: target.pkg, name } }
        else if ('el' in target) { const m = this.inBody(target.el, name); if (m) return { el: m } }
      }
    }
    if (KNOWN_LIBS.has(name)) return { pkg: name }
    return null
  }
  /** What a name in the model stands for, or null. */
  find(r: Ref, scope: El, seen?: Set<El>): Found | null {
    let cur = this.lookup(r.path[0], scope, seen)
    for (let i = 1; cur && i < r.path.length; i++) {
      if ('pkg' in cur) cur = LIBS[cur.pkg]?.(r.path[i]) ? { lib: cur.pkg, name: r.path[i] } : null
      else if ('el' in cur) { const m: El | undefined = this.inBody(cur.el, r.path[i]); cur = m ? { el: m } : null } else cur = null
    }
    return cur
  }
  /** Say why a name was not found: it may be in a package that is not imported. */
  missing(r: Ref, what: string): Bad {
    const name = r.path.join('::'), last = r.path[r.path.length - 1]
    if (r.path.length === 1) {
      const lib = Object.keys(LIBS).find(l => LIBS[l](last))
      if (lib) return new Bad(r, `"${last}" is in the library package ${lib}. Add: private import ${lib}::*;`)
      let where: El | null = null
      const visit = (e: El) => { for (const m of e.body) { if (m.name === last && e.kind === 'package' && !where) where = e; if (m.kind === 'package') visit(m) } }
      visit(this.root)
      if (where) return new Bad(r, `"${last}" is in the package ${(where as El).name}, which is not imported here. Add: private import ${(where as El).name}::*;`)
    } else if (KNOWN_LIBS.has(r.path[0])) return new Bad(r, `"${name}" is not one of the library names FirstScan knows${r.path[0] === 'SI' ? '. For half a second, write 0.5 [s]' : ''}`)
    return new Bad(r, `There is no ${what} called "${name}" here`)
  }
  need(r: Ref, scope: El, what: string): El {
    const f = this.find(r, scope)
    if (!f) throw this.missing(r, what)
    if (!('el' in f)) throw new Bad(r, `"${r.path.join('::')}" is not ${what}`)
    return f.el
  }

  typeOf(e: El, scope: El): Ty | null {
    if (!e.types.length) return null
    if (e.types.length > 1) throw new Bad(e.types[1], `"${e.name}" has more than one type`)
    const r = e.types[0], f = this.find(r, scope)
    if (!f) throw this.missing(r, 'type')
    if ('pkg' in f) throw new Bad(r, `"${f.pkg}" is a package, not a type`)
    if ('lib' in f) {
      if (f.lib === 'ScalarValues') return SCALAR[f.name]
      if (f.lib === 'ISQ') return f.name in QUANTITY ? { k: 'real', unit: QUANTITY[f.name] } : { k: 'time' }
      throw new Bad(r, `"${f.name}" is a unit, not a type`)
    }
    if (f.el.kind === 'enum' && f.el.def) return { k: 'enum', el: f.el, st: this.enumOf(f.el) }
    if (f.el.kind === 'attribute' && f.el.def) {
      // attribute def Percent :> Real;
      if (f.el.supers.length === 1 && !f.el.body.length) return this.typeOf({ ...f.el, types: f.el.supers }, f.el.parent!)
      throw new Bad(r, `"${f.el.name}" is an attribute def with parts of its own. Only one that specializes a plain type (attribute def Percent :> Real;) can be the type of an attribute`)
    }
    throw new Bad(r, `"${r.path.join('::')}" cannot be the type of an attribute: it is a ${f.el.kind}${f.el.def ? ' def' : ''}`)
  }

  enumOf(el: El): string {
    let st = this.enums.get(el)
    if (st) return st
    st = this.unique('E_' + cap(el.name), this.unitNames)
    this.enums.set(el, st)
    const used = new Set<string>()
    const names = el.body.map(m => ({ st: this.unique(cap(m.name), used), doc: m.doc }))
    el.body.forEach((m, i) => this.members.set(m, names[i].st))
    if (!names.length) this.error(el, `The enum ${el.name} has no values`)
    this.units.push({ name: st, text: this.enumText(st, names, el.doc) })
    return st
  }
  members = new Map<El, string>()
  enumText(st: string, names: { st: string; doc: string }[], doc: string) {
    return `${doc ? comment(doc) + '\n' : ''}{attribute 'qualified_only'}\n{attribute 'strict'}\nTYPE ${st} :\n(\n${names.map((n, i) => `    ${n.st}${i < names.length - 1 ? ',' : ''}${tail(n.doc)}`).join('\n')}\n);\nEND_TYPE\n`
  }

  // ───────── parts ─────────
  /** What a definition holds, with what it inherits. A redefinition (:>> x = 5) changes the inherited one. */
  membersOf(el: El, bases: Set<El>): El[] {
    if (bases.has(el)) return []
    bases.add(el)
    const out: El[] = []
    for (const r of [...el.types, ...el.supers]) {
      const base = this.need(r, el.parent!, el.kind === 'part' ? 'a part def' : `a ${el.kind} def`)
      if (base.kind !== el.kind) throw new Bad(r, `"${base.name}" is a ${base.kind}${base.def ? ' def' : ''}, not a ${el.kind} def`)
      out.push(...this.membersOf(base, bases))
    }
    for (const m of el.body) {
      if (m.redefines.length) {
        const name = m.redefines[0].path[m.redefines[0].path.length - 1]
        const i = out.findIndex(x => x.name === name)
        if (i < 0) { this.error(m, `"${m.name}" redefines "${name}", but nothing with that name is inherited here`); continue }
        const old = out[i]
        out[i] = { ...old, value: m.value ?? old.value, types: m.types.length ? m.types : old.types, doc: m.doc || old.doc, parent: m.parent, line: m.line, col: m.col }
        continue
      }
      if (m.name && m.kind !== 'import' && out.some(x => x.name === m.name)) { this.error(m, `There are two things called "${m.name}" in ${el.name || 'this part'}. To change what is inherited, write :>> ${m.name}`); continue }
      out.push(m)
    }
    return out
  }

  /** The function block of a part usage: that of its type, or one of its own when it has a body. */
  partOf(usage: El): Part {
    if (usage.types.length > 1) throw new Bad(usage.types[1], `"${usage.name}" has more than one type`)
    if (usage.types.length === 1 && !usage.body.length && !usage.supers.length) {
      const def = this.need(usage.types[0], usage.parent!, 'part def')
      if (def.kind !== 'part') throw new Bad(usage.types[0], `"${def.name}" is a ${def.kind}${def.def ? ' def' : ''}, not a part def`)
      return this.build(def)
    }
    return this.build(usage)
  }

  attr(p: Part, m: El, scope: El, port?: { name: string; conj: boolean }): void {
    const at = m
    let dir = m.dir ?? null, ty: Ty | null, signalOf: El | undefined
    if (port) {
      if (!dir) throw new Bad(at, `"${m.name}" in a port needs a direction: in attribute ${m.name}, or out attribute ${m.name}`)
      if (port.conj) dir = dir === 'in' ? 'out' : 'in'
    }
    if (m.kind === 'item') {
      if (!dir) throw new Bad(at, `"item" without a direction is not supported. Declare what the PLC sees of it: an in attribute or an out attribute`)
      if (dir === 'out') throw new Bad(at, `"out item" is not supported: a program puts out signals, not things. Use an out attribute`)
      signalOf = m.types.length ? this.need(m.types[0], scope, 'item def') : undefined
      if (signalOf && signalOf.kind !== 'item' && signalOf.kind !== 'attribute') throw new Bad(m.types[0], `"in item ${m.name} : ${signalOf.name}" is a thing that comes in, and a program sees only signals. Use an in attribute for the sensor, or an item def without attributes for a signal`)
      if (signalOf) this.signal(m.types[0], scope)
      if (!signalOf) throw new Bad(at, `"${m.name}" needs a type: in item ${m.name} : SomeItemDef;`)
      ty = { k: 'bool' }
    } else {
      ty = this.typeOf(m, scope)
      if (!ty) {
        // attribute x = 5;  has the type of its value
        const v = m.value && this.tr(m.value.e, { scope, part: p, prefix: '' })
        if (!v) throw new Bad(at, `"${m.name}" has no type. Write one: ${m.name} : Boolean`)
        ty = v.ty
      }
      if (m.body.some(b => b.kind !== 'constraint')) throw new Bad(m.body[0], `Attributes inside an attribute are not supported`)
    }
    const base = PREFIX[ty.k] + (port ? cap(port.name) : '') + cap(m.name)
    p.attrs.push({
      name: port ? `${port.name}.${m.name}` : m.name, st: this.unique(base, p.used), ty, dir, doc: m.doc, at, value: m.value, scope: m.parent ?? scope,
      mode: 'open', signalOf, port: port?.name, cuts: new Set(), flows: [], free: false,
    })
  }

  /** The item def or attribute def that is awaited as a signal. */
  signal(r: Ref, scope: El): El {
    const el = this.need(r, scope, 'item def or attribute def')
    if (!el.def || (el.kind !== 'item' && el.kind !== 'attribute')) throw new Bad(r, `"${r.path.join('::')}" is a ${el.kind}${el.def ? ' def' : ''}. What is accepted has to be an item def or an attribute def`)
    if (el.body.length || el.supers.length) throw new Bad(r, `The signal "${el.name}" carries data, which is not supported. Use an in attribute for the data`)
    return el
  }

  build(el: El): Part {
    const known = this.parts.get(el)
    if (known) return known
    if (this.building.has(el)) throw new Bad(el, `The part ${el.name} contains itself`)
    this.building.add(el)
    const isRoot = el.kind === 'root'
    const bases = new Set<El>()
    const p: Part = {
      name: el.name, st: isRoot ? 'MAIN' : this.unique('FB_' + (el.def ? '' : el.types.map(t => cap(t.path[t.path.length - 1])).join('')) + cap(el.name), this.unitNames), el, bases, members: [], doc: el.doc,
      attrs: [], ports: new Map(), children: [], links: [], machines: [], signals: new Map(), used: new Set(['bstarted', 'calculate']), timers: [],
    }
    if (isRoot) {
      // the parts of all packages together are the machine
      const visit = (e: El) => { for (const m of e.body) { if (m.kind === 'package') visit(m); else if ((m.kind === 'part' && !m.def) || m.kind === 'connect' || m.kind === 'bind' || m.kind === 'satisfy' || m.kind === 'assert') p.members.push(m) } }
      visit(el)
    } else p.members = this.membersOf(el, bases)
    if (!isRoot && !p.doc) for (const b of bases) if (b.doc) { p.doc = b.doc; break }

    // attributes and ports
    for (const m of p.members) this.step(() => {
      if ((m.kind === 'attribute' || m.kind === 'item') && !m.def) this.attr(p, m, m.parent!)
      else if (m.kind === 'port' && !m.def) {
        let def = m, conj = false
        if (m.types.length) {
          def = this.need(m.types[0], m.parent!, 'port def')
          if (def.kind !== 'port' || !def.def) throw new Bad(m.types[0], `"${def.name}" is not a port def`)
          conj = !!m.conjugated
          if (m.body.length) throw new Bad(m, 'A port with a type and a body of its own is not supported. Put everything in the port def')
        }
        p.ports.set(m.name, { conj, def })
        for (const x of this.membersOf(def, new Set())) this.step(() => {
          if (x.kind === 'attribute' || x.kind === 'item') this.attr(p, x, x.parent!, { name: m.name, conj })
          else throw new Bad(x, `A ${x.kind} inside a port is not supported`)
        })
      } else if (m.kind === 'enum' && !m.def) throw new Bad(m, `Write: attribute ${m.name} : ${m.types[0]?.path.join('::') ?? 'SomeEnum'};`)
    })
    // parts inside it
    for (const m of p.members) this.step(() => {
      if (m.kind !== 'part' || m.def) return
      if (!m.name) throw new Bad(m, 'This part has no name')
      const part = this.partOf(m)
      p.children.push({ name: m.name, st: this.unique('fb' + cap(m.name), p.used), part, doc: m.doc })
    })
    // state machines: they may add inputs, for the signals they wait for
    for (const m of p.members) this.step(() => { if (m.kind === 'state' && !m.def) this.machine(p, m) })
    // what is connected to what
    for (const m of p.members) this.step(() => { if (m.kind === 'bind') this.bind(p, m); else if (m.kind === 'connect') this.connect(p, m) })
    // an input nobody feeds becomes an input of the part around it, up to the inputs of the PLC
    for (const c of p.children) for (const a of c.part.attrs) {
      if (a.dir !== 'in' || this.modeOf(c.part, a) !== 'in' || p.links.some(l => l.child === c && l.attr === a)) continue
      const alone = isRoot && p.children.length === 1
      const up: Attr = {
        name: alone ? a.name : `${c.name}.${a.name}`, st: this.unique(alone ? a.st : a.st[0] + cap(c.name) + a.st.slice(1), p.used), ty: a.ty, dir: 'in', doc: a.doc, at: a.at,
        scope: a.scope, mode: 'in', start: a.start, signalOf: a.signalOf, cuts: new Set(), flows: [a], free: false,
      }
      p.attrs.push(up)
      p.links.push({ child: c, attr: a, from: { child: null, attr: up }, at: a.at })
    }
    this.building.delete(el)
    this.parts.set(el, p)
    if (!isRoot) this.step(() => { p.text = this.blockText(p) })
    return p
  }

  /** Is an attribute fixed, calculated from others, an input, or a variable? */
  modeOf(p: Part, a: Attr): Attr['mode'] {
    if (a.mode === 'busy') throw new Bad(a.at, `"${a.name}" is calculated from itself`)
    if (a.mode !== 'open') return a.mode
    if (!a.value) return (a.mode = a.dir === 'in' ? 'in' : 'var')
    a.mode = 'busy'
    try {
      const v = this.fit(this.tr(a.value.e, { scope: a.scope, part: p, prefix: '' }), a.ty, a.value.e, `"${a.name}"`)
      if (v.cv !== undefined) a.start = v.cv
      if (a.value.op === ':=') {
        if (v.cv === undefined) throw new Bad(a.value.e, `The start value of "${a.name}" has to be a fixed value`)
        return (a.mode = a.dir === 'in' ? 'in' : 'var')
      }
      if (v.cv !== undefined) return (a.mode = 'const')
      if (a.dir === 'in') throw new Bad(a.value.e, `"${a.name}" is an input, so its value comes from outside. Connect it with bind`)
      return (a.mode = 'derived')
    } catch (e) { if (a.mode === 'busy') a.mode = 'var'; throw e }
  }

  // ───────── connections ─────────
  end(p: Part, r: Ref): { child: Child | null; attrs: Attr[]; port?: string; one: boolean } {
    const c = p.children.find(x => x.name === r.path[0]) ?? null
    const rest = c ? r.path.slice(1) : r.path, part = c ? c.part : p
    if (c && !rest.length) throw new Bad(r, `"${r.path[0]}" is a whole part. Name the port or the attribute: ${r.path[0]}.something`)
    const name = rest.join('.')
    const a = part.attrs.find(x => x.name === name)
    if (a) return { child: c, attrs: [a], one: true }
    if (rest.length === 1 && part.ports.has(name)) return { child: c, attrs: part.attrs.filter(x => x.port === name), port: name, one: false }
    if (c && c.part.children.some(x => x.name === rest[0])) throw new Bad(r, `"${r.path.join('.')}" reaches into the part ${r.path[0]}. Give ${r.path[0]} an attribute or a port for it, and connect that`)
    throw new Bad(r, `There is no attribute or port called "${r.path.join('.')}" here`)
  }
  link(p: Part, x: { child: Child | null; attr: Attr }, y: { child: Child | null; attr: Attr }, at: Loc) {
    const label = (e: { child: Child | null; attr: Attr }) => `${e.child ? e.child.name + '.' : ''}${e.attr.name}`
    // from inside, an input of the part itself gives a value and an output takes one; for a part in it, it is the other way round
    const takes = (e: { child: Child | null; attr: Attr }) => (e.child ? e.attr.dir === 'in' : e.attr.dir === 'out')
    let sink = x, source = y
    if (takes(x) === takes(y)) throw new Bad(at, takes(x) ? `"${label(x)}" and "${label(y)}" both wait for a value: neither gives one` : `"${label(x)}" and "${label(y)}" both give a value: neither takes one`)
    if (!takes(x)) { sink = y; source = x }
    if (p.links.some(l => l.child === sink.child && l.attr === sink.attr)) throw new Bad(at, `"${label(sink)}" is connected twice`)
    if (sink.attr.value) throw new Bad(at, `"${label(sink)}" already gets its value somewhere else`)
    const s = sink.attr.ty, t = source.attr.ty
    if (s.k !== t.k || (s.k === 'enum' && t.k === 'enum' && s.el !== t.el) || (s.k === 'real' && t.k === 'real' && s.unit !== t.unit)) throw new Bad(at, `"${label(sink)}" is ${tyName(s)} and "${label(source)}" is ${tyName(t)}`)
    if (!sink.child && !source.child) {
      // both in this part: the same as writing "=" in the declaration
      sink.attr.value = { op: '=', e: { k: 'ref', path: source.attr.name.split('.'), line: at.line, col: at.col } }
      sink.attr.mode = 'open'
      return
    }
    if (!sink.child) sink.attr.mode = 'derived'
    source.attr.flows.push(sink.attr)
    if (source.child) source.attr.early = true
    p.links.push({ ...sink, from: source, at })
  }
  bind(p: Part, m: El) {
    const x = this.end(p, m.a!), y = this.end(p, m.b!)
    if (!x.one || !y.one) throw new Bad(m, 'Ports are joined with connect: connect a.port to b.port;')
    this.link(p, { child: x.child, attr: x.attrs[0] }, { child: y.child, attr: y.attrs[0] }, m)
  }
  connect(p: Part, m: El) {
    const x = this.end(p, m.a!), y = this.end(p, m.b!)
    if (x.one !== y.one) throw new Bad(m, 'One end is a port and the other an attribute')
    if (x.one) { this.link(p, { child: x.child, attr: x.attrs[0] }, { child: y.child, attr: y.attrs[0] }, m); return }
    const short = (a: Attr) => a.name.slice(a.port!.length + 1)
    let n = 0
    for (const a of x.attrs) {
      const b = y.attrs.find(q => short(q) === short(a))
      if (!b) { this.note(m, `"${m.a!.path.join('.')}.${short(a)}" has no counterpart in ${m.b!.path.join('.')}, so this connection leaves it open`); continue }
      this.link(p, { child: x.child, attr: a }, { child: y.child, attr: b }, m)
      n++
    }
    for (const b of y.attrs) if (!x.attrs.some(q => short(q) === short(b))) this.note(m, `"${m.b!.path.join('.')}.${short(b)}" has no counterpart in ${m.a!.path.join('.')}, so this connection leaves it open`)
    if (!n) throw new Bad(m, 'These two ports have nothing in common to connect')
  }

  // ───────── expressions ─────────
  /** The attribute a path leads to, and how it is written. */
  feature(part: Part, path: string[], prefix: string, r: Loc): { attr: Attr; st: string; part: Part; own: boolean } | null {
    let p = part, st = prefix, i = 0
    for (; i < path.length; i++) {
      const c = p.children.find(x => x.name === path[i])
      if (!c) break
      p = c.part; st += c.st + '.'
    }
    const name = path.slice(i).join('.')
    const attr = p.attrs.find(a => a.name === name)
    if (attr) {
      if (prefix === '' && st !== '') attr.early = true
      return { attr, st: st + attr.st, part: p, own: st === '' }
    }
    if (i === path.length && i > 0) throw new Bad(r, `"${path.join('.')}" is a whole part, not a value`)
    if (i === 0 && !p.ports.has(path[0]) && !p.members.some(m => m.kind === 'state' && m.name === path[0])) return null
    if (p.members.some(m => m.kind === 'state' && m.name === path[i])) throw new Bad(r, `A state cannot be used in an expression. Let the state set an attribute when it is entered, and use that`)
    throw new Bad(r, `There is no attribute called "${path.join('.')}" here`)
  }

  /** A value that is used for more than comparing it with constants. */
  value(e: Expr, cx: Cx): Val {
    const v = this.tr(e, cx)
    if (v.attr && v.cv === undefined && isNum(v.ty)) v.attr.free = true
    return v
  }
  not(v: Val): Val {
    if (typeof v.cv === 'boolean') return this.constant(!v.cv, v.ty)
    if (v.op === 'NOT') return { st: v.st.slice(4), ty: v.ty, atom: true }
    return { st: `NOT ${v.atom ? v.st : `(${v.st})`}`, ty: v.ty, atom: true, op: 'NOT' }
  }
  constant(v: Const, ty: Ty): Val { return { st: literal(v, ty), ty, cv: v, atom: !(typeof v === 'number' && v < 0) } }

  /** Make a value fit a type, or say why it does not. */
  fit(v: Val, ty: Ty, at: Loc, what: string): Val {
    if (v.ty.k === ty.k) {
      if (ty.k === 'enum' && v.ty.k === 'enum' && ty.el !== v.ty.el) throw new Bad(at, `${what} is ${tyName(ty)}, and this is ${tyName(v.ty)}`)
      if (ty.k === 'real' && v.ty.k === 'real' && ty.unit !== v.ty.unit) throw new Bad(at, `${what} is ${tyName(ty)}, and this is ${tyName(v.ty)}${ty.unit && !v.ty.unit ? `. Write the unit, for example 2 [${ty.unit}]` : ''}`)
      if (ty.k === 'int' && ty.min !== undefined && typeof v.cv === 'number' && v.cv < ty.min) throw new Bad(at, `${what} cannot be less than ${ty.min}`)
      return v
    }
    if (ty.k === 'real' && v.ty.k === 'int') {
      if (ty.unit) throw new Bad(at, `${what} is ${tyName(ty)}. Write the unit, for example 2 [${ty.unit}]`)
      return v.cv !== undefined ? this.constant(v.cv, ty) : { ...v, ty }
    }
    throw new Bad(at, `${what} is ${tyName(ty)}, and this is ${tyName(v.ty)}${ty.k === 'time' ? '. Write the unit, for example 5 [s]' : ''}`)
  }

  tr(e: Expr, cx: Cx): Val {
    const wrap = (v: Val, op?: string) => (v.atom || (op !== undefined && v.op === op) ? v.st : `(${v.st})`)
    switch (e.k) {
      case 'bool': return this.constant(e.v, { k: 'bool' })
      case 'int': return this.constant(e.v, { k: 'int' })
      case 'real': return this.constant(e.v, { k: 'real', unit: '' })
      case 'str': return this.constant(e.v, { k: 'str' })
      case 'unit': {
        const f = this.find(e.unit, cx.scope)
        if (!f || !('lib' in f) || f.lib !== 'SI') {
          if (f) throw new Bad(e.unit, `"${e.unit.path.join('::')}" is not a unit FirstScan knows`)
          const last = e.unit.path[e.unit.path.length - 1]
          throw LIBS.SI(last) ? this.missing(e.unit, 'unit') : new Bad(e.unit, `"${last}" is not a unit FirstScan knows${last === 'ms' ? '. The SI package has no ms: write 0.5 [s]' : ''}`)
        }
        const v = this.tr(e.e, cx)
        if (typeof v.cv !== 'number' || (v.ty.k === 'real' && v.ty.unit)) throw new Bad(e, 'A unit has to follow a plain fixed number')
        const [base, factor] = UNITS[f.name], n = +(v.cv * factor).toPrecision(12)
        if (base !== 'time') return this.constant(n, { k: 'real', unit: base })
        if (!Number.isInteger(n) || n < 0) throw new Bad(e, 'A PLC counts time in whole milliseconds')
        if (n > 4294967295) throw new Bad(e, 'A TIME in a PLC holds at most 49 days')
        return this.constant(n, { k: 'time' })
      }
      case 'ref': return this.trRef(e, cx)
      case 'un': {
        const v = this.value(e.e, cx)
        if (e.op === 'not') {
          if (v.ty.k !== 'bool') throw new Bad(e, `"not" needs something Boolean, and this is ${tyName(v.ty)}`)
          return this.not(v)
        }
        if (v.ty.k !== 'int' && v.ty.k !== 'real') throw new Bad(e, `"${e.op}" needs a number, and this is ${tyName(v.ty)}`)
        if (e.op === '+') return v
        return typeof v.cv === 'number' ? this.constant(-v.cv, v.ty) : { st: `-${wrap(v)}`, ty: v.ty, atom: false }
      }
      case 'if': {
        const c = this.fit(this.value(e.c, cx), { k: 'bool' }, e.c, 'The condition')
        let a = this.value(e.a, cx), b = this.value(e.b, cx)
        if (a.ty.k === 'int' && b.ty.k === 'real') a = this.fit(a, b.ty, e.a, 'The other value')
        else b = this.fit(b, a.ty, e.b, 'The other value')
        if (typeof c.cv === 'boolean') return c.cv ? a : b
        if (/[/]| MOD /.test(a.st + b.st)) throw new Bad(e, 'This divides inside "if ... ? ... else ...", and a PLC would calculate both sides, also when it divides by zero. Use an if in an action')
        return { st: `SEL(${c.st}, ${b.st}, ${a.st})`, ty: a.ty, atom: true }
      }
      case 'bin': return this.trBin(e, cx, wrap)
    }
  }

  trRef(e: Expr & { k: 'ref' }, cx: Cx): Val {
    const [first, ...rest] = e.path
    const local = cx.locals?.get(first)
    if (local) {
      if (rest.length) throw new Bad(e, `"${first}" is a value, so there is nothing in it called "${rest.join('.')}"`)
      const locals = new Map(cx.locals); locals.delete(first)
      const v = this.tr(local.e, { ...cx, locals, scope: local.scope })
      return { ...v, attr: v.attr }
    }
    let part = cx.part, path = e.path, prefix = cx.prefix
    if (cx.subject && first === cx.subject.name) { part = cx.subject.inst.part; prefix = cx.subject.inst.st + '.'; path = rest; if (!rest.length) throw new Bad(e, `"${first}" is a whole part, not a value`) }
    if (part) {
      const f = this.feature(part, path, prefix, e)
      if (f) {
        const mode = this.modeOf(f.part, f.attr)
        if (mode === 'const') { const c = this.constant(f.attr.start!, f.attr.ty); return f.own ? { ...c, st: f.st, atom: true } : c }
        if (mode === 'derived' && f.own && cx.inline && f.attr.value) return this.tr(f.attr.value.e, { ...cx, scope: f.attr.scope })
        return { st: f.st, ty: f.attr.ty, atom: true, attr: f.attr }
      }
      if (path !== e.path) throw new Bad(e, `There is no attribute called "${path.join('.')}" in ${part.name}`)
    }
    const found = this.find(e, cx.scope)
    if (!found) throw this.missing(e, 'attribute or value')
    if ('el' in found) {
      const el = found.el
      if (el.parent?.kind === 'enum' && el.parent.def) {
        const st = this.enumOf(el.parent)
        return this.constant(this.members.get(el)!, { k: 'enum', el: el.parent, st })
      }
      if (el.kind === 'attribute' && !el.def && (el.parent?.kind === 'package' || el.parent?.kind === 'root')) {
        if (!el.value || el.value.op !== '=') throw new Bad(e, `"${el.name}" is declared outside any part, so it has to have a fixed value: attribute ${el.name} = ...;`)
        if (this.usedInline.includes(el)) throw new Bad(el, `"${el.name}" is calculated from itself`)
        this.usedInline.push(el)
        try {
          let v = this.tr(el.value.e, { scope: el.parent!, prefix: '' })
          const ty = this.typeOf(el, el.parent!)
          if (ty) v = this.fit(v, ty, el.value.e, `"${el.name}"`)
          if (v.cv === undefined) throw new Bad(e, `"${el.name}" is declared outside any part, so it has to have a fixed value`)
          return v
        } finally { this.usedInline.pop() }
      }
      throw new Bad(e, `"${e.path.join('.')}" is a ${el.kind}${el.def ? ' def' : ''}, not a value that can be used here`)
    }
    throw new Bad(e, `"${e.path.join('::')}" is not a value`)
  }

  trBin(e: Expr & { k: 'bin' }, cx: Cx, wrap: (v: Val, op?: string) => string): Val {
    const op = e.op, bool: Ty = { k: 'bool' }
    if (['and', '&', 'or', '|', 'xor', 'implies'].includes(op)) {
      const l = this.fit(this.value(e.l, cx), bool, e.l, `What stands before "${op}"`), r = this.fit(this.value(e.r, cx), bool, e.r, `What stands after "${op}"`)
      const a = l.cv as boolean | undefined, b = r.cv as boolean | undefined
      const isAnd = op === 'and' || op === '&', isOr = op === 'or' || op === '|'
      if (a !== undefined && b !== undefined) return this.constant(isAnd ? a && b : isOr ? a || b : op === 'xor' ? a !== b : !a || b, bool)
      // "and" and "or" look at the right side only when it matters: that counts when it divides
      const lazy = (op === 'and' || op === 'or' || op === 'implies') && /[/]| MOD /.test(r.st)
      if (isAnd) { const w = lazy ? 'AND_THEN' : 'AND'; return { st: `${wrap(l, w)} ${w} ${wrap(r, w)}`, ty: bool, atom: false, op: w } }
      if (op === 'xor') return { st: `${wrap(l, 'XOR')} XOR ${wrap(r, 'XOR')}`, ty: bool, atom: false, op: 'XOR' }
      const w = lazy ? 'OR_ELSE' : 'OR'
      return { st: `${wrap(op === 'implies' ? this.not(l) : l, w)} ${w} ${wrap(r, w)}`, ty: bool, atom: false, op: w }
    }
    const l = this.tr(e.l, cx), r = this.tr(e.r, cx)
    const use = (v: Val) => { if (v.attr && v.cv === undefined && isNum(v.ty)) v.attr.free = true }
    if (['==', '!=', '===', '!==', '<', '>', '<=', '>='].includes(op)) {
      const eq = op.startsWith('=') || op.startsWith('!')
      if (!eq && (!isNum(l.ty) || !isNum(r.ty))) throw new Bad(e, `"${op}" compares numbers, and this is ${tyName(isNum(l.ty) ? r.ty : l.ty)}`)
      const [x, y] = l.ty.k === 'int' && r.ty.k === 'real' ? [this.fit(l, r.ty, e.l, 'The other side'), r] : [l, this.fit(r, l.ty.k === 'int' ? { k: 'int' } : l.ty, e.r, 'The other side')]
      if (x.cv !== undefined && y.cv !== undefined) {
        const a = x.cv, b = y.cv
        return this.constant(op.startsWith('=') ? a === b : op.startsWith('!') ? a !== b : op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b, bool)
      }
      if (x.attr && typeof y.cv === 'number') x.attr.cuts.add(y.cv)
      else if (y.attr && typeof x.cv === 'number') y.attr.cuts.add(x.cv)
      else { use(l); use(r) }
      const st = op.startsWith('!') ? '<>' : op.startsWith('=') ? '=' : op
      // comparing with TRUE or FALSE reads better without
      if (x.ty.k === 'bool' && typeof y.cv === 'boolean') return (st === '=') === y.cv ? x : this.not(x)
      return { st: `${wrap(x)} ${st} ${wrap(y)}`, ty: bool, atom: false }
    }
    use(l); use(r)
    for (const [v, at] of [[l, e.l], [r, e.r]] as const) if (!isNum(v.ty)) throw new Bad(at, `"${op}" needs numbers, and this is ${tyName(v.ty)}`)
    const a = l.cv as number | undefined, b = r.cv as number | undefined, both = a !== undefined && b !== undefined
    if (op === '+' || op === '-') {
      const [x, y] = l.ty.k === 'int' && r.ty.k === 'real' ? [this.fit(l, r.ty, e.l, 'The other side'), r] : [l, this.fit(r, l.ty.k === 'int' ? { k: 'int' } : l.ty, e.r, 'The other side')]
      if (both && !(x.ty.k === 'time' && op === '-' && a! < b!)) return this.constant(op === '+' ? a! + b! : a! - b!, x.ty)
      if (x.ty.k === 'time' && op === '-') throw new Bad(e, 'Subtracting durations is not supported: a TIME in a PLC cannot be negative')
      return { st: `${wrap(x, op === '+' ? '+' : undefined)} ${op} ${wrap(y, op === '+' ? '+' : undefined)}`, ty: x.ty.k === 'int' ? { k: 'int' } : x.ty, atom: false, op }
    }
    if (l.ty.k === 'time' || r.ty.k === 'time') {
      if (op === '*' && both) { const n = a! * b!; if (l.ty.k === r.ty.k || !Number.isInteger(n)) throw new Bad(e, 'This does not give a duration in whole milliseconds'); return this.constant(n, { k: 'time' }) }
      throw new Bad(e, `"${op}" with a duration is not supported`)
    }
    if (op === '%') {
      if (l.ty.k !== 'int' || r.ty.k !== 'int') throw new Bad(e, '"%" needs whole numbers')
      if (both && b !== 0) return this.constant(a! % b!, l.ty)
      return { st: `${wrap(l)} MOD ${wrap(r)}`, ty: { k: 'int' }, atom: false }
    }
    const lu = l.ty.k === 'real' ? l.ty.unit : '', ru = r.ty.k === 'real' ? r.ty.unit : ''
    if (op === '*') {
      if (lu && ru) throw new Bad(e, `Multiplying ${lu} by ${ru} is not supported: FirstScan does not work out new units`)
      const ty: Ty = l.ty.k === 'int' && r.ty.k === 'int' ? { k: 'int' } : { k: 'real', unit: lu || ru }
      if (both) return this.constant(a! * b!, ty)
      return { st: `${wrap(l, '*')} * ${wrap(r, '*')}`, ty, atom: false, op }
    }
    const real: Ty = { k: 'real', unit: '' }, lreal = (v: Val) => (v.cv !== undefined ? literal(v.cv, real) : v.ty.k === 'int' ? `DINT_TO_LREAL(${v.st})` : wrap(v))
    if (op === '/') {
      if (ru && lu !== ru) throw new Bad(e, `Dividing ${lu || 'a number'} by ${ru} is not supported: FirstScan does not work out new units`)
      if (b === 0) throw new Bad(e, 'This divides by zero')
      const ty: Ty = { k: 'real', unit: ru ? '' : lu }
      if (both) return this.constant(a! / b!, ty)
      return { st: `${lreal(l)} / ${lreal(r)}`, ty, atom: false }
    }
    if (lu || ru) throw new Bad(e, 'Powers of values with a unit are not supported')
    if (both) return this.constant(a! ** b!, real)
    return { st: `EXPT(${lreal(l)}, ${lreal(r)})`, ty: real, atom: true }
  }

  // ───────── state machines ─────────
  stateParts(el: El, seen = new Set<El>()): StateParts {
    if (seen.has(el)) throw new Bad(el, `The state ${el.name} is defined by itself`)
    seen.add(el)
    this.reached.add(el)
    const out: StateParts = { entry: el.entry ?? [], do: el.do ?? [], exit: el.exit ?? [], initial: el.initial, moves: [...(el.transitions ?? [])], kids: el.body.filter(m => m.kind === 'state' && !m.def), scope: el }
    for (const m of el.body) if (m.kind !== 'state' && m.kind !== 'action') this.error(m, `A ${m.kind}${m.def ? ' def' : ''} inside a state is not supported. Put it in the part`)
    for (const r of [...el.types, ...el.supers]) {
      const base = this.need(r, el.parent!, 'state')
      if (base.kind !== 'state') throw new Bad(r, `"${r.path.join('::')}" is a ${base.kind}, not a state`)
      const b = this.stateParts(base, seen)
      if (!el.entry) out.entry = b.entry
      if (!el.do) out.do = b.do
      if (!el.exit) out.exit = b.exit
      out.initial ??= b.initial
      out.moves.unshift(...b.moves)
      out.kids.unshift(...b.kids)
      // names inside a state def are looked up where it is written
      if (!el.body.length && !el.entry && !el.do && !el.exit) out.scope = b.scope
    }
    return out
  }

  machine(p: Part, el: El) {
    const root: State = { name: el.name, label: '', member: '', up: null, kids: [], first: null, s: this.stateParts(el) }
    const used = new Set<string>(), leaves: State[] = []
    const grow = (n: State) => {
      for (const k of n.s.kids) {
        if (n.kids.some(x => x.name === k.name)) { this.error(k, `There are two states called "${k.name}"`); continue }
        const kid: State = { name: k.name, label: n.label ? `${n.label}.${k.name}` : k.name, member: '', up: n, kids: [], first: null, s: this.stateParts(k) }
        if (!k.name) { this.error(k, 'This state has no name'); continue }
        n.kids.push(kid)
        grow(kid)
        if (!kid.kids.length) { kid.member = this.unique(kid.label.split('.').map(cap).join('_'), used); leaves.push(kid) }
      }
      if (n.kids.length) this.step(() => {
        if (!n.s.initial) throw new Bad(n === root ? el : n.s.scope, `Which state of "${n.name}" comes first? Add: entry; then ${n.kids[0].name};`)
        n.first = n.kids.find(k => k.name === n.s.initial!.path[0] && n.s.initial!.path.length === 1) ?? null
        if (!n.first) throw new Bad(n.s.initial, `"${n.name}" has no state called "${n.s.initial.path.join('.')}"`)
      }); else if (n.s.initial) this.error(n.s.initial, `"${n.name}" has no state called "${n.s.initial.path.join('.')}"`)
    }
    grow(root)
    if (!root.kids.length) throw new Bad(el, `The state machine "${el.name}" has no states`)
    const type = this.unique(`E_${p.st.replace(/^FB_/, '')}_${cap(el.name)}`, this.unitNames)
    this.units.push({ name: type, text: this.enumText(type, leaves.map(l => ({ st: l.member, doc: l.s.scope.doc })), `The states of ${p.name}.${el.name}`) })
    const m: Machine = { name: el.name, st: this.unique('e' + cap(el.name), p.used), type, root, leaves, moves: [], doc: el.doc }
    const at = (from: State, r: Ref): State => {
      if (r.path[r.path.length - 1] === 'done') throw new Bad(r, '"then done" is not supported: a PLC program has no end. Make a state for it')
      for (let s: State | null = from; s; s = s.up) {
        let cur: State | undefined = s
        for (const seg of r.path) cur = cur?.kids.find(k => k.name === seg)
        if (cur) return cur
      }
      throw new Bad(r, `There is no state called "${r.path.join('.')}" here`)
    }
    const walk = (n: State) => {
      for (const t of n.s.moves) this.step(() => {
        const mv: Move = { t, from: at(n, t.from), to: at(n, t.to) }
        if (mv.from === root) throw new Bad(t.from, 'A transition cannot leave the whole state machine')
        const tr = t.trigger
        if (tr?.k === 'signal') mv.signal = this.awaited(p, tr.type, tr.via, n.s.scope)
        if (tr?.k === 'after') { mv.timer = this.unique(`fb${mv.from.label.split('.').map(cap).join('')}Time`, p.used); p.timers.push(mv.timer) }
        m.moves.push(mv)
      })
      for (const k of n.kids) walk(k)
    }
    walk(root)
    p.machines.push(m)
  }

  /** The input on which a signal comes in. */
  awaited(p: Part, type: Ref, via: Ref | undefined, scope: El): Attr {
    const el = this.signal(type, scope)
    const port = via?.path.join('.')
    if (port !== undefined && !p.ports.has(port)) throw new Bad(via!, `There is no port called "${port}" in ${p.name}`)
    let a = p.attrs.find(x => x.signalOf === el && (port === undefined ? !x.port : x.port === port))
    if (!a) {
      a = {
        name: port ? `${port}.${el.name}` : el.name, st: this.unique('b' + (port ? cap(port) : '') + cap(el.name), p.used), ty: { k: 'bool' }, dir: 'in', doc: el.doc || `the signal ${el.name}`, at: type,
        scope, mode: 'in', signalOf: el, port, cuts: new Set(), flows: [], free: false,
      }
      p.attrs.push(a)
    }
    if (a.dir !== 'in') throw new Bad(type, `"${a.name}" goes out of this part, so it cannot be accepted here`)
    if (!p.signals.has(a)) p.signals.set(a, this.unique('fb' + a.st.slice(1), p.used))
    return a
  }

  // ───────── code ─────────
  /** Statements of an action. `loops`: what to do with a loop { }: one pass of it, or only that, or it does not belong here. */
  code(stmts: Stmt[], p: Part, scope: El, pad: string, loops: 'pass' | 'only' | 'no', busy: El[] = []): string {
    let out = ''
    stmts.forEach((s, i) => {
      if (this.endless(s, p, scope, busy) && i < stmts.length - 1) throw new Bad(stmts[i + 1], 'This is never reached: the loop before it does not end')
      switch (s.k) {
        case 'loop':
          if (loops === 'no') throw new Bad(s, 'A loop belongs in the do action of a state')
          out += this.code(s.body, p, scope, pad, 'no', busy)
          return
        case 'block': {
          const text = this.code(s.body, p, scope, pad, loops, busy)
          out += (text || loops !== 'only') && (s.name || s.doc) ? `${comment([s.name, oneLine(s.doc)].filter(Boolean).join(': '), pad)}\n${text}` : text
          return
        }
        case 'use': {
          const f = this.action(s.ref, p, scope)
          if (busy.includes(f)) throw new Bad(s, `The action ${f.name} uses itself`)
          let body = f
          for (const seen = new Set<El>(); !body.stmts!.length && body.types.length && !seen.has(body);) { seen.add(body); body = this.action(body.types[0], p, body.parent!) }
          const text = this.code(body.stmts!, p, body.parent!, pad, loops, [...busy, f])
          out += text || loops !== 'only' ? `${comment([f.name, oneLine(f.doc)].filter(Boolean).join(': '), pad)}\n${text}` : ''
          return
        }
        case 'if': {
          if (loops === 'only') return
          const c = this.fit(this.value(s.c, { scope, part: p, prefix: '', inline: true }), { k: 'bool' }, s.c, 'The condition')
          out += `${pad}IF ${c.st} THEN\n${this.code(s.a, p, scope, pad + '    ', 'no', busy) || `${pad}    ;\n`}`
          if (s.b.length) out += `${pad}ELSE\n${this.code(s.b, p, scope, pad + '    ', 'no', busy)}`
          out += `${pad}END_IF\n`
          return
        }
        case 'assign': {
          if (loops === 'only') return
          const name = s.to.path.join('.')
          const f = this.feature(p, s.to.path, '', s.to)
          if (!f) throw new Bad(s.to, `There is no attribute called "${name}" in ${p.name}`)
          if (!f.own) throw new Bad(s.to, `"${name}" belongs to the part ${s.to.path[0]}. Give it an input there and connect it with bind`)
          const mode = this.modeOf(p, f.attr)
          if (mode === 'in') throw new Bad(s.to, `"${name}" is an input, so it cannot be assigned`)
          if (mode !== 'var') throw new Bad(s.to, f.attr.value ? `"${name}" always equals what its declaration says, because it is declared with "=". Use ":=" for a start value` : `"${name}" is connected to something else, so it cannot be assigned`)
          const raw = this.tr(s.e, { scope, part: p, prefix: '', inline: true })
          if (raw.attr && s.e.k === 'ref' && raw.ty.k === f.attr.ty.k) raw.attr.flows.push(f.attr)
          else if (raw.attr && raw.cv === undefined && isNum(raw.ty)) raw.attr.free = true
          out += `${pad}${f.st} := ${this.fit(raw, f.attr.ty, s.e, `"${name}"`).st};\n`
        }
      }
    })
    return out
  }
  action(r: Ref, p: Part, scope: El): El {
    const el = (r.path.length === 1 ? p.members.find(m => m.kind === 'action' && m.name === r.path[0]) : undefined) ?? this.need(r, scope, 'action')
    if (el.kind !== 'action') throw new Bad(r, `"${r.path.join('.')}" is a ${el.kind}, not an action`)
    this.reached.add(el)
    return el
  }
  endless(s: Stmt, p: Part, scope: El, busy: El[]): boolean {
    if (s.k === 'loop') return true
    if (s.k === 'block') return s.body.some(x => this.endless(x, p, scope, busy))
    if (s.k === 'use') { const a = this.action(s.ref, p, scope); return !busy.includes(a) && a.stmts!.some(x => this.endless(x, p, a.parent!, [...busy, a])) }
    return false
  }

  chain(s: State): State[] { const out: State[] = []; for (let x: State | null = s; x; x = x.up) out.unshift(x); return out }
  descend(s: State): State { while (s.first) s = s.first; return s }

  /** Going into a state: entry actions from the outside in, the first pass of the do action, and the timers that start. */
  enter(p: Part, m: Machine, states: State[], leaf: State, pad: string): string {
    let out = ''
    for (const s of states) {
      out += this.code(s.s.entry, p, s.s.scope, pad, 'no') + this.code(s.s.do, p, s.s.scope, pad, 'pass')
      for (const mv of m.moves) if (mv.timer && mv.from === s) out += `${pad}${mv.timer}(IN := TRUE, PT := ${this.delay(p, m, mv)});\n`
    }
    return out + `${pad}${m.st} := ${m.type}.${leaf.member};\n`
  }
  delay(p: Part, m: Machine, mv: Move): string {
    const e = (mv.t.trigger as { e: Expr }).e
    const v = this.fit(this.value(e, { scope: mv.from.up!.s.scope, part: p, prefix: '', inline: true }), { k: 'time' }, e, 'The time after "after"')
    if (typeof v.cv === 'number') this.times.add(v.cv)
    void m
    return v.st
  }

  machineCode(p: Part, m: Machine, pad: string): string {
    let out = `${pad}CASE ${m.st} OF\n`
    for (const leaf of m.leaves) {
      out += `${pad}    ${m.type}.${leaf.member}:\n`
      const up = this.chain(leaf), q = pad + '        '
      // the state itself before the ones around it, and each in the order of the model
      const moves = [...up].reverse().flatMap(s => m.moves.filter(mv => mv.from === s))
      for (const mv of moves) if (mv.timer) out += `${q}${mv.timer}(IN := TRUE, PT := ${this.delay(p, m, mv)});\n`
      const stay = up.map(s => this.code(s.s.do, p, s.s.scope, q + (moves.length ? '    ' : ''), 'only')).join('')
      let first = true
      for (const mv of moves) {
        const t = mv.t.trigger, scope = mv.from.up!.s.scope, cx: Cx = { scope, part: p, prefix: '' }
        const conds: Val[] = []
        if (mv.signal) conds.push({ st: `${p.signals.get(mv.signal)}.Q`, ty: { k: 'bool' }, atom: true })
        if (t?.k === 'when') conds.push(this.fit(this.value(t.e, cx), { k: 'bool' }, t.e, 'The condition after "when"'))
        if (mv.timer) conds.push({ st: `${mv.timer}.Q`, ty: { k: 'bool' }, atom: true })
        if (mv.t.guard) conds.push(this.fit(this.value(mv.t.guard, cx), { k: 'bool' }, mv.t.guard, 'The condition after "if"'))
        const cond = conds.length === 0 ? 'TRUE' : conds.length === 1 ? conds[0].st : conds.map(c => (c.atom || c.op === 'AND' ? c.st : `(${c.st})`)).join(' AND ')
        out += `${q}${first ? 'IF' : 'ELSIF'} ${cond} THEN${tail(mv.t.name && mv.t.doc ? `${mv.t.name}: ${mv.t.doc}` : mv.t.name || mv.t.doc)}\n`
        first = false
        // out of every state up to the one that holds both ends, then into the new one
        const target = this.chain(mv.to), holder = this.chain(mv.from).slice(0, -1).filter(s => target.slice(0, -1).includes(s)).length
        for (const s of up.slice(holder).reverse()) {
          for (const x of m.moves) if (x.timer && x.from === s) out += `${q}    ${x.timer}(IN := FALSE);\n`
          out += this.code(s.s.exit, p, s.s.scope, q + '    ', 'no')
        }
        out += this.code(mv.t.effect, p, scope, q + '    ', 'no')
        const last = this.descend(mv.to)
        out += this.enter(p, m, this.chain(last).slice(holder), last, q + '    ')
        for (const s of up.slice(0, holder)) out += this.code(s.s.do, p, s.s.scope, q + '    ', 'only')
      }
      if (moves.length) out += (stay ? `${q}ELSE\n${stay}` : '') + `${q}END_IF\n`
      else out += stay || `${q};\n`
    }
    return out + `${pad}END_CASE\n`
  }

  /** The calculated attributes of a part, each after those it needs. */
  derived(p: Part): Attr[] {
    const all = p.attrs.filter(a => this.modeOf(p, a) === 'derived' && a.value), out: Attr[] = []
    const refs = (e: Expr): string[] => (e.k === 'ref' ? [e.path.join('.')] : e.k === 'bin' ? [...refs(e.l), ...refs(e.r)] : e.k === 'un' || e.k === 'unit' ? refs(e.e) : e.k === 'if' ? [...refs(e.c), ...refs(e.a), ...refs(e.b)] : [])
    const visit = (a: Attr) => { if (out.includes(a)) return; for (const n of refs(a.value!.e)) { const b = all.find(x => x.name === n); if (b && b !== a) visit(b) } out.push(a) }
    all.forEach(visit)
    return out
  }

  varLine(a: Attr, at = ''): string {
    const start = a.start !== undefined ? ` := ${literal(a.start, a.ty)}` : ''
    const unit = a.ty.k === 'real' && a.ty.unit ? `in ${a.ty.unit}` : ''
    return `    ${a.st}${at} : ${stType(a.ty)}${start};${tail([oneLine(a.doc), unit].filter(Boolean).join(', '))}\n`
  }
  source(l: Link): string { return `${l.from.child ? l.from.child.st + '.' : ''}${l.from.attr.st}` }

  /** A calculated attribute that is only another one under a second name passes its values on. */
  derivedCode(p: Part, a: Attr): string {
    const e = a.value!.e, raw = this.tr(e, { scope: a.scope, part: p, prefix: '' })
    if (raw.attr && e.k === 'ref' && raw.ty.k === a.ty.k) raw.attr.flows.push(a)
    else if (raw.attr && raw.cv === undefined && isNum(raw.ty)) raw.attr.free = true
    return `${a.st} := ${this.fit(raw, a.ty, e, `"${a.name}"`).st};\n`
  }

  blockText(p: Part): string {
    for (const a of p.attrs) this.step(() => {
      if (this.modeOf(p, a) === 'var' && a.value === undefined && !p.links.some(l => !l.child && l.attr === a)) this.note(a.at, `"${a.name}" has no start value in the model. The PLC starts it at ${a.ty.k === 'enum' ? 'the first value' : a.ty.k === 'bool' ? 'FALSE' : a.ty.k === 'str' ? 'an empty text' : '0'}`)
    })
    const section = (head: string, body: string) => (body ? `${head}\n${body}END_VAR\n` : '')
    const derived = this.derived(p)
    const own = p.attrs.filter(a => a.mode === 'var' || a.mode === 'derived')
    // everything a part has can be looked at from outside, so it is an output, not a hidden variable
    let text = `${p.doc ? comment(p.doc) + '\n' : ''}FUNCTION_BLOCK ${p.st}\n`
    text += section('VAR_INPUT', p.attrs.filter(a => a.mode === 'in').map(a => this.varLine(a)).join(''))
    text += section('VAR_OUTPUT', own.map(a => this.varLine(a)).join('')
      + p.machines.map(m => `    ${m.st} : ${m.type};${tail([`the state of ${m.name}`, oneLine(m.doc)].filter(Boolean).join(': '))}\n`).join('')
      + p.children.map(c => `    ${c.st} : ${c.part.st};${tail(c.doc)}\n`).join(''))
    text += section('VAR CONSTANT', p.attrs.filter(a => a.mode === 'const').map(a => this.varLine(a)).join(''))
    text += section('VAR', (p.machines.length ? '    bStarted : BOOL;    // set once the first states have been entered\n' : '')
      + [...p.signals].map(([a, fb]) => `    ${fb} : R_TRIG;    // ${a.name} comes in\n`).join('') + p.timers.map(t => `    ${t} : TON;\n`).join(''))
    let body = ''
    const again = derived.length ? 'Calculate();\n' : ''
    if (again) body += again
    for (const [a, fb] of p.signals) body += `${fb}(CLK := ${a.st});\n`
    if (p.machines.length) {
      body += '\nIF NOT bStarted THEN\n    bStarted := TRUE;\n'
      for (const m of p.machines) { const leaf = this.descend(m.root); body += this.enter(p, m, this.chain(leaf), leaf, '    ') }
      body += 'ELSE\n' + p.machines.map(m => this.machineCode(p, m, '    ')).join(again ? `    ${again}` : '') + 'END_IF\n'
      if (again) body += '\n' + again
    }
    if (p.children.length) body += '\n' + this.calls(p) + again
    text += `\n${body.replace(/^\n+/, '')}`
    if (derived.length) text += `\n// What follows from other values\nMETHOD PRIVATE Calculate\n${derived.map(a => this.derivedCode(p, a)).join('')}END_METHOD\n`
    return text + 'END_FUNCTION_BLOCK\n'
  }
  calls(p: Part, input = ''): string {
    let out = ''
    for (const c of p.children) {
      const args = p.links.filter(l => l.child === c).map(l => `${l.attr.st} := ${l.from.child ? '' : input}${this.sourceConst(p, l) ?? this.source(l)}`)
      const line = `${c.st}(${args.join(', ')});`
      out += line.length <= 100 ? line + '\n' : `${c.st}(\n${args.map((a, i) => `    ${a}${i < args.length - 1 ? ',' : ''}`).join('\n')});\n`
    }
    for (const l of p.links) if (!l.child) out += `${l.attr.st} := ${this.sourceConst(p, l) ?? this.source(l)};\n`
    return out
  }
  /** A fixed value of another part is written out: a constant cannot be read from outside its block. */
  sourceConst(p: Part, l: Link): string | null {
    const a = l.from.attr
    return l.from.child && this.modeOf(l.from.child.part, a) === 'const' ? literal(a.start!, a.ty) : (void p, null)
  }

  // ───────── the whole ─────────
  instances(p: Part, st: string, names: string[], out: Instance[] = []): Instance[] {
    out.push({ part: p, st, names })
    for (const c of p.children) this.instances(c.part, `${st}.${c.st}`, [...names, c.name], out)
    return out
  }

  requirement(el: El, seen = new Set<El>()): { doc: string; subject?: El; constraints: NonNullable<El['constraints']>; scopes: Map<object, El>; locals: Map<string, { e: Expr; scope: El }>; } {
    if (seen.has(el)) throw new Bad(el, `The requirement ${el.name} is defined by itself`)
    seen.add(el)
    const out = { doc: el.doc, subject: el.body.find(m => m.kind === 'subject'), constraints: [...(el.constraints ?? [])], scopes: new Map<object, El>(), locals: new Map<string, { e: Expr; scope: El }>() }
    for (const c of out.constraints) out.scopes.set(c, el)
    for (const r of [...el.types, ...el.supers]) {
      const base = this.need(r, el.parent!, 'requirement def')
      if (base.kind !== 'requirement') throw new Bad(r, `"${r.path.join('::')}" is a ${base.kind}, not a requirement def`)
      const b = this.requirement(base, seen)
      out.doc ||= b.doc
      out.subject ??= b.subject
      if (out.subject && b.subject && out.subject.name !== b.subject.name && b.constraints.length) throw new Bad(out.subject, `The subject is called "${b.subject.name}" in ${base.name}. Use the same name here`)
      out.constraints.unshift(...b.constraints)
      for (const [k, v] of b.scopes) out.scopes.set(k, v)
      for (const [k, v] of b.locals) if (!out.locals.has(k)) out.locals.set(k, v)
    }
    for (const m of el.body) {
      if (m.kind === 'attribute' && !m.def) { if (m.value) out.locals.set(m.name, { e: m.value.e, scope: el }) } else if (m.kind !== 'subject' && m.kind !== 'import') this.error(m, `A ${m.kind} inside a requirement is not supported`)
    }
    return out
  }

  /** The program that checks the requirements in every scan. */
  monitor(root: Part, all: Instance[]): string {
    const used = new Set(['ballmet']), rows: { name: string; st: string; doc: string; cond: string }[] = []
    const add = (name: string, inst: Instance, many: boolean, doc: string, cond: string, at: Loc) => {
      const label = many ? `${name} (${inst.names.join('.')})` : name
      const st = this.unique('b' + cap(name) + (many ? inst.names.map(cap).join('') : ''), used)
      rows.push({ name: label, st, doc: oneLine(doc), cond })
      this.requirements.push({ name: label, doc: oneLine(doc), path: `PRG_Requirements.${st}`, line: at.line })
    }
    const claimed = new Set<El>()
    for (const p of new Set(all.map(i => i.part))) {
      const mine = all.filter(i => i.part === p)
      for (const m of p.members) this.step(() => {
        if (m.kind === 'assert') for (const inst of mine) {
          const v = this.fit(this.value(m.cond!, { scope: m.parent!, part: p, prefix: inst.st + '.' }), { k: 'bool' }, m.cond!, 'The condition')
          add(m.name || `the constraint on line ${m.line}`, inst, mine.length > 1, m.doc, v.st, m)
        }
        if (m.kind !== 'satisfy') return
        const own = m.a!.path.length === 1 ? p.members.find(x => x.kind === 'requirement' && x.name === m.a!.path[0]) : undefined
        const req = own ?? this.need(m.a!, m.parent!, 'requirement')
        if (req.kind !== 'requirement') throw new Bad(m.a!, `"${m.a!.path.join('.')}" is a ${req.kind}, not a requirement`)
        claimed.add(req)
        const q = this.requirement(req)
        for (const t of [...req.types, ...req.supers]) { const f = this.find(t, req.parent!); if (f && 'el' in f) claimed.add(f.el) }
        for (const inst of mine) {
          const target = all.find(i => i.names.length === inst.names.length + m.b!.path.length && [...inst.names, ...m.b!.path].every((n, k) => i.names[k] === n))
          if (!target) throw new Bad(m.b!, `There is no part called "${m.b!.path.join('.')}" here`)
          if (q.subject?.types.length) {
            const want = this.need(q.subject.types[0], q.subject.parent!, 'part def')
            if (target.part.el !== want && !target.part.bases.has(want)) throw new Bad(m, `${req.name} is about a ${want.name}, and "${m.b!.path.join('.')}" is a ${target.part.name}`)
          }
          if (!q.constraints.some(c => c.kind === 'require')) { this.note(req, `The requirement ${req.name} has only words, no "require constraint", so there is nothing to check`); return }
          const cond = (kind: 'assume' | 'require') => q.constraints.filter(c => c.kind === kind).map(c => this.fit(this.value(c.e, {
            scope: q.scopes.get(c)!, prefix: '', subject: q.subject ? { name: q.subject.name, inst: target } : undefined, locals: q.locals,
          }), { k: 'bool' }, c.e, 'The condition'))
          const par = (v: Val) => (v.atom ? v.st : `(${v.st})`)
          const join = (vs: Val[]): Val => (vs.length === 1 ? vs[0] : { st: vs.map(par).join(' AND '), ty: { k: 'bool' }, atom: false })
          const assume = cond('assume'), require = cond('require')
          add(req.name || req.short || `line ${req.line}`, target, mine.length > 1, q.doc, assume.length ? `${par(this.not(join(assume)))} OR ${par(join(require))}` : join(require).st, req)
        }
      })
    }
    const visit = (e: El) => {
      for (const m of e.body) {
        if (m.kind === 'requirement' && !m.def && !claimed.has(m)) this.note(m, `Nothing in the model says which part satisfies the requirement ${m.name}, so it is not checked. Add: satisfy ${m.name || 'it'} by part;`)
        if (m.kind === 'requirement' && m.def && !claimed.has(m)) this.note(m, `The requirement def ${m.name} is not used by a satisfy, so it is not checked`)
        if (m.kind === 'constraint') this.note(m, `The constraint ${m.name || 'here'} is declared but not asserted, so it is not checked. Write: assert constraint ${m.name}`)
        // what is written down but plays no part
        const idle = m.kind === 'part' ? m.def && !m.abstract && ![...this.parts.values()].some(p => p.el === m || p.bases.has(m)) : (m.kind === 'state' || m.kind === 'action') && !this.reached.has(m)
        if (idle) this.note(m, `The ${m.kind}${m.def ? ' def' : ''} ${m.name} is not used by any part that runs, so it is not translated`)
        else if (m.kind === 'package' || m.kind === 'part') visit(m)
      }
    }
    visit(this.root)
    if (!rows.length) return ''
    let text = '// Checks the requirements of the model in every scan. A TRUE says that the requirement is met right now.\nPROGRAM PRG_Requirements\nVAR_OUTPUT\n    bAllMet : BOOL := TRUE;    // no requirement has been broken since the start\n'
    for (const r of rows) text += `    ${r.st} : BOOL := TRUE;${tail(r.doc)}\n`
    text += 'END_VAR\nVAR\n' + rows.map(r => `    ${r.st}Was : BOOL := TRUE;\n`).join('') + 'END_VAR\n\n'
    for (const r of rows) {
      const say = (s: string) => literal(s.length > 180 ? s.slice(0, 177) + '...' : s, { k: 'str' })
      text += `// ${r.name}${r.doc ? `: ${r.doc}` : ''}\n${r.st} := ${r.cond};\nIF ${r.st}Was AND NOT ${r.st} THEN\n    bAllMet := FALSE;\n    ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, 'Requirement broken: %s', ${say(r.doc ? `${r.name}. ${r.doc}` : r.name)});\nEND_IF\n${r.st}Was := ${r.st};\n\n`
    }
    return text.trimEnd() + '\nEND_PROGRAM\n'
  }

  /** The values of an input that stand for all values it can have, as far as that can be told. */
  samples(a: Attr): Pick<SysmlInput, 'values' | 'limits' | 'complete' | 'why'> {
    const ty = a.ty, say = (v: number | boolean) => ({ v, text: literal(v, ty) })
    if (ty.k === 'bool') return { values: [say(false), say(true)], complete: true }
    if (ty.k === 'enum') return { values: ty.el.body.map((m, i) => ({ v: i, text: `${ty.st}.${this.members.get(m)}` })), complete: true }
    if (ty.k === 'str') return { values: [], complete: false, why: 'it is a text, of which only the start value was tried' }
    const seen = new Set<Attr>(), cuts = new Set<number>()
    let free = false
    const follow = (x: Attr) => { if (seen.has(x)) return; seen.add(x); if (x.free) free = true; for (const c of x.cuts) cuts.add(c); for (const n of x.flows) follow(n) }
    follow(a)
    const sorted = [...cuts].sort((x, y) => x - y), min = ty.k === 'int' ? ty.min ?? -Infinity : ty.k === 'time' ? 0 : -Infinity
    const out = new Set<number>()
    if (!sorted.length) out.add(typeof a.start === 'number' ? a.start : Math.max(0, min === -Infinity ? 0 : min))
    // each limit itself, and one value between and beyond the limits: comparing cannot tell more apart
    sorted.forEach((c, i) => {
      if (ty.k === 'real') { if (i === 0) out.add(c - Math.max(1, Math.abs(c) * 0.1)); out.add(c); out.add(i < sorted.length - 1 ? (c + sorted[i + 1]) / 2 : c + Math.max(1, Math.abs(c) * 0.1)) } else { out.add(Math.ceil(c) - 1); out.add(Math.floor(c)); out.add(Math.ceil(c)); out.add(Math.floor(c) + 1) }
    })
    if (![...out].some(v => v >= min)) out.add(min)
    return { values: [...out].filter(v => v >= min).sort((x, y) => x - y).map(say), limits: sorted.length > 0, complete: !free, why: free ? 'the model calculates with it or compares it with something that changes, so other values may behave differently' : undefined }
  }

  run(src: string): SysmlResult {
    this.root = parseSysml(src, this.problems)
    const empty = (): SysmlResult => ({ ok: false, problems: this.sorted(), files: [], inputs: [], outputs: [], requirements: [], machines: [], times: [], transient: {} })
    if (this.problems.some(p => p.severity === 'error')) return empty()
    // imports have to lead somewhere
    const imports = (e: El) => {
      for (const m of e.body) {
        if (m.kind === 'import') { const f = this.find(m.ref!, e, new Set([m])); if (!f) this.error(m.ref!, KNOWN_LIBS.has(m.ref!.path[0]) ? `FirstScan does not know "${m.ref!.path.join('::')}"` : `There is no package or element called "${m.ref!.path.join('::')}" in this file`) } else imports(m)
      }
    }
    imports(this.root)
    let root: Part | null = null
    this.step(() => {
      // without a part to run, take the definitions that no other part uses
      const defs: El[] = [], usages: El[] = []
      const visit = (e: El) => { for (const m of e.body) { if (m.kind === 'package') visit(m); else if (m.kind === 'part') (m.def ? defs : usages).push(m) } }
      visit(this.root)
      if (!usages.length) {
        const inUse = new Set<El>()
        const uses = (e: El) => { for (const m of e.body) { if (m.kind === 'part' && !m.def) for (const t of m.types) { const f = this.find(t, e); if (f && 'el' in f) inUse.add(f.el) } if (m.kind !== 'import') uses(m) } for (const s of e.supers) { const f = e.kind === 'part' && this.find(s, e.parent!); if (f && 'el' in f) inUse.add(f.el) } }
        defs.forEach(uses)
        const tops = defs.filter(d => !d.abstract && !inUse.has(d) && d.body.length)
        if (!tops.length) {
          // a state machine that stands on its own: give it a part to live in
          const loose: El[] = []
          const find = (e: El) => { for (const m of e.body) { if (m.kind === 'package') find(m); else if (m.kind === 'state' && (m.body.length || m.types.length || m.supers.length)) loose.push(m) } }
          find(this.root)
          const st = loose.find(m => !m.def) ?? loose[0]
          if (!st) throw new Bad({ line: 1, col: 1 }, 'There is no part in this model, so there is nothing to run')
          this.note(st, `The state machine ${st.name} belongs to no part, so FirstScan runs it in one of its own`)
          this.reached.add(st)
          const ref: Ref = { path: [st.name], line: st.line, col: st.col }
          const part: El = { kind: 'part', def: false, name: st.name + (st.def ? '' : ' machine'), short: '', doc: '', parent: st.parent, body: [], types: [], supers: [], redefines: [], line: st.line, col: st.col }
          part.body.push(st.def ? { ...part, kind: 'state', name: 'control', parent: part, body: [], types: [ref], transitions: [] } : { ...st, parent: part })
          st.parent!.body.push(part)
        }
        for (const d of tops) {
          const name = d.name[0].toLowerCase() + d.name.slice(1)
          this.note(d, `The model defines ${d.name} but has no part of that kind, so FirstScan runs one, called ${name}. To say so yourself, add: part ${name} : ${d.name};`)
          d.parent!.body.push({ ...d, kind: 'part', def: false, name, short: '', body: [], supers: [], types: [{ path: [d.name], line: d.line, col: d.col }], abstract: false, doc: '' })
        }
      }
      root = this.build(this.root)
    })
    if (!root || this.problems.some(p => p.severity === 'error')) return empty()
    const top: Part = root
    const all = this.instances(top, 'MAIN', [])
    const parts = [...this.parts.values()].filter(p => p !== top)
    const monitor = this.monitor(top, all)
    if (this.problems.some(p => p.severity === 'error')) return empty()

    // inputs and outputs of the PLC
    const ins = top.attrs.filter(a => a.dir === 'in')
    const outs: { st: string; from: string; a: Attr; label: string }[] = []
    const alone = top.children.length === 1
    for (const i of all) {
      if (i.part === top) continue
      const parent = all.find(x => x.names.length === i.names.length - 1 && x.names.every((n, k) => i.names[k] === n))!
      for (const a of i.part.attrs) {
        if (a.dir !== 'out' || parent.part.links.some(l => l.from.child?.name === i.names[i.names.length - 1] && l.from.attr === a)) continue
        const path = alone ? i.names.slice(1) : i.names
        const from = this.modeOf(i.part, a) === 'const' ? literal(a.start!, a.ty) : `${i.st.slice('MAIN.'.length)}.${a.st}`
        outs.push({ st: this.unique(path.length ? a.st[0] + path.map(cap).join('') + a.st.slice(1) : a.st, top.used), from, a, label: [...i.names, a.name].join('.') })
      }
    }
    const files = [...this.units]
    if (ins.length || outs.length) {
      let gvl = "// What the machine tells the PLC, and what the PLC tells the machine\n{attribute 'qualified_only'}\nVAR_GLOBAL\n"
      gvl += ins.map(a => this.varLine(a, ' AT %I*')).join('') + outs.map(o => this.varLine({ ...o.a, st: o.st }, ' AT %Q*')).join('') + 'END_VAR\n'
      files.push({ name: 'GVL_IO', text: gvl })
    }
    for (const p of parts) files.push({ name: p.st, text: p.text! })
    if (monitor) files.push({ name: 'PRG_Requirements', text: monitor })
    let main = 'PROGRAM MAIN\nVAR\n' + top.children.map(c => `    ${c.st} : ${c.part.st};${tail(c.doc)}\n`).join('') + 'END_VAR\n\n'
    main += this.calls(top, 'GVL_IO.') + outs.map(o => `GVL_IO.${o.st} := ${o.from};\n`).join('')
    if (monitor) main += 'PRG_Requirements();\n'
    files.push({ name: 'MAIN', text: main + 'END_PROGRAM\n' })

    const label = (a: Attr) => (alone ? `${top.children[0].name}.${a.name}` : a.name)
    return {
      ok: true, problems: this.sorted(), files,
      inputs: ins.map(a => ({ path: `GVL_IO.${a.st}`, label: label(a), ...this.samples(a) })),
      outputs: outs.map(o => ({ path: `GVL_IO.${o.st}`, label: o.label })),
      requirements: this.requirements,
      machines: all.flatMap(i => i.part.machines.map(m => ({ label: [...i.names, m.name].join('.'), path: `${i.st}.${m.st}`, states: m.leaves.map(l => l.label) }))),
      times: [...this.times].sort((a, b) => a - b),
      transient: Object.fromEntries(parts.map(p => [p.st.toLowerCase(), p.attrs.filter(a => (a.mode === 'in' || (a.mode === 'derived' && a.value)) && !a.early).map(a => a.st.toLowerCase())])),
    }
  }
  sorted() { return this.problems.sort((a, b) => a.line - b.line || a.col - b.col) }
}

/** Translate a SysML v2 model. With errors, `ok` is false and there are no files. */
export function translateSysml(src: string): SysmlResult { return new Translator().run(src) }
