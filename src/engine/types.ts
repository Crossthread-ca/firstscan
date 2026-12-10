// The type system and value helpers shared by the compiler, the runtime and the UI.
//
// Values at run time:
//   BOOL            → boolean
//   integers, TIME  → number (64-bit types are exact up to 2^53)
//   REAL / LREAL    → number (REAL is rounded to float32 on every store)
//   STRING          → string
//   enum            → number
//   ARRAY           → flat JS array (row-major), bounds live in the type
//   STRUCT / FB     → object keyed by lower-case member name, with $t = its type
//   POINTER / REFERENCE / VAR_IN_OUT → Ref or null
//   INTERFACE       → the FB instance object or null

import type { PouDecl, TypeDecl, VarDecl, MethodDecl, PropertyDecl, InterfaceDecl, VarSection, Loc } from './ast'

export interface IntType { k: 'int'; name: string; bits: 8 | 16 | 32 | 64; signed: boolean; bitstr: boolean }
export interface RealType { k: 'real'; name: 'REAL' | 'LREAL'; bits: 32 | 64 }
export interface TimeType { k: 'time'; name: 'TIME' | 'LTIME' | 'DATE' | 'DT' | 'TOD' }
export interface StringType { k: 'string'; len: number; wide: boolean }
export interface ArrayType {
  k: 'array'; dims: { lo: number; hi: number }[]; elem: Type; size: number
  /** ARRAY[*]: the bounds are those of the array that is handed in. */
  open?: boolean
}
export interface Field {
  name: string; raw: string; type: Type; decl: VarDecl; init?: (fr: Frame) => any
  /** The structure that declares it (a structure that EXTENDS another has the members of both). */
  owner?: StructType
}
export interface StructType {
  k: 'struct'; name: string; raw: string; fields: Field[]; byName: Map<string, Field>; union: boolean
  decl: TypeDecl; file: number; done: boolean
  /** The structure it EXTENDS. */
  base?: StructType
  /** {attribute 'pack_mode' := '1'}: no member is aligned to more than this many bytes. */
  pack?: number
}
export interface EnumType {
  k: 'enum'; name: string; raw: string; base: IntType
  members: Map<string, { raw: string; value: number; comment?: string }>
  byValue: Map<number, string>; def: number; qualifiedOnly: boolean; strict: boolean; done: boolean
  decl?: TypeDecl; file: number
}
export interface FbType { k: 'fb'; name: string; raw: string; pou: PouInfo }
export interface ItfType { k: 'itf'; name: string; raw: string; info: ItfInfo }
export interface PointerType { k: 'pointer'; to: Type }
export interface RefType { k: 'ref'; to: Type }
export type Type =
  | { k: 'bool' } | IntType | RealType | TimeType | StringType | ArrayType | StructType | EnumType | FbType
  | ItfType | PointerType | RefType | { k: 'void' } | { k: 'anyint' } | { k: 'anyreal' } | { k: 'error' }

export type Obj = Record<string, any>
export interface Frame { self: Obj; loc: Obj }
export type Getter = (fr: Frame) => any
export type Setter = (fr: Frame, v: any) => void
/** 0 = carry on, 1 = EXIT, 2 = CONTINUE, 3 = RETURN */
export type StmtFn = (fr: Frame) => number

/** A storage location: what a POINTER, a REFERENCE or a VAR_IN_OUT holds. */
/** Marks what a pointer into the middle of a variable holds on to: the variable and how many bytes in. */
export const VIEW = Symbol('view')

export class Ref {
  constructor(public o: any, public k: string | number, public t?: Type) {}
  get v() { return this.o[this.k] }
  set v(x: any) { this.o[this.k] = x }
  /** Do both point at the same place? A structure, array or function block is one place however the pointer to it was made. */
  same(b: Ref | null): boolean {
    if (!b) return false
    if (b.o === this.o && b.k === this.k) return true
    // a pointer some bytes into a variable (see bytes.ts): the same variable and the same byte
    const mine = this.o[VIEW] as { base: Ref; offset: number } | undefined, theirs = b.o[VIEW] as { base: Ref; offset: number } | undefined
    if (mine || theirs) return (mine?.offset ?? 0) === (theirs?.offset ?? 0) && (mine?.base ?? this).same(theirs?.base ?? b)
    const x = this.o[this.k]
    return !!x && typeof x === 'object' && !(x instanceof Ref) && x === b.o[b.k]
  }
}

