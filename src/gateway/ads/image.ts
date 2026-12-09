// The memory image of a simulated PLC as ADS sees it: every variable gets an
// address (index group 0x4040 plus an offset), a byte layout and a place in the
// symbol and data-type tables, the way a TwinCAT runtime publishes them.

import type { Plc, Sym } from '../../engine/plc'
import { Ref, type Type } from '../../engine/types'
import { ADST, IG, Writer } from './protocol'

export interface Node { path: string; offset: number; size: number; type: Type; comment: string; top: boolean }
interface Leaf { offset: number; size: number; type: Type; get: () => any; set?: (v: any) => void }
interface Member { name: string; type: Type; offset: number; comment: string }
interface Layout { size: number; align: number; members: Member[] }

const POINTER: Type = { k: 'pointer', to: { k: 'void' } }

/** The name TwinCAT gives a type in its tables. */
export function adsTypeName(t: Type): string {
  switch (t.k) {
    case 'bool': return 'BOOL'
    case 'int': case 'real': return t.name
    case 'time': return t.name === 'DT' ? 'DATE_AND_TIME' : t.name === 'TOD' ? 'TIME_OF_DAY' : t.name
    case 'string': return `${t.wide ? 'WSTRING' : 'STRING'}(${t.len})`
    case 'enum': return t.name ? t.raw : t.base.name
    case 'struct': case 'fb': case 'itf': return t.raw
    case 'array': return `ARRAY [${t.dims.map(d => `${d.lo}..${d.hi}`).join(',')}] OF ${adsTypeName(t.elem)}`
    case 'pointer': return `POINTER TO ${t.to.k === 'void' ? 'BYTE' : adsTypeName(t.to)}`
    case 'ref': return `REFERENCE TO ${adsTypeName(t.to)}`
    default: return 'BYTE'
  }
}

export function adsDataType(t: Type): number {
  switch (t.k) {
    case 'bool': return ADST.Bit
    case 'int': return t.bits === 8 ? (t.signed ? ADST.Int8 : ADST.UInt8) : t.bits === 16 ? (t.signed ? ADST.Int16 : ADST.UInt16) : t.bits === 32 ? (t.signed ? ADST.Int32 : ADST.UInt32) : t.signed ? ADST.Int64 : ADST.UInt64
    case 'real': return t.bits === 32 ? ADST.Real32 : ADST.Real64
    case 'time': return t.name === 'LTIME' ? ADST.UInt64 : ADST.UInt32
    case 'string': return t.wide ? ADST.WString : ADST.String
    case 'enum': return adsDataType(t.base)
    case 'struct': case 'fb': case 'array': return ADST.BigType
    default: return ADST.UInt64
  }
}

const isBase = (t: Type) => t.k === 'bool' || t.k === 'int' || t.k === 'real' || t.k === 'time' || t.k === 'string'

export class PlcImage {
  /** Every addressable thing by lower-case path: variables, members, array elements. */
  nodes = new Map<string, Node>()
  top: Node[] = []
  private leaves: Leaf[] = []
  private layouts = new Map<Type, Layout>()
  private types = new Map<string, Type>()
  size = 0

  constructor(plc: Plc) {
    let offset = 0
    for (const root of plc.symbols()) {
      for (const s of root.children!()) {
        const type = s.type.k === 'ref' ? POINTER : s.type
        const { size, align } = this.layout(type)
        offset = Math.ceil(offset / align) * align
        this.place(s, type, s.path, offset, true)
        offset += size
      }
    }
    this.size = offset
    this.leaves.sort((a, b) => a.offset - b.offset)
  }

  /** Size, alignment and members of a type. Members follow natural alignment, as in TwinCAT 3. */
  layout(t: Type): Layout {
    let l = this.layouts.get(t)
    if (l) return l
    switch (t.k) {
      case 'bool': l = { size: 1, align: 1, members: [] }; break
      case 'int': case 'real': l = { size: t.bits / 8, align: t.bits / 8, members: [] }; break
      case 'time': { const n = t.name === 'LTIME' ? 8 : 4; l = { size: n, align: n, members: [] }; break }
      case 'string': l = t.wide ? { size: (t.len + 1) * 2, align: 2, members: [] } : { size: t.len + 1, align: 1, members: [] }; break
      case 'enum': l = this.layout(t.base); break
      case 'array': { const e = this.layout(t.elem); l = { size: e.size * t.size, align: e.align, members: [] }; break }
      case 'struct': case 'fb': {
        const list = t.k === 'struct'
          ? t.fields.map(f => ({ name: f.raw, type: f.type, comment: f.decl.comment ?? '' }))
          : t.pou.allVars.filter(v => !v.hidden).map(v => ({ name: v.raw, type: v.byRef ? POINTER : v.type, comment: v.decl.comment ?? '' }))
        const members: Member[] = []
        // a function block starts with a pointer to its code table
        let off = t.k === 'fb' ? 8 : 0, align = t.k === 'fb' ? 8 : 1
        this.layouts.set(t, { size: 0, align, members }) // stops endless recursion on self-reference through pointers
        for (const m of list) {
          const ml = this.layout(m.type)
          off = Math.ceil(off / ml.align) * ml.align
          members.push({ ...m, offset: off })
          off += ml.size
          align = Math.max(align, ml.align)
        }
        l = { size: Math.max(1, Math.ceil(off / align) * align), align, members }
        break
      }
      default: l = { size: 8, align: 8, members: [] }
    }
    this.layouts.set(t, l)
    if (!isBase(t)) this.types.set(adsTypeName(t).toLowerCase(), t)
    return l
  }

