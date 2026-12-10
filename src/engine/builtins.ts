// Built-in functions: the IEC standard set plus the Tc2_Standard string functions,
// type conversions (INT_TO_REAL, TO_STRING …) and a few Tc2_System helpers.

import type { Arg, Loc } from './ast'
import type { Compiler, Ctx, Val } from './compiler'
import { addressOf } from './bytes'
import { NATIVES } from './libs/natives'
import { JSON_NATIVES } from './libs/json'
import { MQTT_NATIVES } from './libs/mqtt'
import { NET_NATIVES } from './libs/tcpip'
import { XML_NATIVES } from './libs/xml'
import { ETHERCAT_NATIVES } from './libs/ethercat'
import { EVENT_NATIVES } from './libs/eventlogger'
import { TESTFW_NATIVES } from './libs/testframework'
import { SYSFILE_NATIVES } from './libs/sysfile'
import { OPCUA_NATIVES } from './libs/opcua'
import {
  ELEMENTARY, Ref, T, fmtReal, fmtTime, isIntLike, isNum, roundHalfAway, sizeOf, strType, typeName, wrapFor,
  type Frame, type Getter, type IntType, type Type,
  typeClass,
} from './types'

const NOFRAME: Frame = { self: {}, loc: {} }
const STR255 = strType(255)

type Impl = (c: Compiler, a: Val[], ctx: Ctx, loc: Loc, raw: Arg[]) => Val
interface Def { params: string[]; min?: number; variadic?: boolean; impl: Impl; lazy?: boolean }

const val = (t: Type, get: Getter, cv?: any): Val => {
  const v: Val = { r: 'val', t, get, exact: true }
  if (cv !== undefined) { v.cv = cv; v.get = () => cv }
  return v
}
const allConst = (a: Val[]) => a.every(x => x.cv !== undefined)
const fold = (t: Type, get: Getter, a: Val[]): Val => val(t, get, allConst(a) ? get(NOFRAME) : undefined)

function numArg(c: Compiler, v: Val, loc: Loc, fn: string): boolean {
  if (v.t.k === 'error') return false
  if (!isNum(v.t)) { c.err(loc, `${fn} needs a number, but it was given ${typeName(v.t)}`); return false }
  return true
}
function intArg(c: Compiler, v: Val, loc: Loc, fn: string, what = 'a whole number'): boolean {
  if (v.t.k === 'error') return false
  if (!isIntLike(v.t)) { c.err(loc, `${fn} needs ${what} here, but it was given ${typeName(v.t)}`); return false }
  return true
}
function strArg(c: Compiler, v: Val, loc: Loc, fn: string): boolean {
  if (v.t.k === 'error') return false
  if (v.t.k !== 'string') { c.err(loc, `${fn} needs a STRING here, but it was given ${typeName(v.t)}`); return false }
  return true
}

const realResult = (t: Type) => (t.k === 'real' && t.bits === 32 ? T.REAL : T.LREAL)

function math(name: string, f: (x: number) => number): Def {
  return {
    params: ['in'],
    impl: (c, a, _ctx, loc) => {
      if (!numArg(c, a[0], loc, name)) return c.bad()
      const g = a[0].get
      const t = realResult(a[0].t)
      return fold(t, t === T.REAL ? fr => Math.fround(f(g(fr))) : fr => f(g(fr)), a)
    },
  }
}

/** Common type of several values for MIN, MAX, LIMIT, SEL and MUX. */
function commonOf(c: Compiler, vals: Val[], loc: Loc, fn: string): Type | null {
  let t: Type = vals[0].t
  let cv = vals[0].cv
  for (let i = 1; i < vals.length; i++) {
    const b = vals[i].t
    if (t.k === 'error' || b.k === 'error') return null
    if (isNum(t) && isNum(b)) {
      const ct = c.commonNum(t, b, cv, vals[i].cv)
      if (!ct) { c.err(loc, `${fn} cannot mix ${typeName(t)} and ${typeName(b)}`); return null }
      t = ct
      cv = undefined
    } else if (t.k === 'string' && b.k === 'string') { t = t.len >= b.len ? t : b }
    else if (t.k === 'time' && b.k === 'time' && t.name === b.name) { /* same */ }
    else if (t.k === 'bool' && b.k === 'bool') { /* same */ }
    else if (t === b) { /* same struct etc. */ }
    // a pointer or an interface, or 0 for none
    else if ((t.k === 'pointer' || t.k === 'itf') && ((b.k === 'anyint' && vals[i].cv === 0) || b.k === t.k)) { /* stays */ }
    else if (t.k === 'anyint' && cv === 0 && (b.k === 'pointer' || b.k === 'itf')) { t = b; cv = undefined }
    else { c.err(loc, `${fn} cannot mix ${typeName(t)} and ${typeName(b)}`); return null }
  }
  if (t.k === 'anyint') return T.DINT
  if (t.k === 'anyreal') return T.LREAL
  return t
}
const toType = (v: Val, t: Type): Getter => (t.k === 'real' && t.bits === 32 ? fr => Math.fround(v.get(fr)) : v.get)