export interface VarInfo {
  name: string
  raw: string
  type: Type
  section: VarSection
  decl: VarDecl
  constant: boolean
  /** Stored as a Ref: VAR_IN_OUT and REFERENCE TO. */
  byRef: boolean
  /** Compile-time value of a CONSTANT, when it could be worked out. */
  cv?: any
  cvState?: 0 | 1 | 2
  /** Builds the start value. Set once the owner has been compiled. */
  init?: (fr: Frame) => any
  /** Storage key in the instance or frame (differs from name for VAR_INST). */
  key: string
  hidden?: boolean
  file: number
}

export interface Callable {
  name: string
  raw: string
  kind: 'function' | 'method' | 'action' | 'get' | 'set' | 'body'
  owner: PouInfo | null
  vars: VarInfo[]
  byName: Map<string, VarInfo>
  inputs: VarInfo[]
  outputs: VarInfo[]
  inouts: VarInfo[]
  /** Everything that is re-initialised on each call. */
  temps: VarInfo[]
  retType: Type
  /** Slot in the frame that holds the return value. */
  retKey: string
  body: StmtFn | null
  access: string
  abstract: boolean
  loc: Loc
  file: number
  statics?: Obj
  /** Declared as returning REFERENCE TO: the result slot holds a Ref. */
  retByRef?: boolean
}

export interface PropInfo { name: string; raw: string; type: Type; owner: PouInfo; get?: Callable; set?: Callable; decl: PropertyDecl; access: string; byRef?: boolean }

export interface PouInfo {
  kind: 'program' | 'fb' | 'function'
  name: string
  raw: string
  decl: PouDecl
  file: number
  base?: PouInfo
  itfs: ItfInfo[]
  /** Own variables in declaration order. */
  vars: VarInfo[]
  /** Own and inherited variables: base first. */
  allVars: VarInfo[]
  byName: Map<string, VarInfo>
  inputs: VarInfo[]
  outputs: VarInfo[]
  inouts: VarInfo[]
  temps: VarInfo[]
  /** Own and inherited methods and properties, most derived wins. */
  methods: Map<string, Callable>
  props: Map<string, PropInfo>
  ownMethods: Callable[]
  ownProps: PropInfo[]
  body: StmtFn | null
  bodyCallable?: Callable
  type: FbType
  /** A PROGRAM has exactly one instance. */
  inst: Obj | null
  fn?: Callable
  abstract: boolean
  fbInit?: Callable
  system?: boolean
  state: 0 | 1 | 2
}

export interface ItfInfo {
  name: string; raw: string; decl: InterfaceDecl; file: number
  bases: ItfInfo[]
  methods: Map<string, { name: string; raw: string; decl: MethodDecl; callable?: Callable }>
  props: Map<string, { name: string; raw: string; decl: PropertyDecl; type?: Type }>
  type: ItfType
  state: 0 | 1 | 2
}

// ───────── elementary types ─────────
const int = (name: string, bits: 8 | 16 | 32 | 64, signed: boolean, bitstr = false): IntType => ({ k: 'int', name, bits, signed, bitstr })
export const T = {
  BOOL: { k: 'bool' } as const,
  SINT: int('SINT', 8, true), USINT: int('USINT', 8, false), INT: int('INT', 16, true), UINT: int('UINT', 16, false),
  DINT: int('DINT', 32, true), UDINT: int('UDINT', 32, false), LINT: int('LINT', 64, true), ULINT: int('ULINT', 64, false),
  BYTE: int('BYTE', 8, false, true), WORD: int('WORD', 16, false, true), DWORD: int('DWORD', 32, false, true), LWORD: int('LWORD', 64, false, true),
  REAL: { k: 'real', name: 'REAL', bits: 32 } as RealType,
  LREAL: { k: 'real', name: 'LREAL', bits: 64 } as RealType,
  TIME: { k: 'time', name: 'TIME' } as TimeType,
  LTIME: { k: 'time', name: 'LTIME' } as TimeType,
  DATE: { k: 'time', name: 'DATE' } as TimeType,
  DT: { k: 'time', name: 'DT' } as TimeType,
  TOD: { k: 'time', name: 'TOD' } as TimeType,
  STRING: { k: 'string', len: 80, wide: false } as StringType,
  WSTRING: { k: 'string', len: 80, wide: true } as StringType,
  VOID: { k: 'void' } as const,
  ANYINT: { k: 'anyint' } as const,
  ANYREAL: { k: 'anyreal' } as const,
  ERROR: { k: 'error' } as const,
}

