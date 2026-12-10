// PLC values as bytes, laid out the way TwinCAT 3 lays them out: lowest byte first, every
// member at an offset that is a multiple of its own size (see sizeOf). FirstScan keeps
// values as values, not as memory, so bytes only exist for the moment something asks for
// them: MEMCPY and its relatives, a payload sent over MQTT or a socket.
//
// A pointer here is a Ref: "this variable" or "this element of that array". Memory can be
// read and written through it as far as the variable or the array reaches. Going further
// stops the program with a message, where a controller would quietly read or overwrite
// whatever lies next to it.

import { Ref, T, VIEW, alignOf, sizeOf, wrapFor, type Type } from './types'

type Fail = (msg: string) => never

function putInt(buf: number[], off: number, bits: number, v: any) {
  const n = Math.trunc(Number(v) || 0)
  if (bits <= 32) { const x = n >>> 0; for (let i = 0; i < bits / 8; i++) buf[off + i] = (x >>> (8 * i)) & 0xff; return }
  let x = BigInt.asUintN(64, BigInt(n))
  for (let i = 0; i < 8; i++) { buf[off + i] = Number(x & 0xffn); x >>= 8n }
}
function getInt(buf: number[], off: number, bits: number, signed: boolean): number {
  if (bits <= 32) {
    let x = 0
    for (let i = bits / 8 - 1; i >= 0; i--) x = x * 256 + (buf[off + i] ?? 0)
    return signed && x >= 2 ** (bits - 1) ? x - 2 ** bits : x
  }
  let x = 0n
  for (let i = 0; i < 8; i++) x |= BigInt(buf[off + i] ?? 0) << BigInt(8 * i)
  return Number(signed ? BigInt.asIntN(64, x) : x)
}
const scratch = new DataView(new ArrayBuffer(8))

/** Where each member of a struct or function block starts. */
function offsets(t: Type): { type: Type; key: string; at: number }[] {
  const out: { type: Type; key: string; at: number }[] = []
  if (t.k === 'struct') {
    let o = 0
    for (const f of t.fields) {
      const al = Math.min(t.pack ?? 8, alignOf(f.type))
      if (t.union) { out.push({ type: f.type, key: f.name, at: 0 }); continue }
      o = Math.ceil(o / al) * al
      out.push({ type: f.type, key: f.name, at: o })
      o += sizeOf(f.type)
    }
  } else if (t.k === 'fb') {
    let o = 8
    for (const v of t.pou.allVars) {
      const sz = v.byRef ? 8 : sizeOf(v.type), al = v.byRef ? 8 : Math.max(1, Math.min(8, sz))
      o = Math.ceil(o / al) * al
      if (!v.byRef) out.push({ type: v.type, key: v.key, at: o })
      o += sz
    }
  }
  return out
}

function put(t: Type, v: any, buf: number[], off: number) {
  switch (t.k) {
    case 'bool': buf[off] = v ? 1 : 0; return
    case 'int': putInt(buf, off, t.bits, v); return
    case 'enum': putInt(buf, off, t.base.bits, v); return
    case 'time': putInt(buf, off, t.name === 'LTIME' ? 64 : 32, v); return
    case 'real':
      if (t.bits === 32) scratch.setFloat32(0, Number(v) || 0, true); else scratch.setFloat64(0, Number(v) || 0, true)
      for (let i = 0; i < t.bits / 8; i++) buf[off + i] = scratch.getUint8(i)
      return
    case 'string': {
      const s = String(v ?? ''), w = t.wide ? 2 : 1
      for (let i = 0; i < s.length && i < t.len; i++) { const ch = s.charCodeAt(i); buf[off + i * w] = ch & 0xff; if (t.wide) buf[off + i * w + 1] = ch >> 8 }
      return
    }
    case 'array': { const es = sizeOf(t.elem); for (let i = 0; i < t.size; i++) put(t.elem, v?.[i], buf, off + i * es); return }
    case 'struct': case 'fb': {
      // of a UNION only the first member is written: here its members are separate values
      const members = offsets(t)
      for (const m of t.k === 'struct' && t.union ? members.slice(0, 1) : members) put(m.type, v?.[m.key], buf, off + m.at)
      return
    }
  }
}