function shift(name: string, f: (v: number, n: number, bits: number) => number): Def {
  return {
    params: ['in', 'n'],
    impl: (c, a, _ctx, loc) => {
      if (!intArg(c, a[0], loc, name) || !intArg(c, a[1], loc, name)) return c.bad()
      const t: IntType = a[0].t.k === 'int' ? a[0].t : a[0].t.k === 'enum' ? a[0].t.base : T.DWORD
      const w = wrapFor(t), g = a[0].get, n = a[1].get, bits = t.bits
      if (bits === 64) {
        const big = (fr: Frame) => {
          const v = BigInt.asUintN(64, BigInt(g(fr)))
          const k = BigInt(((n(fr) % 64) + 64) % 64)
          let r: bigint
          if (name === 'SHL') r = n(fr) >= 64 ? 0n : v << BigInt(n(fr))
          else if (name === 'SHR') r = n(fr) >= 64 ? 0n : v >> BigInt(n(fr))
          else if (name === 'ROL') r = (v << k) | (v >> (64n - k))
          else r = (v >> k) | (v << (64n - k))
          return w(Number(BigInt.asUintN(64, r)))
        }
        return fold(t, big, a)
      }
      const mask = bits === 32 ? 0xffffffff : (1 << bits) - 1
      return fold(t, fr => w(f((g(fr) & mask) >>> 0, n(fr), bits)), a)
    },
  }
}

const WSTR255 = strType(255, true)

function strFn(name: string, params: string[], kinds: string, result: 'str' | 'int' | 'wstr', f: (...x: any[]) => any): Def {
  return {
    params,
    impl: (c, a, _ctx, loc) => {
      for (let i = 0; i < a.length; i++) {
        if (kinds[i] === 's' ? !strArg(c, a[i], loc, name) : !intArg(c, a[i], loc, name)) return c.bad()
      }
      const gs = a.map(x => x.get)
      const t = result === 'str' ? STR255 : result === 'wstr' ? WSTR255 : T.INT
      const cut = result !== 'int' ? (s: string) => (s.length > 255 ? s.slice(0, 255) : s) : (x: any) => x
      let get: Getter
      if (gs.length === 1) get = fr => cut(f(gs[0](fr)))
      else if (gs.length === 2) get = fr => cut(f(gs[0](fr), gs[1](fr)))
      else if (gs.length === 3) get = fr => cut(f(gs[0](fr), gs[1](fr), gs[2](fr)))
      else get = fr => cut(f(gs[0](fr), gs[1](fr), gs[2](fr), gs[3](fr)))
      return fold(t, get, a)
    },
  }
}

function fmtLog(fmt: string, arg: any, kind: 's' | 'd' | 'f'): string {
  let used = false
  const out = fmt.replace(/%(-?\d*)(?:\.(\d+))?([sdifuxXeEgG])|%%/g, (m, _w, prec, conv) => {
    if (m === '%%') return '%'
    if (used) return m
    used = true
    if (kind === 'f' || conv === 'f' || conv === 'e' || conv === 'g' || conv === 'E' || conv === 'G') {
      const n = Number(arg)
      return Number.isFinite(n) ? n.toFixed(prec !== undefined ? +prec : 6) : String(arg)
    }
    if (conv === 'x' || conv === 'X') return (Number(arg) >>> 0).toString(16)
    return String(arg)
  })
  void kind
  return out
}

function logFn(name: string, kind: 's' | 'd' | 'f'): Def {
  return {
    params: ['msgctrlmask', 'msgfmtstr', kind === 's' ? 'strarg' : kind === 'd' ? 'dintarg' : 'lrealarg'],
    impl: (c, a, _ctx, loc) => {
      if (!intArg(c, a[0], loc, name) || !strArg(c, a[1], loc, name)) return c.bad()
      if (kind === 's' ? !strArg(c, a[2], loc, name) : !numArg(c, a[2], loc, name)) return c.bad()
      const [m, f, x] = a.map(v => v.get)
      const R = c.R
      return val(T.DINT, fr => {
        const mask = m(fr)
        R.log(mask & 4 ? 'error' : mask & 2 ? 'warn' : 'hint', fmtLog(f(fr), x(fr), kind))
        return 0
      })
    },
  }
}