export const ELEMENTARY: Record<string, Type> = {
  bool: T.BOOL, bit: T.BOOL,
  sint: T.SINT, usint: T.USINT, int: T.INT, uint: T.UINT, dint: T.DINT, udint: T.UDINT, lint: T.LINT, ulint: T.ULINT,
  byte: T.BYTE, word: T.WORD, dword: T.DWORD, lword: T.LWORD,
  real: T.REAL, lreal: T.LREAL,
  time: T.TIME, ltime: T.LTIME, date: T.DATE, dt: T.DT, date_and_time: T.DT, tod: T.TOD, time_of_day: T.TOD,
  ldate: T.DATE, ldt: T.DT, ldate_and_time: T.DT, ltod: T.TOD, ltime_of_day: T.TOD,
  string: T.STRING, wstring: T.WSTRING,
  // TwinCAT platform aliases (a 64-bit runtime is assumed)
  __xint: T.LINT, __uxint: T.ULINT, __xword: T.LWORD, xint: T.LINT, uxint: T.ULINT, xword: T.LWORD,
  pvoid: { k: 'pointer', to: T.BYTE }, t_maxstring: { k: 'string', len: 255, wide: false },
  hresult: T.DINT, ulargeinteger: T.ULINT, filetime: T.ULINT,
  // simple names from Tc2_System, Tc2_Utilities and Tc2_EtherCAT
  t_amsnetid: { k: 'string', len: 23, wide: false }, t_amsport: T.UINT, t_ipv4addr: { k: 'string', len: 15, wide: false },
  t_filetime64: T.ULINT, t_dctime64: T.ULINT, t_dctime32: T.UDINT, dctime: T.ULINT,
  // Tc3_JsonXml: a value in a parsed document, and a position in an object or an array
  sjsonvalue: T.ULINT, sjsoniterator: T.ULINT, sjsonaiterator: T.ULINT,
  sxmlnode: T.ULINT, sxmlattribute: T.ULINT, sxmliterator: T.ULINT, otcid: T.UDINT,
}

export const strType = (len: number, wide = false): StringType =>
  len === 80 ? (wide ? T.WSTRING : T.STRING) : { k: 'string', len, wide }

export function typeName(t: Type): string {
  switch (t.k) {
    case 'bool': return 'BOOL'
    case 'int': case 'real': case 'time': return t.name
    case 'string': return (t.wide ? 'WSTRING' : 'STRING') + (t.len === 80 ? '' : `(${t.len})`)
    case 'array': return `ARRAY[${t.dims.map(d => `${d.lo}..${d.hi}`).join(', ')}] OF ${typeName(t.elem)}`
    case 'struct': case 'enum': case 'fb': case 'itf': return t.raw
    case 'pointer': return `POINTER TO ${typeName(t.to)}`
    case 'ref': return `REFERENCE TO ${typeName(t.to)}`
    case 'void': return 'nothing'
    case 'anyint': return 'a whole number'
    case 'anyreal': return 'a decimal number'
    case 'error': return '?'
  }
}

export const isNum = (t: Type) => t.k === 'int' || t.k === 'real' || t.k === 'anyint' || t.k === 'anyreal' || t.k === 'enum'
export const isIntLike = (t: Type) => t.k === 'int' || t.k === 'anyint' || t.k === 'enum'
export const isRealLike = (t: Type) => t.k === 'real' || t.k === 'anyreal'
export const isElementary = (t: Type) => t.k === 'bool' || t.k === 'int' || t.k === 'real' || t.k === 'time' || t.k === 'string' || t.k === 'enum'

export function intRange(t: IntType): [number, number] {
  if (t.bits === 64) return t.signed ? [-(2 ** 63), 2 ** 63] : [0, 2 ** 64]
  return t.signed ? [-(2 ** (t.bits - 1)), 2 ** (t.bits - 1) - 1] : [0, 2 ** t.bits - 1]
}