function get(t: Type, buf: number[], off: number, cur: any, set: (x: any) => void) {
  switch (t.k) {
    case 'bool': set((buf[off] ?? 0) !== 0); return
    case 'int': set(wrapFor(t)(getInt(buf, off, t.bits, t.signed))); return
    case 'enum': set(getInt(buf, off, t.base.bits, t.base.signed)); return
    case 'time': set(getInt(buf, off, t.name === 'LTIME' ? 64 : 32, false)); return
    case 'real':
      for (let i = 0; i < t.bits / 8; i++) scratch.setUint8(i, buf[off + i] ?? 0)
      set(t.bits === 32 ? scratch.getFloat32(0, true) : scratch.getFloat64(0, true))
      return
    case 'string': {
      let s = ''
      const w = t.wide ? 2 : 1
      for (let i = 0; i < t.len; i++) { const ch = (buf[off + i * w] ?? 0) | (t.wide ? (buf[off + i * w + 1] ?? 0) << 8 : 0); if (ch === 0) break; s += String.fromCharCode(ch) }
      set(s)
      return
    }
    case 'array': {
      if (!Array.isArray(cur)) return
      const es = sizeOf(t.elem)
      for (let i = 0; i < t.size; i++) get(t.elem, buf, off + i * es, cur[i], x => { cur[i] = x })
      return
    }
    case 'struct': case 'fb':
      if (cur) for (const m of offsets(t)) get(m.type, buf, off + m.at, cur[m.key], x => { cur[m.key] = x })
      return
  }
}

/** A value as bytes. */
export function toBytes(t: Type, v: any): number[] {
  const buf = new Array<number>(sizeOf(t)).fill(0)
  put(t, v, buf, 0)
  return buf
}

/** Bytes back into a value. Structs and arrays are filled in place, a plain value goes to `set`. */
export function fromBytes(t: Type, bytes: number[], cur: any, set: (x: any) => void) { get(t, bytes, 0, cur, set) }

/** What a pointer points to: the type, and for a pointer into an array, the array and the place in it. */
function target(p: Ref): { type: Type | undefined; array?: any[]; index?: number } {
  if (Array.isArray(p.o) && typeof p.k === 'number') return { type: p.t, array: p.o, index: p.k }
  return { type: p.v?.$t ?? p.t }
}

/** How many bytes can be reached through a pointer. */
// ───────── a pointer into the middle of a variable ─────────
// pByte := ADR(sText) + 3 points at the fourth byte of the string. Such a pointer holds on to
// the variable and counts bytes into it; what it reads and writes are bytes of that variable.

interface View { base: Ref; offset: number }
const viewOf = (p: Ref): View | undefined => p.o[VIEW]

function view(base: Ref, offset: number, type: Type, fail: Fail): Ref {
  const size = sizeOf(type)
  const holder = {
    [VIEW]: { base, offset } as View,
    get v(): any {
      const all = toBytes(base.t!, base.v)
      if (offset < 0 || offset + size > all.length) return fail(`The pointer is ${offset} bytes into a variable of ${all.length} bytes: there are no ${size} bytes to read there`)
      let out: any
      fromBytes(type, all.slice(offset, offset + size), undefined, x => { out = x })
      return out
    },
    set v(x: any) {
      const all = toBytes(base.t!, base.v)
      if (offset < 0 || offset + size > all.length) { fail(`The pointer is ${offset} bytes into a variable of ${all.length} bytes: there is no room for ${size} bytes there`); return }
      const part = toBytes(type, x)
      for (let i = 0; i < size; i++) all[offset + i] = part[i]
      fromBytes(base.t!, all, base.v, y => { base.v = y })
    },
  }
  return new Ref(holder, 'v', type)
}

const plain = (t: Type) => t.k === 'bool' || t.k === 'int' || t.k === 'real' || t.k === 'time' || t.k === 'enum'

export function reach(p: any): number {
  if (!(p instanceof Ref)) return 0
  const w = viewOf(p)
  if (w) return Math.max(0, sizeOf(w.base.t!) - w.offset)
  const t = target(p)
  if (t.array) return t.type ? Math.max(0, t.array.length - t.index!) * sizeOf(t.type) : Math.max(0, t.array.length - t.index!)
  if (t.type) return sizeOf(t.type)
  return typeof p.v === 'string' ? p.v.length + 1 : Array.isArray(p.v) ? p.v.length : 0
}