const DEFS: Record<string, Def> = {
  abs: {
    params: ['in'],
    impl: (c, a, _ctx, loc) => {
      if (!numArg(c, a[0], loc, 'ABS')) return c.bad()
      const g = a[0].get
      const t = a[0].t.k === 'enum' ? a[0].t.base : a[0].t
      return fold(t, fr => Math.abs(g(fr)), a)
    },
  },
  sqrt: math('SQRT', Math.sqrt), ln: math('LN', Math.log), log: math('LOG', Math.log10), exp: math('EXP', Math.exp),
  sin: math('SIN', Math.sin), cos: math('COS', Math.cos), tan: math('TAN', Math.tan),
  asin: math('ASIN', Math.asin), acos: math('ACOS', Math.acos), atan: math('ATAN', Math.atan),
  floor: math('FLOOR', Math.floor), frac: math('FRAC', x => x - Math.trunc(x)),
  expt: {
    params: ['in1', 'in2'],
    impl: (c, a, _ctx, loc) => {
      if (!numArg(c, a[0], loc, 'EXPT') || !numArg(c, a[1], loc, 'EXPT')) return c.bad()
      const [x, y] = a.map(v => v.get)
      const t = realResult(a[0].t)
      return fold(t, t === T.REAL ? fr => Math.fround(Math.pow(x(fr), y(fr))) : fr => Math.pow(x(fr), y(fr)), a)
    },
  },
  trunc: {
    params: ['in'],
    impl: (c, a, _ctx, loc) => { if (!numArg(c, a[0], loc, 'TRUNC')) return c.bad(); const g = a[0].get; return fold(T.DINT, fr => Math.trunc(g(fr)) | 0, a) },
  },
  trunc_int: {
    params: ['in'],
    impl: (c, a, _ctx, loc) => { if (!numArg(c, a[0], loc, 'TRUNC_INT')) return c.bad(); const g = a[0].get; return fold(T.INT, fr => (Math.trunc(g(fr)) << 16) >> 16, a) },
  },
  min: {
    params: ['in0', 'in1'], variadic: true, min: 2,
    impl: (c, a, _ctx, loc) => {
      const t = commonOf(c, a, loc, 'MIN'); if (!t) return c.bad()
      const gs = a.map(v => toType(v, t))
      return fold(t, fr => { let m = gs[0](fr); for (let i = 1; i < gs.length; i++) { const x = gs[i](fr); if (x < m) m = x } return m }, a)
    },
  },
  max: {
    params: ['in0', 'in1'], variadic: true, min: 2,
    impl: (c, a, _ctx, loc) => {
      const t = commonOf(c, a, loc, 'MAX'); if (!t) return c.bad()
      const gs = a.map(v => toType(v, t))
      return fold(t, fr => { let m = gs[0](fr); for (let i = 1; i < gs.length; i++) { const x = gs[i](fr); if (x > m) m = x } return m }, a)
    },
  },
  limit: {
    params: ['mn', 'in', 'mx'],
    impl: (c, a, _ctx, loc) => {
      const t = commonOf(c, a, loc, 'LIMIT'); if (!t) return c.bad()
      const [mn, x, mx] = a.map(v => toType(v, t))
      return fold(t, fr => { const v = x(fr), lo = mn(fr), hi = mx(fr); return v < lo ? lo : v > hi ? hi : v }, a)
    },
  },
  sel: {
    params: ['g', 'in0', 'in1'],
    impl: (c, a, _ctx, loc) => {
      if (a[0].t.k !== 'bool') { if (a[0].t.k !== 'error') c.err(loc, `The first value of SEL must be a BOOL, but it is ${typeName(a[0].t)}`); return c.bad() }
      const t = commonOf(c, a.slice(1), loc, 'SEL'); if (!t) return c.bad()
      const g = a[0].get, x0 = toType(a[1], t), x1 = toType(a[2], t)
      return fold(t, fr => (g(fr) ? x1(fr) : x0(fr)), a)
    },
  },
  mux: {
    params: ['k', 'in0', 'in1'], variadic: true, min: 3,
    impl: (c, a, _ctx, loc) => {
      if (!intArg(c, a[0], loc, 'MUX', 'a whole number as selector')) return c.bad()
      const t = commonOf(c, a.slice(1), loc, 'MUX'); if (!t) return c.bad()
      const k = a[0].get, gs = a.slice(1).map(v => toType(v, t))
      return fold(t, fr => { const i = k(fr); return gs[i < 0 ? 0 : i >= gs.length ? gs.length - 1 : i](fr) }, a)
    },
  },
  shl: shift('SHL', (v, n, bits) => (n >= bits ? 0 : (v << n) >>> 0)),
  shr: shift('SHR', (v, n, bits) => (n >= bits ? 0 : v >>> n)),
  rol: shift('ROL', (v, n, bits) => { const k = ((n % bits) + bits) % bits; return k === 0 ? v : ((v << k) | (v >>> (bits - k))) >>> 0 }),
  ror: shift('ROR', (v, n, bits) => { const k = ((n % bits) + bits) % bits; return k === 0 ? v : ((v >>> k) | (v << (bits - k))) >>> 0 }),

  len: strFn('LEN', ['str'], 's', 'int', (s: string) => s.length),
  left: strFn('LEFT', ['str', 'size'], 'si', 'str', (s: string, n: number) => s.slice(0, Math.max(0, n))),
  right: strFn('RIGHT', ['str', 'size'], 'si', 'str', (s: string, n: number) => (n <= 0 ? '' : s.slice(-n))),
  mid: strFn('MID', ['str', 'len', 'pos'], 'sii', 'str', (s: string, len: number, pos: number) => (pos < 1 ? '' : s.substr(pos - 1, Math.max(0, len)))),
  concat: strFn('CONCAT', ['str1', 'str2'], 'ss', 'str', (a: string, b: string) => a + b),
  insert: strFn('INSERT', ['str1', 'str2', 'pos'], 'ssi', 'str', (a: string, b: string, pos: number) => { const p = Math.max(0, Math.min(a.length, pos)); return a.slice(0, p) + b + a.slice(p) }),
  delete: strFn('DELETE', ['str', 'len', 'pos'], 'sii', 'str', (s: string, len: number, pos: number) => (pos < 1 || len <= 0 ? s : s.slice(0, pos - 1) + s.slice(pos - 1 + len))),
  replace: strFn('REPLACE', ['str1', 'str2', 'l', 'p'], 'ssii', 'str', (a: string, b: string, l: number, p: number) => (p < 1 ? a : a.slice(0, p - 1) + b + a.slice(p - 1 + Math.max(0, l)))),
  find: strFn('FIND', ['str1', 'str2'], 'ss', 'int', (a: string, b: string) => (b === '' ? 0 : a.indexOf(b) + 1)),
  // the same for WSTRING
  wlen: strFn('WLEN', ['str'], 's', 'int', (s: string) => s.length),
  wleft: strFn('WLEFT', ['str', 'size'], 'si', 'wstr', (s: string, n: number) => s.slice(0, Math.max(0, n))),
  wright: strFn('WRIGHT', ['str', 'size'], 'si', 'wstr', (s: string, n: number) => (n <= 0 ? '' : s.slice(-n))),
  wmid: strFn('WMID', ['str', 'len', 'pos'], 'sii', 'wstr', (s: string, len: number, pos: number) => (pos < 1 ? '' : s.substr(pos - 1, Math.max(0, len)))),
  wconcat: strFn('WCONCAT', ['str1', 'str2'], 'ss', 'wstr', (a: string, b: string) => a + b),
  winsert: strFn('WINSERT', ['str1', 'str2', 'pos'], 'ssi', 'wstr', (a: string, b: string, pos: number) => { const p = Math.max(0, Math.min(a.length, pos)); return a.slice(0, p) + b + a.slice(p) }),
  wdelete: strFn('WDELETE', ['str', 'len', 'pos'], 'sii', 'wstr', (s: string, len: number, pos: number) => (pos < 1 || len <= 0 ? s : s.slice(0, pos - 1) + s.slice(pos - 1 + len))),
  wreplace: strFn('WREPLACE', ['str1', 'str2', 'l', 'p'], 'ssii', 'wstr', (a: string, b: string, l: number, p: number) => (p < 1 ? a : a.slice(0, p - 1) + b + a.slice(p - 1 + Math.max(0, l)))),
  wfind: strFn('WFIND', ['str1', 'str2'], 'ss', 'int', (a: string, b: string) => (b === '' ? 0 : a.indexOf(b) + 1)),
  f_toucase: strFn('F_ToUCase', ['in'], 's', 'str', (s: string) => s.toUpperCase()),
  f_tolcase: strFn('F_ToLCase', ['in'], 's', 'str', (s: string) => s.toLowerCase()),
  f_ltrim: strFn('F_LTrim', ['in'], 's', 'str', (s: string) => s.replace(/^ +/, '')),
  f_rtrim: strFn('F_RTrim', ['in'], 's', 'str', (s: string) => s.replace(/ +$/, '')),

  sizeof: {
    params: ['x'], lazy: true,
    impl: (c, _a, ctx, loc, raw) => {
      if (raw.length !== 1 || !raw[0].value) { c.err(loc, 'SIZEOF takes one variable or type'); return c.bad() }
      const r = c.resolve(raw[0].value, { ...ctx, noProbe: true })
      const t = r.r === 'val' || r.r === 'type' ? r.t : null
      if (!t) { c.err(loc, 'SIZEOF takes a variable or a type'); return c.bad() }
      if (t.k === 'error') return c.bad()
      // ARRAY[*]: the size of the array that was handed in
      if (t.k === 'array' && t.open && r.r === 'val' && r.slot) { const slot = r.slot; return val(T.UDINT, fr => { const a = slot.get(fr)?.t; return a ? sizeOf(a) : 0 }) }
      return val(T.ANYINT, () => 0, sizeOf(t))
    },
  },
  adr: {
    params: ['x'],
    impl: (c, a, _ctx, loc) => {
      if (a[0].t.k === 'error') return c.bad()
      if (!a[0].ref) { c.err(loc, 'ADR needs a variable. A value or a calculation has no address'); return c.bad() }
      const ref = a[0].ref
      return val({ k: 'pointer', to: a[0].t }, ref)
    },
  },
  time: { params: [], impl: c => { const R = c.R; return val(T.TIME, () => R.timeMs >>> 0) } },
  ltime: { params: [], impl: c => { const R = c.R; return val(T.LTIME, () => Math.round(R.timeMs * 1e6)) } },
  adslogstr: logFn('ADSLOGSTR', 's'),
  adslogdint: logFn('ADSLOGDINT', 'd'),
  adsloglreal: logFn('ADSLOGLREAL', 'f'),
  lower_bound: {
    params: ['arr', 'dim'],
    impl: (c, a, _ctx, loc) => {
      if (a[0].t.k !== 'array' || a[1].cv === undefined) { if (a[0].t.k !== 'error') c.err(loc, 'LOWER_BOUND takes an array and a constant dimension number'); return c.bad() }
      const n = a[1].cv - 1, d = a[0].t.dims[n]
      if (!d) { c.err(loc, `This array has no dimension ${a[1].cv}`); return c.bad() }
      // ARRAY[*]: ask the array that was handed in
      if (a[0].t.open) { const slot = a[0].slot; if (!slot) return c.bad(); return val(T.DINT, fr => c.openDims(slot.get(fr), 'The array')[n].lo) }
      return val(T.DINT, () => 0, d.lo)
    },
  },
  upper_bound: {
    params: ['arr', 'dim'],
    impl: (c, a, _ctx, loc) => {
      if (a[0].t.k !== 'array' || a[1].cv === undefined) { if (a[0].t.k !== 'error') c.err(loc, 'UPPER_BOUND takes an array and a constant dimension number'); return c.bad() }
      const n = a[1].cv - 1, d = a[0].t.dims[n]
      if (!d) { c.err(loc, `This array has no dimension ${a[1].cv}`); return c.bad() }
      if (a[0].t.open) { const slot = a[0].slot; if (!slot) return c.bad(); return val(T.DINT, fr => c.openDims(slot.get(fr), 'The array')[n].hi) }
      return val(T.DINT, () => 0, d.hi)
    },
  },
  __isvalidref: {
    params: ['x'],
    impl: (c, a, _ctx, loc) => {
      if (a[0].t.k === 'error') return c.bad()
      if (!a[0].slot) { c.err(loc, '__ISVALIDREF takes a REFERENCE TO variable'); return c.bad() }
      const s = a[0].slot.get
      return val(T.BOOL, fr => s(fr) instanceof Ref)
    },
  },
  // __QUERYPOINTER(itf, p): a pointer to the function block behind an interface variable
  __querypointer: {
    params: ['from', 'to'],
    impl: (c, a, _ctx, loc) => {
      const [from, to] = a
      if (from.t.k === 'error' || to.t.k === 'error') return c.bad()
      if (to.t.k !== 'pointer' || !to.set) { c.err(loc, 'The second value of __QUERYPOINTER must be a pointer variable'); return c.bad() }
      if (from.t.k !== 'itf') { c.err(loc, 'The first value of __QUERYPOINTER must be an interface variable'); return c.bad() }
      const g = from.get, set = to.set, want = to.t.to
      return val(T.BOOL, fr => {
        const o = g(fr)
        // the pointer must fit what is behind the interface: a pointer to another kind of block stays 0
        if (o && (want.k !== 'fb' || c.isDerived(o.$t, want.pou))) { set(fr, new Ref({ v: o }, 'v', o.$t.type)); return true }
        set(fr, null)
        return false
      })
    },
  },
  // __VARINFO(x): what is known about a variable, as a __SYSTEM.VAR_INFO
  __varinfo: {
    params: ['x'], lazy: true,
    impl: (c, _a, ctx, loc, raw) => {
      if (raw.length !== 1 || !raw[0].value) { c.err(loc, '__VARINFO takes one variable'); return c.bad() }
      const e = raw[0].value
      const v = c.expr(e, { ...ctx, noProbe: true })
      if (v.t.k === 'error') return c.bad()
      const info = c.resolveType({ k: 'name', name: 'var_info', raw: 'VAR_INFO', loc }, ctx.file)
      if (info.k !== 'struct') return c.bad()
      const t = v.t.k === 'anyint' ? T.DINT : v.t.k === 'anyreal' ? T.LREAL : v.t
      // the name as it is written: the last part of fbAxis.stStatus.bReady
      const symbol = (e.k === 'name' || e.k === 'member' ? e.raw : c.files[ctx.file]?.text.slice(e.loc.pos, e.loc.end) ?? '').slice(0, 39)
      const size = sizeOf(t), elem = t.k === 'array' ? t.elem : t
      // local: the first name belongs to the block or the call this code is in
      let root = e
      while (root.k === 'member' || root.k === 'index' || root.k === 'deref') root = root.obj
      const local = root.k === 'name' && !!(ctx.call?.byName.has(root.name) || ctx.pou?.byName.has(root.name))
      const fixed = {
        byteoffset: 0, area: 0, bitno: t.k === 'bool' ? 0 : -1, bitsize: Math.min(size * 8, 32767), bitaddress: 0,
        typeclass: typeClass(t), typename: typeName(t).slice(0, 79), numelements: t.k === 'array' ? t.size : 1,
        basetypeclass: typeClass(elem), elembitsize: sizeOf(elem) * 8, memoryarea: local ? 1 : 0, symbol, comment: '',
      }
      const ref = v.ref
      return { r: 'val', t: info, get: fr => ({ ...fixed, byteaddress: ref ? addressOf(safeRef(ref, fr)) >>> 0 : 0 }) }
    },
  },
  __queryinterface: {
    params: ['from', 'to'],
    impl: (c, a, _ctx, loc) => {
      const [from, to] = a
      if (from.t.k === 'error' || to.t.k === 'error') return c.bad()
      if (to.t.k !== 'itf' || !to.set) { c.err(loc, 'The second value of __QUERYINTERFACE must be an interface variable'); return c.bad() }
      if (from.t.k !== 'itf' && from.t.k !== 'fb') { c.err(loc, 'The first value of __QUERYINTERFACE must be an interface or a function block'); return c.bad() }
      const g = from.get, set = to.set, want = to.t.info
      return val(T.BOOL, fr => {
        const o = g(fr)
        if (o && c.implementsItf(o.$t, want)) { set(fr, o); return true }
        set(fr, null)
        return false
      })
    },
  },
  lreal_to_fmtstr: {
    params: ['in', 'iprecision', 'bround'],
    impl: (c, a, _ctx, loc) => {
      if (!numArg(c, a[0], loc, 'LREAL_TO_FMTSTR') || !intArg(c, a[1], loc, 'LREAL_TO_FMTSTR')) return c.bad()
      const [x, p, r] = a.map(v => v.get)
      return val(STR255, fr => {
        const prec = Math.max(0, Math.min(20, p(fr)))
        const v = x(fr)
        if (r(fr)) return v.toFixed(prec)
        const f = 10 ** prec
        return (Math.trunc(v * f) / f).toFixed(prec)
      })
    },
  },
  // __NEW(type) makes one value and gives a pointer to it; __NEW(type, n) makes n in a row.
  __new: {
    params: ['type', 'n'], lazy: true,
    impl: (c, _a, ctx, loc, raw) => {
      if (raw.length < 1 || raw.length > 2 || !raw[0].value) { c.err(loc, '__NEW takes a type, and optionally how many: __NEW(INT) or __NEW(INT, 10)'); return c.bad() }
      const r = c.resolve(raw[0].value, { ...ctx, noProbe: true })
      if (r.r !== 'type') { c.err(loc, '__NEW takes a type first, like __NEW(INT) or __NEW(ST_Record, 10)'); return c.bad() }
      const t = r.t
      if (t.k === 'error') return c.bad()
      if (t.k === 'fb') { c.err(loc, '__NEW of a function block is not available in FirstScan. Declare the instance in VAR instead'); return c.bad() }
      const make = c.defaultOf(t)
      if (raw.length === 1) return val({ k: 'pointer', to: t }, () => new Ref({ v: make() }, 'v', t))
      const n = c.expr(raw[1].value!, ctx)
      if (n.t.k === 'error') return c.bad()
      if (!isIntLike(n.t)) { c.err(loc, `__NEW needs a whole number for how many, but it was given ${typeName(n.t)}`); return c.bad() }
      const count = n.get
      return val({ k: 'pointer', to: t }, fr => {
        const k = count(fr)
        if (k < 1 || k > 1_000_000) c.fault(`__NEW was asked for ${k} elements. It gives between 1 and 1,000,000`)
        return new Ref(Array.from({ length: k }, () => make()), 0, t)
      })
    },
  },
  // __DELETE(p) lets go of what __NEW gave and sets the pointer to 0.
  __delete: {
    params: ['p'],
    impl: (c, a, _ctx, loc) => {
      if (a[0].t.k === 'error') return c.bad()
      if (a[0].t.k !== 'pointer' || !a[0].set) { c.err(loc, '__DELETE takes a pointer variable'); return c.bad() }
      const set = a[0].set
      return val(T.BOOL, fr => { set(fr, null); return true })
    },
  },
}
DEFS.real_to_fmtstr = DEFS.lreal_to_fmtstr
// the native parts of the libraries in ./libs
Object.assign(DEFS, NATIVES, JSON_NATIVES, MQTT_NATIVES, NET_NATIVES, XML_NATIVES, ETHERCAT_NATIVES, EVENT_NATIVES, TESTFW_NATIVES, SYSFILE_NATIVES, OPCUA_NATIVES)