export function sameType(a: Type, b: Type): boolean {
  if (a === b) return true
  if (a.k !== b.k) return false
  switch (a.k) {
    case 'bool': case 'void': case 'anyint': case 'anyreal': case 'error': return true
    case 'int': return a.name === (b as IntType).name
    case 'real': return a.bits === (b as RealType).bits
    case 'time': return a.name === (b as TimeType).name
    case 'string': return a.wide === (b as StringType).wide && a.len === (b as StringType).len
    case 'array': {
      const c = b as ArrayType
      return a.dims.length === c.dims.length && a.dims.every((d, i) => d.lo === c.dims[i].lo && d.hi === c.dims[i].hi) && sameType(a.elem, c.elem)
    }
    case 'pointer': return sameType(a.to, (b as PointerType).to)
    case 'ref': return sameType(a.to, (b as RefType).to)
    default: return false // struct, enum, fb, itf are compared by identity above
  }
}

// ───────── integer and float normalisation ─────────
const TWO64 = 2 ** 64, TWO63 = 2 ** 63
export function wrap64s(v: number): number {
  if (v >= -TWO63 && v < TWO63) return Number.isInteger(v) ? v : Math.trunc(v)
  return Number(BigInt.asIntN(64, BigInt(Math.trunc(v))))
}
export function wrap64u(v: number): number {
  if (v >= 0 && v < TWO64) return Number.isInteger(v) ? v : Math.trunc(v)
  if (!Number.isFinite(v)) return 0
  return Number(BigInt.asUintN(64, BigInt(Math.trunc(v))))
}

/** Bring a number into the range of an integer type, the way a store to that type would. */
export function wrapFor(t: IntType | TimeType): (v: number) => number {
  if (t.k === 'time') return t.name === 'LTIME' ? wrap64u : v => v >>> 0
  switch (t.bits) {
    case 8: return t.signed ? v => (v << 24) >> 24 : v => v & 0xff
    case 16: return t.signed ? v => (v << 16) >> 16 : v => v & 0xffff
    case 32: return t.signed ? v => v | 0 : v => v >>> 0
    default: return t.signed ? wrap64s : wrap64u
  }
}

/** REAL_TO_INT style rounding: to the nearest whole number, halves away from zero. */
export const roundHalfAway = (v: number) => (v < 0 ? -Math.round(-v) : Math.round(v))

// ───────── formatting for the watch window ─────────
export function fmtReal(v: number, bits: 32 | 64): string {
  if (Number.isNaN(v)) return 'NaN'
  if (!Number.isFinite(v)) return v > 0 ? 'Inf' : '-Inf'
  if (bits === 32) v = Number(v.toPrecision(7))
  else v = Number(v.toPrecision(15))
  if (v === 0) return '0.0'
  const a = Math.abs(v)
  if (a >= 1e15 || a < 1e-5) return v.toExponential().replace('e+', 'E').replace('e', 'E')
  const s = String(v)
  return s.includes('.') ? s : s + '.0'
}