/** The n bytes at a pointer. */
export function readAt(p: any, n: number, fail: Fail): number[] {
  if (n <= 0) return []
  if (!(p instanceof Ref)) return fail(`${n} bytes were to be read through a pointer that is 0`)
  const have = reach(p)
  if (n > have) return fail(`${n} bytes were to be read, but what the pointer points to has only ${have}`)
  const w = viewOf(p)
  if (w) return toBytes(w.base.t!, w.base.v).slice(w.offset, w.offset + n)
  const t = target(p)
  if (t.array) {
    if (!t.type) return t.array.slice(t.index!, t.index! + n).map(x => Number(x) & 0xff)
    const out: number[] = []
    for (let i = t.index!; out.length < n; i++) out.push(...toBytes(t.type, t.array[i]))
    return out.slice(0, n)
  }
  if (t.type) return toBytes(t.type, p.v).slice(0, n)
  if (typeof p.v === 'string') return Array.from({ length: n }, (_, i) => (i < p.v.length ? p.v.charCodeAt(i) & 0xff : 0))
  return (p.v as any[]).slice(0, n).map(x => Number(x) & 0xff)
}

/** Writes bytes where a pointer points, leaving alone what lies behind them. */
export function writeAt(p: any, bytes: number[], fail: Fail): void {
  const n = bytes.length
  if (n === 0) return
  if (!(p instanceof Ref)) return fail(`${n} bytes were to be written through a pointer that is 0`)
  const have = reach(p)
  if (n > have) return fail(`${n} bytes were to be written, but what the pointer points to has room for only ${have}`)
  const w = viewOf(p)
  if (w) {
    const all = toBytes(w.base.t!, w.base.v)
    for (let i = 0; i < n; i++) all[w.offset + i] = bytes[i]
    fromBytes(w.base.t!, all, w.base.v, y => { w.base.v = y })
    return
  }
  const t = target(p)
  if (t.array && t.type) {
    const es = sizeOf(t.type), arr = t.array
    for (let i = 0; i * es < n; i++) {
      const at = t.index! + i, part = bytes.slice(i * es, (i + 1) * es)
      // a last element that is only partly covered keeps its other bytes
      const whole = part.length === es ? part : [...part, ...toBytes(t.type, arr[at]).slice(part.length)]
      fromBytes(t.type, whole, arr[at], x => { arr[at] = x })
    }
    return
  }
  if (t.type) {
    const whole = n === have ? bytes : [...bytes, ...toBytes(t.type, p.v).slice(n)]
    fromBytes(t.type, whole, p.v, x => { p.v = x })
    return
  }
  if (typeof p.v === 'string') { const end = bytes.indexOf(0); p.v = String.fromCharCode(...(end < 0 ? bytes : bytes.slice(0, end))); return }
  for (let i = 0; i < n; i++) (p.v as any[])[i] = bytes[i]
}

/** Moves a pointer by a number of bytes: from element to element of an array, or byte by byte through one variable. */
export function stepPointer(p: any, bytes: number, fail: Fail): Ref | null {
  if (bytes === 0) return p
  if (!(p instanceof Ref)) return fail('A pointer that is 0 was moved. Give it an address with ADR(…) first')
  const w = viewOf(p)
  if (w) {
    const to = w.offset + bytes, size = sizeOf(w.base.t!)
    if (to < 0 || to > size) return fail(`The pointer was moved to byte ${to} of a variable that has ${size} bytes`)
    return to === 0 ? w.base : view(w.base, to, p.t ?? T.BYTE, fail)
  }
  let array: any[], index: number, elem: Type | undefined
  if (Array.isArray(p.o) && typeof p.k === 'number') { array = p.o; index = p.k; elem = p.t }
  else if (Array.isArray(p.v)) { array = p.v; index = 0; elem = p.t?.k === 'array' ? p.t.elem : undefined }
  else if (p.t && (p.t.k === 'string' || p.t.k === 'struct' || plain(p.t))) {
    // into the bytes of a single variable: a string, a structure, a number
    const size = sizeOf(p.t)
    if (bytes < 0 || bytes > size) return fail(`The pointer was moved ${bytes} bytes from the start of a variable that has ${size} bytes`)
    return view(p, bytes, T.BYTE, fail)
  }
  else return fail('This pointer points to a function block or an interface. FirstScan can only move a pointer inside an array, a structure, a string or a number')
  const es = elem ? sizeOf(elem) : 1
  if (bytes % es !== 0) return fail(`A pointer into an array of ${es}-byte elements was moved by ${bytes} bytes. FirstScan can only point at whole elements`)
  return new Ref(array, index + bytes / es, elem)
}

const sameType = (a: Type, b: Type) => a === b || (a.k === 'struct' && b.k === 'struct' && a.name === b.name && a.file === b.file)