  private place(s: Sym, type: Type, path: string, offset: number, top: boolean) {
    const l = this.layout(type)
    const node: Node = { path, offset, size: l.size, type, comment: s.comment ?? '', top }
    this.nodes.set(path.toLowerCase(), node)
    if (top) this.top.push(node)
    if (type.k === 'struct' || type.k === 'fb') {
      const kids = new Map((s.children?.() ?? []).map(c => [c.name.toLowerCase(), c]))
      for (const m of l.members) {
        const c = kids.get(m.name.toLowerCase())
        if (c) this.place(c, m.type, `${path}.${m.name}`, offset + m.offset, false)
      }
    } else if (type.k === 'array') {
      const e = this.layout(type.elem)
      const kids = s.children?.() ?? []
      kids.forEach((c, i) => this.place(c, type.elem, `${path}${c.name.replace(/\s/g, '')}`, offset + i * e.size, false))
    } else {
      this.leaves.push({ offset, size: l.size, type, get: s.get, set: s.constant ? undefined : s.set })
    }
  }

  // ───────── values as bytes ─────────
  private encode(t: Type, v: any, out: Uint8Array) {
    const d = new DataView(out.buffer, out.byteOffset, out.byteLength)
    switch (t.k) {
      case 'bool': out[0] = v ? 1 : 0; break
      case 'enum': this.encode(t.base, v, out); break
      case 'int': {
        const n = Number(v) || 0
        if (t.bits === 8) d.setUint8(0, n & 0xff)
        else if (t.bits === 16) d.setUint16(0, n & 0xffff, true)
        else if (t.bits === 32) d.setUint32(0, n >>> 0, true)
        else if (t.signed) d.setBigInt64(0, BigInt(Math.trunc(n)), true)
        else d.setBigUint64(0, BigInt.asUintN(64, BigInt(Math.trunc(n))), true)
        break
      }
      case 'real': if (t.bits === 32) d.setFloat32(0, Number(v) || 0, true); else d.setFloat64(0, Number(v) || 0, true); break
      case 'time': if (t.name === 'LTIME') d.setBigUint64(0, BigInt.asUintN(64, BigInt(Math.trunc(Number(v) || 0))), true); else d.setUint32(0, (Number(v) || 0) >>> 0, true); break
      case 'string': {
        const s = String(v ?? '')
        if (t.wide) for (let i = 0; i < s.length && i < t.len; i++) d.setUint16(i * 2, s.charCodeAt(i), true)
        else for (let i = 0; i < s.length && i < t.len; i++) out[i] = s.charCodeAt(i) & 0xff
        break
      }
      default: out[0] = v instanceof Ref || (v && typeof v === 'object') ? 1 : 0 // pointers and interfaces: only "set or not"
    }
  }
  private decode(t: Type, b: Uint8Array): any {
    const d = new DataView(b.buffer, b.byteOffset, b.byteLength)
    switch (t.k) {
      case 'bool': return b[0] !== 0
      case 'enum': return this.decode(t.base, b)
      case 'int':
        if (t.bits === 8) return t.signed ? d.getInt8(0) : d.getUint8(0)
        if (t.bits === 16) return t.signed ? d.getInt16(0, true) : d.getUint16(0, true)
        if (t.bits === 32) return t.signed ? d.getInt32(0, true) : d.getUint32(0, true)
        return Number(t.signed ? d.getBigInt64(0, true) : d.getBigUint64(0, true))
      case 'real': return t.bits === 32 ? d.getFloat32(0, true) : d.getFloat64(0, true)
      case 'time': return t.name === 'LTIME' ? Number(d.getBigUint64(0, true)) : d.getUint32(0, true)
      case 'string': {
        let s = ''
        if (t.wide) { for (let i = 0; i < t.len; i++) { const c = d.getUint16(i * 2, true); if (!c) break; s += String.fromCharCode(c) } }
        else for (let i = 0; i < t.len && b[i] !== 0; i++) s += String.fromCharCode(b[i])
        return s
      }
      default: return undefined
    }
  }