export function fmtTime(v: number, name = 'TIME'): string {
  if (name === 'LTIME') {
    if (v === 0) return 'LTIME#0ns'
    let out = 'LTIME#'
    let r = v
    const units: [string, number][] = [['d', 86400e9], ['h', 3600e9], ['m', 60e9], ['s', 1e9], ['ms', 1e6], ['us', 1e3], ['ns', 1]]
    for (const [u, m] of units) { const q = Math.floor(r / m); if (q) { out += q + u; r -= q * m } }
    return out
  }
  if (name === 'TOD') {
    const ms = v % 1000, s = Math.floor(v / 1000)
    const p = (n: number) => String(n).padStart(2, '0')
    return `TOD#${p(Math.floor(s / 3600) % 24)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}${ms ? '.' + String(ms).padStart(3, '0') : ''}`
  }
  if (name === 'DATE' || name === 'DT') {
    const d = new Date(v * 1000)
    const p = (n: number) => String(n).padStart(2, '0')
    const date = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
    return name === 'DATE' ? `D#${date}` : `DT#${date}-${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
  }
  if (v === 0) return 'T#0ms'
  let out = 'T#'
  let r = v
  const units: [string, number][] = [['d', 86400000], ['h', 3600000], ['m', 60000], ['s', 1000], ['ms', 1]]
  for (const [u, m] of units) { const q = Math.floor(r / m); if (q) { out += q + u; r -= q * m } }
  return out
}

export const quoteStr = (s: string, wide = false) => {
  const q = wide ? '"' : "'"
  return q + s.replace(/\$/g, '$$$$').replace(wide ? /"/g : /'/g, '$$' + q).replace(/\n/g, '$N').replace(/\r/g, '$R').replace(/\t/g, '$T') + q
}

/** A short, TwinCAT-style rendering of a value. Aggregates are summarised. */
export function formatValue(t: Type, v: any): string {
  switch (t.k) {
    case 'bool': return v ? 'TRUE' : 'FALSE'
    case 'int': return String(v)
    case 'real': return fmtReal(v, t.bits)
    case 'time': return fmtTime(v, t.name)
    case 'string': return quoteStr(String(v ?? ''), t.wide)
    case 'enum': { const m = t.byValue.get(v); return m ? t.members.get(m)!.raw : String(v) }
    case 'array': return `[${t.size} × ${typeName(t.elem)}]`
    case 'struct': case 'fb': return ''
    case 'pointer': return v ? '→ ' + refLabel(v) : '0 (null)'
    case 'ref': return v ? '→ ' + refLabel(v) : 'not bound'
    case 'itf': return v ? '→ ' + (v.$t?.raw ?? 'instance') : '0 (no instance)'
    default: return ''
  }
}
function refLabel(r: Ref): string {
  const v = r.v
  if (v && typeof v === 'object' && v.$t) return v.$t.raw
  return typeof r.k === 'number' ? `[${r.k}]` : String(r.k)
}

/** Parse what a person typed into the watch window as a value of type t. */
export function parseValue(t: Type, text: string): { ok: true; value: any } | { ok: false; error: string } {
  const s = text.trim()
  const bad = (hint: string) => ({ ok: false as const, error: hint })
  switch (t.k) {
    case 'bool': {
      const l = s.toLowerCase()
      if (l === 'true' || l === '1') return { ok: true, value: true }
      if (l === 'false' || l === '0') return { ok: true, value: false }
      return bad('Type TRUE or FALSE')
    }
    case 'int': {
      let v: number
      const m = /^(?:[a-z]+#)?(-?)(?:(2|8|16)#([0-9a-f_]+)|(\d[\d_]*))$/i.exec(s)
      if (!m) return bad(`Type a whole number for ${t.name}`)
      v = m[2] ? parseInt(m[3].replace(/_/g, ''), +m[2]) : parseInt(m[4].replace(/_/g, ''), 10)
      if (m[1]) v = -v
      const [lo, hi] = intRange(t)
      if (v < lo || v > hi) return bad(`${t.name} holds ${lo} to ${hi}`)
      return { ok: true, value: v }
    }
    case 'real': {
      const v = Number(s.replace(/^l?real#/i, '').replace(/_/g, ''))
      if (s === '' || Number.isNaN(v)) return bad('Type a number, like 12.5')
      return { ok: true, value: t.bits === 32 ? Math.fround(v) : v }
    }
    case 'time': {
      if (t.name === 'TIME' || t.name === 'LTIME') {
        const body = s.replace(/^(l?time|t)#/i, '')
        if (/^\d+$/.test(body)) return { ok: true, value: +body }
        const v = parseTimeText(body, t.name === 'LTIME')
        if (v === null || v < 0) return bad('Type a time like T#1s500ms')
        return { ok: true, value: v }
      }
      if (/^\d+$/.test(s)) return { ok: true, value: +s }
      return bad('Type the value as a number')
    }
    case 'string': {
      let v = s
      if ((v.startsWith("'") && v.endsWith("'") && v.length >= 2) || (v.startsWith('"') && v.endsWith('"') && v.length >= 2)) v = v.slice(1, -1)
      else v = text
      if (v.length > t.len) return bad(`This STRING holds ${t.len} characters at most`)
      return { ok: true, value: v }
    }
    case 'enum': {
      const last = s.split('.').pop()!.toLowerCase()
      const m = t.members.get(last)
      if (m) return { ok: true, value: m.value }
      if (/^-?\d+$/.test(s)) return { ok: true, value: +s }
      return bad(`Type one of: ${[...t.members.values()].map(x => x.raw).slice(0, 8).join(', ')}`)
    }
    default: return bad('This kind of value cannot be typed in')
  }
}

function parseTimeText(body: string, ltime: boolean): number | null {
  const s = body.replace(/_/g, '').toLowerCase()
  if (!s) return null
  const re = /(\d+(?:\.\d+)?)(ms|us|ns|d|h|m|s)/y
  let total = 0, at = 0
  while (at < s.length) {
    re.lastIndex = at
    const m = re.exec(s)
    if (!m) return null
    const mult = m[2] === 'd' ? 86400e9 : m[2] === 'h' ? 3600e9 : m[2] === 'm' ? 60e9 : m[2] === 's' ? 1e9 : m[2] === 'ms' ? 1e6 : m[2] === 'us' ? 1e3 : 1
    total += parseFloat(m[1]) * mult
    at = re.lastIndex
  }
  return ltime ? Math.round(total) : Math.round(total / 1e6)
}

/** Size in bytes the way SIZEOF reports it (natural alignment, 8-byte pack). */
export function sizeOf(t: Type): number {
  switch (t.k) {
    case 'bool': return 1
    case 'int': return t.bits / 8
    case 'real': return t.bits / 8
    case 'time': return t.name === 'LTIME' ? 8 : 4
    case 'string': return t.wide ? (t.len + 1) * 2 : t.len + 1
    case 'enum': return t.base.bits / 8
    case 'array': return t.size * sizeOf(t.elem)
    case 'struct': {
      let off = 0, maxAlign = 1
      const pack = t.pack ?? 8
      for (const f of t.fields) {
        const sz = sizeOf(f.type), al = Math.min(pack, alignOf(f.type))
        maxAlign = Math.max(maxAlign, al)
        if (t.union) off = Math.max(off, sz)
        else { off = Math.ceil(off / al) * al + sz }
      }
      return Math.ceil(off / maxAlign) * maxAlign
    }
    case 'fb': {
      let off = 8, maxAlign = 8
      for (const v of t.pou.allVars) {
        const sz = v.byRef ? 8 : sizeOf(v.type), al = v.byRef ? 8 : alignOf(v.type)
        maxAlign = Math.max(maxAlign, al)
        off = Math.ceil(off / al) * al + sz
      }
      return Math.ceil(off / maxAlign) * maxAlign
    }
    case 'pointer': case 'ref': case 'itf': return 8
    default: return 0
  }
}
export function alignOf(t: Type): number {
  switch (t.k) {
    case 'array': return alignOf(t.elem)
    case 'struct': return Math.min(t.pack ?? 8, Math.max(1, ...t.fields.map(f => alignOf(f.type))))
    case 'string': return t.wide ? 2 : 1
    case 'fb': return 8
    default: return Math.min(8, sizeOf(t) || 1)
  }
}

/** Copy a value so that an assignment does not alias the source (structs and arrays are values in ST). */
export function cloneValue(v: any): any {
  if (v === null || typeof v !== 'object' || v instanceof Ref) return v
  if (Array.isArray(v)) {
    const out = new Array(v.length)
    for (let i = 0; i < v.length; i++) { const x = v[i]; out[i] = typeof x === 'object' && x !== null ? cloneValue(x) : x }
    return out
  }
  const out: Obj = {}
  for (const k in v) { const x = v[k]; out[k] = k !== '$t' && typeof x === 'object' && x !== null ? cloneValue(x) : x }
  return out
}

/** Copy the members of src into dst in place, so references to dst stay valid. */
export function copyInto(dst: any, src: any) {
  if (Array.isArray(dst)) {
    for (let i = 0; i < dst.length && i < src.length; i++) {
      const x = src[i]
      if (typeof x === 'object' && x !== null && !(x instanceof Ref) && typeof dst[i] === 'object' && dst[i] !== null && !(dst[i] instanceof Ref)) copyInto(dst[i], x)
      else dst[i] = x
    }
    return
  }
  for (const k in src) {
    if (k === '$t') continue
    const x = src[k]
    if (typeof x === 'object' && x !== null && !(x instanceof Ref) && typeof dst[k] === 'object' && dst[k] !== null && !(dst[k] instanceof Ref)) copyInto(dst[k], x)
    else dst[k] = x
  }
}

/** What __SYSTEM.TYPE_CLASS calls a type: the number an ANY input carries. */
export function typeClass(t: Type): number {
  switch (t.k) {
    case 'bool': return 0
    case 'int': return ({ BYTE: 2, WORD: 3, DWORD: 4, LWORD: 5, SINT: 6, INT: 7, DINT: 8, LINT: 9, USINT: 10, UINT: 11, UDINT: 12, ULINT: 13 } as Record<string, number>)[t.name] ?? 8
    case 'real': return t.bits === 32 ? 14 : 15
    case 'string': return t.wide ? 17 : 16
    case 'time': return ({ TIME: 18, DATE: 19, DT: 20, TOD: 21, LTIME: 37 } as Record<string, number>)[t.name]
    case 'pointer': return 22
    case 'ref': return 23
    case 'enum': return 25
    case 'array': return 26
    default: return 28        // a structure, a function block, an interface
  }
}