/**
 * The member that lies `offset` bytes into a variable and has the wanted type: the first structure
 * inside a larger one, the third of several that lie one after the other. It is the member itself,
 * so what is written through the pointer lands in it.
 */
function inside(base: Ref, offset: number, wanted: Type): Ref | undefined {
  let o: any = base.o, k: any = base.k, t = base.t
  for (let depth = 0; t && depth < 64; depth++) {
    if (offset === 0 && sameType(t, wanted)) return new Ref(o, k, t)
    const value = o?.[k]
    if (value === null || typeof value !== 'object') return undefined
    if (t.k === 'struct') {
      if (t.union) return undefined
      const f = offsets(t).find(x => offset >= x.at && offset < x.at + sizeOf(x.type))
      if (!f) return undefined
      o = value; k = f.key; t = f.type; offset -= f.at
    } else if (t.k === 'array' && Array.isArray(value)) {
      const es = sizeOf(t.elem)
      const i = Math.floor(offset / es)
      if (es <= 0 || i >= value.length) return undefined
      o = value; k = i; t = t.elem; offset -= i * es
    } else return undefined
  }
  return undefined
}

/** For p^ and p[i]: the place a pointer names, when the pointer is to an array but is used as one to its elements. */
export function elementRef(p: Ref, wanted: Type, fail: Fail): Ref {
  // a pointer into the middle of a variable reads what the pointer is declared for
  const w = viewOf(p)
  if (w) {
    if (plain(wanted)) return p.t !== wanted ? view(w.base, w.offset, wanted, fail) : p
    if (wanted.k === 'struct') return inside(w.base, w.offset, wanted) ?? view(w.base, w.offset, wanted, fail)
    return p
  }
  // a pointer to a structure that is used as a pointer to the structure it begins with
  if (wanted.k === 'struct' && p.t?.k === 'struct' && !sameType(p.t, wanted) && !Array.isArray(p.v)) {
    const part = inside(p, 0, wanted)
    if (part) return part
  }
  if (Array.isArray(p.o) && typeof p.k === 'number') {
    if (p.k < 0 || p.k >= p.o.length) return fail(`The pointer points outside its array: element ${p.k} of ${p.o.length}`)
    return p
  }
  if (wanted.k !== 'array' && Array.isArray(p.v)) return p.v.length ? new Ref(p.v, 0, p.t?.k === 'array' ? p.t.elem : wanted) : fail('The pointer points to an empty array')
  // POINTER TO BYTE := ADR(sText): p^ is the first byte of the string, not the string
  if (p.t && plain(wanted) && (p.t.k === 'string' || p.t.k === 'struct' || (plain(p.t) && sizeOf(p.t) !== sizeOf(wanted)))) {
    if (sizeOf(wanted) > sizeOf(p.t)) return fail(`A pointer to ${sizeOf(wanted)} bytes points at a variable that has only ${sizeOf(p.t)}`)
    return view(p, 0, wanted, fail)
  }
  return p
}

// ───────── a pointer as a number ─────────
// Programs keep ADR(x) in a ULINT to tell two things apart, or to see whether two pointers mean
// the same place. FirstScan has no memory addresses, so it hands out numbers: the same place
// always gets the same number, two places never the same one. They are not real addresses, and
// a number cannot be turned back into a pointer.

const homes = new WeakMap<object, number>()
const members = new WeakMap<object, Map<string, number>>()
let nextHome = 0x10000000
const SPACING = 0x1000000

function home(o: object): number {
  let n = homes.get(o)
  if (n === undefined) { n = nextHome; nextHome += SPACING; homes.set(o, n) }
  return n
}

export function addressOf(p: unknown): number {
  // an interface variable holds the function block itself
  if (p && typeof p === 'object' && !(p instanceof Ref)) return home(p)
  if (!(p instanceof Ref)) return 0
  const w = viewOf(p)
  if (w) return addressOf(w.base) + w.offset
  const x = p.o[p.k]
  // a structure, an array or a function block is one thing wherever a pointer to it was taken
  if (x && typeof x === 'object' && !(x instanceof Ref)) return home(x)
  if (typeof p.k === 'number') return home(p.o) + p.k * (p.t ? sizeOf(p.t) : 1)
  let m = members.get(p.o)
  if (!m) members.set(p.o, m = new Map())
  let off = m.get(p.k)
  if (off === undefined) { off = m.size * 16; m.set(p.k, off) }
  return home(p.o) + off
}
