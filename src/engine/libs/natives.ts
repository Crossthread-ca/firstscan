// The parts of the Beckhoff-style libraries that are easier to write in TypeScript than in
// Structured Text: text conversions, the calendar, FB_FormatString's formatting, the ring buffer.
// Names that start with two underscores are helpers for the library's own Structured Text.
//
// These are FirstScan's own implementations of blocks whose interface Beckhoff documents
// publicly. No Beckhoff code is used.

import type { Arg, Loc } from '../ast'
import type { Compiler, Ctx, Val } from '../compiler'
import { reach, readAt, writeAt } from '../bytes'
import { Ref, T, isIntLike, isNum, strType, typeName, type Frame, type Obj, type Type } from '../types'

type Impl = (c: Compiler, a: Val[], ctx: Ctx, loc: Loc, raw: Arg[]) => Val
export interface NativeDef { params: string[]; min?: number; variadic?: boolean; impl: Impl; lazy?: boolean }

const STR255 = strType(255)
const WHAT: Record<string, string> = { s: 'a STRING', n: 'a number', i: 'a whole number', b: 'a BOOL', t: 'a time or date', p: 'a pointer (use ADR)' }

function fits(c: Compiler, v: Val, kind: string, loc: Loc, name: string): boolean {
  const t = v.t
  if (t.k === 'error') return false
  const ok = kind === 's' ? t.k === 'string'
    : kind === 'n' ? isNum(t)
    : kind === 'i' ? isIntLike(t)
    : kind === 'b' ? t.k === 'bool'
    : kind === 't' ? t.k === 'time' || isNum(t)
    : kind === 'p' ? t.k === 'pointer' || isIntLike(t)
    : true
  if (!ok) c.err(loc, `${name} needs ${WHAT[kind]} here, but it was given ${typeName(t)}`)
  return ok
}

/** A native function. `kinds` has one letter per parameter (see WHAT; x = anything). */
export function fn(name: string, params: string[], kinds: string, ret: Type, f: (fr: Frame, c: Compiler, ...x: any[]) => any, min?: number): NativeDef {
  return {
    params, min, variadic: min !== undefined,
    impl: (c, a, _ctx, loc) => {
      if (a.length > params.length) { c.err(loc, `${name} takes at most ${params.length} values, but ${a.length} were given`); return c.bad() }
      for (let i = 0; i < a.length; i++) if (!fits(c, a[i], kinds[i], loc, name)) return c.bad()
      const gs = a.map(x => x.get)
      const len = ret.k === 'string' ? ret.len : 0
      const cut = len ? (s: any) => { const t = String(s); return t.length > len ? t.slice(0, len) : t } : (x: any) => x
      const get =
        gs.length === 0 ? (fr: Frame) => cut(f(fr, c))
        : gs.length === 1 ? (fr: Frame) => cut(f(fr, c, gs[0](fr)))
        : gs.length === 2 ? (fr: Frame) => cut(f(fr, c, gs[0](fr), gs[1](fr)))
        : gs.length === 3 ? (fr: Frame) => cut(f(fr, c, gs[0](fr), gs[1](fr), gs[2](fr)))
        : (fr: Frame) => cut(f(fr, c, ...gs.map(g => g(fr))))
      return { r: 'val', t: ret, get, exact: true }
    },
  }
}

/** What a native part keeps for one function block instance. It lives on the instance, so that it
 *  goes away on a reset and follows the instance through an online change. */
export function native<S>(self: Obj, make: () => S): S {
  if (self.__native === undefined) self.__native = make()
  return self.__native as S
}

// ───────── numbers as text ─────────

/** The value as an unsigned whole number of the given width. */
function unsigned(v: number, bits: number): bigint {
  return BigInt.asUintN(bits, BigInt(Math.trunc(Number.isFinite(v) ? v : 0)))
}
function radixStr(name: string, bits: number, radix: number, withCase: boolean): NativeDef {
  return fn(name, withCase ? ['in', 'iprecision', 'blocase'] : ['in', 'iprecision'], withCase ? 'iib' : 'ii', STR255,
    (_fr, _c, v: number, prec: number, lo: boolean) => {
      let s = unsigned(v, bits).toString(radix)
      if (withCase && !lo) s = s.toUpperCase()
      return s.padStart(Math.max(0, Math.min(64, prec | 0)), '0')
    })
}

// ───────── the calendar ─────────
// The PLC's wall clock is the moment the PLC was started plus the simulated time since then,
// so it runs exactly as fast as the scans do.