// ANY_TO_INT(x) converts from whatever x is
const CONV_SRC = new Set([...Object.keys(ELEMENTARY), 'any'])
function convTarget(name: string): Type | null {
  let m = /^to_([a-z_]+)$/.exec(name)
  if (m && ELEMENTARY[m[1]]) return ELEMENTARY[m[1]]
  m = /^([a-z_]+?)_to_([a-z_]+)$/.exec(name)
  if (m && CONV_SRC.has(m[1]) && ELEMENTARY[m[2]]) return ELEMENTARY[m[2]]
  return null
}

export function isBuiltin(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(DEFS, name) || convTarget(name) !== null
}

export function builtinNames(): string[] { return Object.keys(DEFS).filter(n => !n.startsWith('__')) }

function parseNum(s: string): number {
  const t = s.trim().replace(/_/g, '')
  const m = /^(-?)(2|8|16)#([0-9a-fA-F]+)$/.exec(t)
  if (m) { const v = parseInt(m[3], +m[2]); return m[1] ? -v : v }
  const v = parseFloat(t)
  return Number.isFinite(v) ? v : 0
}

/** x_TO_y and TO_y. The source type is taken from the value itself. */
function convert(c: Compiler, name: string, to: Type, a: Val, loc: Loc): Val {
  const from = a.t
  const g = a.get
  if (from.k === 'error') return c.bad()
  const NAME = name.toUpperCase()
  const no = (): Val => { c.err(loc, `${NAME} cannot convert ${typeName(from)}`); return c.bad() }
  const srcNum = isNum(from)
  const one = (get: Getter): Val => fold(to, get, [a])
  switch (to.k) {
    case 'bool':
      if (from.k === 'bool') return one(g)
      if (srcNum || from.k === 'time') return one(fr => g(fr) !== 0)
      if (from.k === 'string') return one(fr => { const s = String(g(fr)).trim().toUpperCase(); return s === 'TRUE' || s === '1' })
      return no()
    case 'int': {
      const w = wrapFor(to)
      if (from.k === 'bool') return one(fr => (g(fr) ? 1 : 0))
      if (from.k === 'int' || from.k === 'anyint' || from.k === 'enum') return one(fr => w(g(fr)))
      if (from.k === 'real' || from.k === 'anyreal') return one(fr => { const v = g(fr); return Number.isFinite(v) ? w(roundHalfAway(v)) : 0 })
      if (from.k === 'time') return one(fr => w(g(fr)))
      if (from.k === 'string') return one(fr => w(Math.trunc(parseNum(g(fr)))))
      return no()
    }
    case 'real': {
      const f = to.bits === 32 ? Math.fround : (x: number) => x
      if (from.k === 'bool') return one(fr => (g(fr) ? 1 : 0))
      if (srcNum || from.k === 'time') return one(fr => f(g(fr)))
      if (from.k === 'string') return one(fr => f(parseNum(g(fr))))
      return no()
    }
    case 'time': {
      const w = wrapFor(to)
      if (from.k === 'time') {
        if (from.name === to.name) return one(g)
        if (from.name === 'TIME' && to.name === 'LTIME') return one(fr => g(fr) * 1e6)
        if (from.name === 'LTIME' && to.name === 'TIME') return one(fr => w(Math.trunc(g(fr) / 1e6)))
        if (from.name === 'DT' && to.name === 'DATE') return one(fr => g(fr) - (g(fr) % 86400))
        if (from.name === 'DT' && to.name === 'TOD') return one(fr => (g(fr) % 86400) * 1000)
        if (from.name === 'DATE' && to.name === 'DT') return one(g)
        return one(fr => w(g(fr)))
      }
      if (srcNum) return one(fr => { const v = g(fr); return Number.isFinite(v) ? w(Math.round(v)) : 0 })
      if (from.k === 'string') {
        return one(fr => {
          const s = String(g(fr)).trim().replace(/^(l?time|t)#/i, '').toLowerCase().replace(/_/g, '')
          const re = /(\d+(?:\.\d+)?)(ms|us|ns|d|h|m|s)/g
          let total = 0, m: RegExpExecArray | null
          while ((m = re.exec(s))) total += parseFloat(m[1]) * (m[2] === 'd' ? 86400e9 : m[2] === 'h' ? 3600e9 : m[2] === 'm' ? 60e9 : m[2] === 's' ? 1e9 : m[2] === 'ms' ? 1e6 : m[2] === 'us' ? 1e3 : 1)
          return w(Math.round(to.name === 'LTIME' ? total : total / 1e6))
        })
      }
      return no()
    }
    case 'string': {
      const t = to.wide ? strType(255, true) : STR255
      const out = (get: Getter): Val => fold(t, get, [a])
      if (from.k === 'string') return out(g)
      if (from.k === 'bool') return out(fr => (g(fr) ? 'TRUE' : 'FALSE'))
      if (from.k === 'int' || from.k === 'anyint') return out(fr => String(g(fr)))
      if (from.k === 'enum') {
        const named = from.decl?.attrs.some(x => /to_string/i.test(x))
        if (named) return out(fr => { const v = g(fr); const m = from.byValue.get(v); return m ? from.members.get(m)!.raw : String(v) })
        return out(fr => String(g(fr)))
      }
      if (from.k === 'real') { const bits = from.bits; return out(fr => fmtReal(g(fr), bits)) }
      if (from.k === 'anyreal') return out(fr => fmtReal(g(fr), 64))
      if (from.k === 'time') { const n = from.name; return out(fr => fmtTime(g(fr), n)) }
      return no()
    }
    default:
      return no()
  }
}

/** A reference that is not bound has no place: that is 0, not a fault. */
function safeRef(ref: (fr: Frame) => Ref | null, fr: Frame): Ref | null { try { return ref(fr) } catch { return null } }

export function compileBuiltin(c: Compiler, name: string, args: Arg[], ctx: Ctx, loc: Loc): Val {
  const conv = Object.prototype.hasOwnProperty.call(DEFS, name) ? null : convTarget(name)
  if (conv) {
    if (args.length !== 1 || !args[0].value) { c.err(loc, `${name.toUpperCase()} takes exactly one value`); for (const a of args) if (a.value) c.expr(a.value, ctx); return c.bad() }
    return convert(c, name, conv, c.expr(args[0].value, ctx), loc)
  }
  const def = DEFS[name]
  const NAME = name.toUpperCase()
  if (def.lazy) return def.impl(c, [], ctx, loc, args)
  // put named arguments in their positions
  const ordered: (Arg | undefined)[] = []
  let pos = 0
  for (const a of args) {
    if (a.out) { c.err({ ...a.loc, file: ctx.file }, `${NAME} has no outputs`); continue }
    if (a.name) {
      const i = def.params.indexOf(a.name)
      if (i < 0) { c.err({ ...a.loc, file: ctx.file }, `${NAME} has no input "${a.name}". Its inputs are: ${def.params.join(', ').toUpperCase()}`); if (a.value) c.expr(a.value, ctx); continue }
      ordered[i] = a
    } else {
      while (ordered[pos]) pos++           // a value without a name takes the next input not given by name
      ordered[pos++] = a
    }
  }
  const want = def.min ?? def.params.length
  const have = ordered.filter(a => a && a.value).length
  const dense = ordered.length === have
  if (!dense || (def.variadic ? have < want : have !== want)) {
    for (const a of args) if (a.value) c.expr(a.value, ctx)
    c.err(loc, def.variadic
      ? `${NAME} needs at least ${want} values, but ${have} ${have === 1 ? 'was' : 'were'} given`
      : `${NAME} takes ${want === 0 ? 'no values' : want === 1 ? 'one value' : want + ' values'}${def.params.length ? ` (${def.params.join(', ').toUpperCase()})` : ''}, but ${have} ${have === 1 ? 'was' : 'were'} given`)
    return c.bad()
  }
  const vals = ordered.map(a => c.expr(a!.value!, ctx))
  if (vals.some(v => v.t.k === 'error')) return c.bad()
  return def.impl(c, vals, ctx, loc, args)
}