  private firstLeaf(offset: number): number {
    let lo = 0, hi = this.leaves.length
    while (lo < hi) { const m = (lo + hi) >> 1; const l = this.leaves[m]; if (l.offset + l.size <= offset) lo = m + 1; else hi = m }
    return lo
  }

  /** The bytes at an address, or null when it lies outside the image. */
  read(offset: number, length: number): Uint8Array | null {
    if (offset < 0 || length < 0 || offset + length > this.size) return null
    const out = new Uint8Array(length)
    for (let i = this.firstLeaf(offset); i < this.leaves.length; i++) {
      const l = this.leaves[i]
      if (l.offset >= offset + length) break
      const tmp = new Uint8Array(l.size)
      let v: any
      try { v = l.get() } catch { v = undefined }
      this.encode(l.type, v, tmp)
      const from = Math.max(offset, l.offset), to = Math.min(offset + length, l.offset + l.size)
      out.set(tmp.subarray(from - l.offset, to - l.offset), from - offset)
    }
    return out
  }

  /** Writes bytes to an address. Returns false when nothing there can be written. */
  write(offset: number, data: Uint8Array): boolean {
    if (offset < 0 || offset + data.length > this.size) return false
    let wrote = false
    for (let i = this.firstLeaf(offset); i < this.leaves.length; i++) {
      const l = this.leaves[i]
      if (l.offset >= offset + data.length) break
      if (!l.set) continue
      const tmp = new Uint8Array(l.size)
      const from = Math.max(offset, l.offset), to = Math.min(offset + data.length, l.offset + l.size)
      if (from > l.offset || to < l.offset + l.size) this.encode(l.type, l.get(), tmp) // a partial write keeps the other bytes
      tmp.set(data.subarray(from - offset, to - offset), from - l.offset)
      const v = this.decode(l.type, tmp)
      if (v !== undefined) { l.set(v); wrote = true }
    }
    return wrote
  }

  find(path: string): Node | undefined { return this.nodes.get(path.trim().replace(/\s/g, '').toLowerCase()) }

  // ───────── the tables ─────────
  /** One entry of the symbol table, with its length in front. */
  symbolEntry(n: Node): Uint8Array {
    const type = adsTypeName(n.type)
    const dims = n.type.k === 'array' ? n.type.dims : []
    const body = new Writer().u32(IG.PlcData).u32(n.offset).u32(n.size).u32(adsDataType(n.type)).u16(0).u16(dims.length)
      .u16(n.path.length).u16(type.length).u16(n.comment.length).cstr(n.path).cstr(type).cstr(n.comment)
    for (const d of dims) body.i32(d.lo).u32(d.hi - d.lo + 1)
    const b = body.done()
    return new Writer().u32(b.length + 4).bytes(b).done()
  }

  private typeBody(name: string, typeName: string, comment: string, size: number, offset: number, t: Type, flags: number, withMembers: boolean): Uint8Array {
    const dims = withMembers && t.k === 'array' ? t.dims : []
    const members = withMembers && (t.k === 'struct' || t.k === 'fb') ? this.layout(t).members : []
    const w = new Writer().u32(1).u32(0).u32(0).u32(size).u32(offset).u32(adsDataType(t)).u32(flags)
      .u16(name.length).u16(typeName.length).u16(comment.length).u16(dims.length).u16(members.length).cstr(name).cstr(typeName).cstr(comment)
    for (const d of dims) w.i32(d.lo).u32(d.hi - d.lo + 1)
    for (const m of members) {
      const sub = this.typeBody(m.name, adsTypeName(m.type), m.comment, this.layout(m.type).size, m.offset, m.type, 2, false)
      w.u32(sub.length + 4).bytes(sub)
    }
    return w.done()
  }

  /** One entry of the data-type table, with its length in front. Base types have none: the client knows them. */
  typeEntry(name: string): Uint8Array | null {
    const t = this.types.get(name.trim().toLowerCase())
    if (!t) return null
    const full = adsTypeName(t)
    // an array names its element type, an enum its base type; a struct stands alone
    const of = t.k === 'array' ? adsTypeName(t.elem) : t.k === 'enum' ? t.base.name : t.k === 'pointer' || t.k === 'ref' || t.k === 'itf' ? 'ULINT' : ''
    const b = this.typeBody(full, of, '', this.layout(t).size, 0, t, 1, true)
    return new Writer().u32(b.length + 4).bytes(b).done()
  }

  private cache: { symbols: Uint8Array; types: Uint8Array; typeCount: number } | null = null
  tables() {
    if (!this.cache) {
      const s = new Writer()
      for (const n of this.top) s.bytes(this.symbolEntry(n))
      const t = new Writer()
      let count = 0
      for (const name of this.types.keys()) { const e = this.typeEntry(name); if (e) { t.bytes(e); count++ } }
      this.cache = { symbols: s.done(), types: t.done(), typeCount: count }
    }
    return this.cache
  }
}