const FILETIME_1970 = 11644473600000      // ms from 1601-01-01 to 1970-01-01
const DCTIME_2000 = 946684800000          // ms from 1970-01-01 to 2000-01-01
const utcMs = (c: Compiler) => c.R.epochMs + c.R.timeMs
const localMs = (c: Compiler) => utcMs(c) + c.R.tzMin * 60000

/** The moment a time zone rule names in a year: the n-th (5 = last) such day of the week in a month, at an hour. As ms of the wall clock. */
function ruleMs(year: number, month: number, dow: number, week: number, hour: number, minute: number): number {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  const inMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  let day = 1 + ((dow - firstDow + 7) % 7) + (Math.min(Math.max(week, 1), 5) - 1) * 7
  while (day > inMonth) day -= 7
  return Date.UTC(year, month - 1, day, hour, minute)
}

/**
 * Which part of the year a moment is in, by the two changeover rules of a time zone:
 * 0 no rules, 1 standard time, 2 daylight saving time, 3 the hour that the clock shows twice.
 * `local` says whether `ms` is the wall clock or UTC; `bias`, `stdBias` and `dayBias` are in minutes (UTC = local + bias).
 */
function tzPart(ms: number, local: boolean, bias: number, stdBias: number, dayBias: number, std: number[], day: number[]): number {
  if (!std[0] || !day[0]) return 0
  const year = new Date(ms).getUTCFullYear()
  const shift = (stdBias - dayBias) * 60000                    // how far the clock moves: usually an hour
  // the clock goes forward when standard time reaches the daylight rule, and back when daylight time reaches the standard rule
  let toDay = ruleMs(year, day[0], day[1], day[2], day[3], day[4]), toStd = ruleMs(year, std[0], std[1], std[2], std[3], std[4])
  if (!local) { toDay += (bias + stdBias) * 60000; toStd += (bias + dayBias) * 60000 }
  const north = day[0] < std[0]
  const inDay = north ? ms >= toDay && ms < toStd : ms >= toDay || ms < toStd
  if (local && ms >= toStd - shift && ms < toStd) return 3
  return inDay ? 2 : 1
}

function datePart(ms: number, part: number): number {
  const d = new Date(Number.isFinite(ms) ? ms : 0)
  switch (part) {
    case 0: return d.getUTCFullYear()
    case 1: return d.getUTCMonth() + 1
    case 2: return d.getUTCDate()
    case 3: return d.getUTCHours()
    case 4: return d.getUTCMinutes()
    case 5: return d.getUTCSeconds()
    case 6: return d.getUTCMilliseconds()
    case 7: return d.getUTCDay()            // 0 = Sunday
    case 8: {                               // the ISO 8601 calendar week
      const thursday = new Date(d.getTime())
      thursday.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7))
      const jan1 = Date.UTC(thursday.getUTCFullYear(), 0, 1)
      return Math.ceil(((thursday.getTime() - jan1) / 86400000 + 1) / 7)
    }
    default: return 0
  }
}

// ───────── FB_FormatString ─────────

const ARG = { BYTE: 1, WORD: 2, DWORD: 3, REAL: 4, LREAL: 5, SINT: 6, INT: 7, DINT: 8, USINT: 9, UINT: 10, UDINT: 11, STRING: 12, BOOL: 13, BIGTYPE: 14, ULARGE: 15, UHUGE: 16, LARGE: 17, HUGE: 18, LWORD: 19 }
const ARG_BITS: Record<number, number> = { 1: 8, 2: 16, 3: 32, 6: 8, 7: 16, 8: 32, 9: 8, 10: 16, 11: 32, 13: 8, 15: 64, 17: 64, 19: 64 }
/** FB_FormatString's error numbers. The number of the argument at fault is added to each. */
const FMT = { OK: 0, TYPE: 0x800, ARGTYPE: 0x1000, MISSING: 0x4000, OVERFLOW: 0x8000 }

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer)

/** Formatting with FB_FormatString's documented rules: %[flags][width][.precision]type. */
export function formatString(fmt: string, args: Obj[]): { out: string; err: number } {
  let next = 0, err: number = FMT.OK
  const re = /%([-+ #0]*)(\d+|\*)?(?:\.(\d+|\*))?([a-zA-Z%])/g
  const out = fmt.replace(re, (_whole: string, flags: string, width: string | undefined, prec: string | undefined, type: string) => {
    if (err) return ''
    if (type === '%') return '%'
    const take = (): Obj | null => { const a = args[next++]; return a && a.etype ? a : null }
    const star = (): number => { const a = take(); if (!a) { err = FMT.MISSING + next; return 0 } return Math.trunc(Number(a.__n) || 0) }
    const w = width === '*' ? star() : width ? +width : 0
    const p = prec === '*' ? star() : prec !== undefined ? +prec : -1
    const a = take()
    if (!a) { err = FMT.MISSING + next; return '' }
    const kind: number = a.etype
    const isReal = kind === ARG.REAL || kind === ARG.LREAL
    const isStr = kind === ARG.STRING
    const num = Number(a.__n) || 0
    const wrong = () => { err = FMT.ARGTYPE + next; return '' }
    let body = '', sign = ''
    switch (type.toLowerCase()) {
      case 's':
        if (!isStr) return wrong()
        body = String(a.__s ?? '')
        if (p >= 0) body = body.slice(0, p)
        break
      case 'c':
        if (kind !== ARG.BYTE && kind !== ARG.USINT) return wrong()
        body = String.fromCharCode(num & 0xff)
        break
      case 'd': {
        if (isReal || isStr) return wrong()
        const v = Math.trunc(num)
        sign = v < 0 ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : ''
        body = String(Math.abs(v)).padStart(p >= 0 ? p : 1, '0')
        break
      }
      case 'u': case 'b': case 'o': case 'x': {
        if (isStr || kind === ARG.LREAL || (kind === ARG.REAL && type.toLowerCase() === 'u')) return wrong()
        const radix = type === 'b' || type === 'B' ? 2 : type === 'o' || type === 'O' ? 8 : type === 'u' || type === 'U' ? 10 : 16
        let bits: bigint
        if (kind === ARG.REAL) { f32[0] = num; bits = BigInt(u32[0]) }      // a REAL shows its raw bits
        else bits = unsigned(num, ARG_BITS[kind] ?? 32)
        body = bits.toString(radix)
        if (type === 'X') body = body.toUpperCase()
        body = body.padStart(p >= 0 ? p : 1, '0')
        if (flags.includes('#')) body = (radix === 2 ? '2#' : radix === 8 ? '8#' : radix === 16 ? '16#' : '') + body
        break
      }
      case 'f': {
        if (!isReal) return wrong()
        if (!Number.isFinite(num)) { body = Number.isNaN(num) ? '#QNAN' : num > 0 ? '#INF' : '-#INF'; break }
        sign = num < 0 ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : ''
        body = Math.abs(num).toFixed(p >= 0 ? Math.min(p, 60) : 6)
        break
      }
      default:      // e and E are reserved in the original and not implemented there either
        err = FMT.TYPE + next
        return ''
    }
    const text = sign + body
    if (text.length >= w) return text
    if (flags.includes('-')) return text.padEnd(w, ' ')
    if (flags.includes('0')) return sign + body.padStart(w - sign.length, '0')
    return text.padStart(w, ' ')
  })
  if (!err && out.length > 255) err = FMT.OVERFLOW
  return { out: err ? '' : out, err }
}

// ───────── FB_StringRingBuffer ─────────
// Each function block instance has its own queue. An entry costs its length plus one
// byte for the end of the string and four for its size, as in the buffer it stands in for.

interface Ring { items: string[]; bytes: number; last: string }
const ring = (fr: Frame): Ring => native(fr.self, () => ({ items: [], bytes: 0, last: '' }))
const cost = (s: string) => s.length + 5
interface MemRing { items: number[][]; bytes: number }

// ───────── the functions ─────────

export const NATIVES: Record<string, NativeDef> = {
  byte_to_hexstr: radixStr('BYTE_TO_HEXSTR', 8, 16, true), word_to_hexstr: radixStr('WORD_TO_HEXSTR', 16, 16, true),
  dword_to_hexstr: radixStr('DWORD_TO_HEXSTR', 32, 16, true), lword_to_hexstr: radixStr('LWORD_TO_HEXSTR', 64, 16, true),
  byte_to_decstr: radixStr('BYTE_TO_DECSTR', 8, 10, false), word_to_decstr: radixStr('WORD_TO_DECSTR', 16, 10, false),
  dword_to_decstr: radixStr('DWORD_TO_DECSTR', 32, 10, false), lword_to_decstr: radixStr('LWORD_TO_DECSTR', 64, 10, false),
  byte_to_binstr: radixStr('BYTE_TO_BINSTR', 8, 2, false), word_to_binstr: radixStr('WORD_TO_BINSTR', 16, 2, false),
  dword_to_binstr: radixStr('DWORD_TO_BINSTR', 32, 2, false), lword_to_binstr: radixStr('LWORD_TO_BINSTR', 64, 2, false),
  byte_to_octstr: radixStr('BYTE_TO_OCTSTR', 8, 8, false), word_to_octstr: radixStr('WORD_TO_OCTSTR', 16, 8, false),
  dword_to_octstr: radixStr('DWORD_TO_OCTSTR', 32, 8, false), lword_to_octstr: radixStr('LWORD_TO_OCTSTR', 64, 8, false),

  // Memory. Here a pointer names a variable or a place in an array, and these work on the bytes
  // those would have in a controller. Reaching past the end stops the program instead of
  // touching whatever lies next to it.
  memcpy: fn('MEMCPY', ['destaddr', 'srcaddr', 'n'], 'ppi', T.UDINT, (_fr, c, dest: any, src: any, n: number) => {
    writeAt(dest, readAt(src, n, m => c.fault('MEMCPY: ' + m)), m => c.fault('MEMCPY: ' + m))
    return Math.max(0, n)
  }),
  memmove: fn('MEMMOVE', ['destaddr', 'srcaddr', 'n'], 'ppi', T.UDINT, (_fr, c, dest: any, src: any, n: number) => {
    writeAt(dest, readAt(src, n, m => c.fault('MEMMOVE: ' + m)), m => c.fault('MEMMOVE: ' + m))
    return Math.max(0, n)
  }),
  memset: fn('MEMSET', ['destaddr', 'fillbyte', 'n'], 'pii', T.UDINT, (_fr, c, dest: any, fill: number, n: number) => {
    if (n > 0) writeAt(dest, new Array<number>(n).fill(fill & 0xff), m => c.fault('MEMSET: ' + m))
    return Math.max(0, n)
  }),
  memcmp: fn('MEMCMP', ['pbuf1', 'pbuf2', 'n'], 'ppi', T.DINT, (_fr, c, p1: any, p2: any, n: number) => {
    const a = readAt(p1, n, m => c.fault('MEMCMP: ' + m)), b = readAt(p2, n, m => c.fault('MEMCMP: ' + m))
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
    return 0
  }),

  // the bytes at a pointer as hexadecimal text: '34 12 CF BE'. At most 85 bytes; a dot marks that there were more.
  data_to_hexstr: fn('DATA_TO_HEXSTR', ['pdata', 'cbdata', 'blocase'], 'pib', STR255, (_fr, c, p: any, n: number, lo: boolean) => {
    if (!(p instanceof Ref) || n <= 0) return ''
    const bytes = readAt(p, Math.min(n, 85), m => c.fault('DATA_TO_HEXSTR: ' + m))
    const text = bytes.map(b => b.toString(16).padStart(2, '0')).join(' ')
    return (lo ? text : text.toUpperCase()) + (n > 85 ? '.' : '')
  }, 2),
  // copies a string through pointers; FALSE when it had to be cut to fit
  strncpy: fn('STRNCPY', ['pdst', 'psrc', 'ndstsize'], 'ppi', T.BOOL, (_fr, _c, dst: any, src: any, size: number) => {
    if (!(dst instanceof Ref) || !(src instanceof Ref) || typeof src.v !== 'string' || typeof dst.v !== 'string' || size < 1) return false
    const text = src.v as string
    dst.v = text.slice(0, size - 1)
    return text.length < size
  }),

  // FB_MemRingBuffer: a queue of byte blocks. An entry costs its length plus four bytes for its size.
  __fs_mrb_put: fn('__FS_MRB_PUT', ['p', 'n', 'cb'], 'pii', T.BOOL, (fr, c, p: any, n: number, cb: number) => {
    const r = native<MemRing>(fr.self, () => ({ items: [], bytes: 0 }))
    if (!(p instanceof Ref) || n < 1 || r.bytes + n + 4 > cb) return false
    r.items.push(readAt(p, Math.min(n, reach(p)), m => c.fault('FB_MemRingBuffer: ' + m)))
    r.bytes += n + 4
    return true
  }),
  // the oldest entry into the buffer at p: its length, or minus the length (and one) when p has no room for it
  __fs_mrb_head: fn('__FS_MRB_HEAD', ['p', 'n', 'remove'], 'pib', T.LINT, (fr, c, p: any, n: number, remove: boolean) => {
    const r = native<MemRing>(fr.self, () => ({ items: [], bytes: 0 }))
    const head = r.items[0]
    if (!head) return -1
    if (!(p instanceof Ref) || head.length > n || head.length > reach(p)) return -head.length - 1
    writeAt(p, head, m => c.fault('FB_MemRingBuffer: ' + m))
    if (remove) { r.items.shift(); r.bytes -= head.length + 4 }
    return head.length
  }),
  __fs_mrb_count: fn('__FS_MRB_COUNT', [], '', T.UDINT, fr => native<MemRing>(fr.self, () => ({ items: [], bytes: 0 })).items.length),
  __fs_mrb_size: fn('__FS_MRB_SIZE', [], '', T.UDINT, fr => native<MemRing>(fr.self, () => ({ items: [], bytes: 0 })).bytes),

  len2: fn('LEN2', ['pstring'], 'p', T.UDINT, (_fr, _c, p: any) => (p instanceof Ref && typeof p.v === 'string' ? p.v.length : 0)),

  lmod: fn('LMOD', ['lr_value', 'lr_arg'], 'nn', T.LREAL, (_fr, _c, x: number, m: number) => (m === 0 ? 0 : x - m * Math.trunc(x / m))),
  ltrunc: fn('LTRUNC', ['lr_in'], 'n', T.LREAL, (_fr, _c, x: number) => Math.trunc(x)),
  modabs: fn('MODABS', ['lr_val', 'lr_mod'], 'nn', T.LREAL, (_fr, _c, x: number, m: number) => (m === 0 ? 0 : x - m * Math.floor(x / m))),
  modturns: fn('MODTURNS', ['lr_value', 'lr_arg'], 'nn', T.DINT, (_fr, _c, x: number, m: number) => (m === 0 ? 0 : Math.floor(x / m))),

  f_getsystemtime: fn('F_GetSystemTime', [], '', T.ULINT, (_fr, c) => (utcMs(c) + FILETIME_1970) * 10000),
  filetime64_to_dt: fn('FILETIME64_TO_DT', ['filetime'], 'n', T.DT, (_fr, _c, ft: number) => Math.max(0, Math.floor(ft / 1e7 - FILETIME_1970 / 1000))),
  dt_to_filetime64: fn('DT_TO_FILETIME64', ['dtin'], 't', T.ULINT, (_fr, _c, dt: number) => (dt * 1000 + FILETIME_1970) * 10000),
  // the time zone rules of an ST_TimeZoneInformation, given piece by piece
  __fs_tzpart: fn('__FS_TZPART', ['ms', 'local', 'bias', 'stdBias', 'dayBias', 'sm', 'sd', 'sw', 'sh', 'smi', 'dm', 'dd', 'dw', 'dh', 'dmi'], 'nbiiiiiiiiiiiii', T.DINT,
    (_fr, _c, ms: number, local: boolean, bias: number, sb: number, db: number, sm: number, sd: number, sw: number, sh: number, smi: number, dm: number, dd: number, dw: number, dh: number, dmi: number) =>
      tzPart(ms, local, bias, sb, db, [sm, sd, sw, sh, smi], [dm, dd, dw, dh, dmi])),
  // set the simulated PLC's clock (local time, ms since 1970) and its distance from UTC (minutes)
  __fs_setclock: fn('__FS_SETCLOCK', ['localMs'], 'n', T.BOOL, (_fr, c, ms: number) => { c.R.epochMs = ms - c.R.tzMin * 60000 - c.R.timeMs; return true }),
  __fs_settz: fn('__FS_SETTZ', ['minutes'], 'i', T.BOOL, (_fr, c, min: number) => { c.R.tzMin = min; return true }),
  // a WSTRING into a STRING through pointers; a character a STRING cannot hold becomes '?'
  wstring_to_string2: fn('WSTRING_TO_STRING2', ['pdststring', 'psrcwstring', 'ndstsize'], 'ppi', T.BOOL, (_fr, _c, dst: any, src: any, size: number) => {
    if (!(dst instanceof Ref) || !(src instanceof Ref) || typeof src.v !== 'string' || typeof dst.v !== 'string' || size < 1) return false
    const text = [...(src.v as string)].map(ch => (ch.charCodeAt(0) < 256 ? ch : '?')).join('')
    dst.v = text.slice(0, size - 1)
    return text.length < size
  }),
  string_to_wstring2: fn('STRING_TO_WSTRING2', ['pdstwstring', 'psrcstring', 'ndstsize'], 'ppi', T.BOOL, (_fr, _c, dst: any, src: any, size: number) => {
    if (!(dst instanceof Ref) || !(src instanceof Ref) || typeof src.v !== 'string' || typeof dst.v !== 'string' || size < 2) return false
    const text = src.v as string, room = Math.floor(size / 2) - 1
    dst.v = text.slice(0, room)
    return text.length <= room
  }),
  f_getactualdctime64: fn('F_GetActualDcTime64', [], '', T.ULINT, (_fr, c) => Math.max(0, (utcMs(c) - DCTIME_2000) * 1e6)),
  f_getcurdctasktime64: fn('F_GetCurDcTaskTime64', [], '', T.ULINT, (_fr, c) => Math.max(0, (utcMs(c) - DCTIME_2000) * 1e6)),

  // 0: milliseconds since 1970 (UTC), 1: the same in local time, 2: microseconds on the computer that runs FirstScan
  __fs_clock: fn('__FS_CLOCK', ['what'], 'i', T.LREAL, (_fr, c, what: number) => (what === 0 ? utcMs(c) : what === 1 ? localMs(c) : Math.round(performance.now() * 1000))),
  // one part of a moment given in milliseconds since 1970: year, month, day, hour, minute, second, millisecond, day of the week
  __fs_datepart: fn('__FS_DATEPART', ['ms', 'part'], 'ni', T.DINT, (_fr, _c, ms: number, part: number) => datePart(ms, part)),
  __fs_mkms: fn('__FS_MKMS', ['y', 'mo', 'd', 'h', 'mi', 's', 'ms'], 'iiiiiii', T.LREAL,
    (_fr, _c, y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number) => {
      const t = Date.UTC(y, Math.max(0, mo - 1), Math.max(1, d), h, mi, s, ms)
      return Number.isFinite(t) ? t : 0
    }),

  // a moment as 'YYYY-MM-DD-hh:mm:ss.xxx' and back
  __fs_tsstr: fn('__FS_TSSTR', ['ms'], 'n', strType(24), (_fr, _c, ms: number) => {
    const p = (part: number, n: number) => String(datePart(ms, part)).padStart(n, '0')
    return `${p(0, 4)}-${p(1, 2)}-${p(2, 2)}-${p(3, 2)}:${p(4, 2)}:${p(5, 2)}.${p(6, 3)}`
  }),
  __fs_parsets: fn('__FS_PARSETS', ['s'], 's', T.LREAL, (_fr, _c, text: string) => {
    const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})-(\d{1,2}):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?/.exec(text)
    if (!m) return 0
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? +m[7].padEnd(3, '0') : 0)
    return Number.isFinite(t) ? t : 0
  }),

  __fs_format: fn('__FS_FORMAT', ['fmt', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'], 'sxxxxxxxxxx', STR255,
    (_fr, _c, fmt: string, ...args: Obj[]) => formatString(fmt, args).out, 1),
  __fs_formaterr: fn('__FS_FORMATERR', ['fmt', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'], 'sxxxxxxxxxx', T.UDINT,
    (_fr, _c, fmt: string, ...args: Obj[]) => formatString(fmt, args).err, 1),

  __fs_srb_reset: fn('__FS_SRB_RESET', [], '', T.BOOL, fr => { fr.self.__native = undefined; return true }),
  __fs_srb_put: fn('__FS_SRB_PUT', ['s', 'cb', 'overwrite'], 'sib', T.BOOL, (fr, _c, s: string, cb: number, overwrite: boolean) => {
    const r = ring(fr), need = cost(s)
    if (need > cb) return false
    if (r.bytes + need > cb) {
      if (!overwrite) return false
      while (r.items.length && r.bytes + need > cb) r.bytes -= cost(r.items.shift()!)
    }
    r.items.push(s)
    r.bytes += need
    return true
  }),
  __fs_srb_head: fn('__FS_SRB_HEAD', ['remove'], 'b', T.BOOL, (fr, _c, remove: boolean) => {
    const r = ring(fr)
    if (!r.items.length) { r.last = ''; return false }
    r.last = r.items[0]
    if (remove) r.bytes -= cost(r.items.shift()!)
    return true
  }),
  __fs_srb_value: fn('__FS_SRB_VALUE', [], '', STR255, fr => ring(fr).last),
  __fs_srb_count: fn('__FS_SRB_COUNT', [], '', T.UDINT, fr => ring(fr).items.length),
  __fs_srb_size: fn('__FS_SRB_SIZE', [], '', T.UDINT, fr => ring(fr).bytes),
}

export { ARG as ARG_TYPE }
