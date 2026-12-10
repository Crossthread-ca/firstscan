// FirstScan's own version of the JSON blocks in Beckhoff's Tc3_JsonXml library:
// FB_JsonSaxWriter, FB_JsonSaxPrettyWriter, FB_JsonDomParser and FB_JsonReadWriteDataType.
// The methods have the names and parameters Beckhoff documents. No Beckhoff code is used.
//
// The work is done in TypeScript, below; the Structured Text at the end only gives each
// method its documented shape and passes it on. Each function block instance has its own
// document, found through the instance the method runs in.

import type { Compiler } from '../compiler'
import { ELEMENTARY, Ref, T, strType, wrapFor, type Frame, type Obj, type Type } from '../types'
import { fn, native, type NativeDef } from './natives'

// ───────── a JSON value ─────────

export interface JNode { k: 'null' | 'bool' | 'num' | 'str' | 'arr' | 'obj' | 'raw'; v?: any; int?: boolean }
type Members = [string, JNode][]

/** Strict JSON, keeping apart whole numbers and numbers written with a point or an exponent. */
export function parseJson(text: string): JNode | null {
  let i = 0
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++ }
  const fail = (): never => { throw new Error('json') }
  const str = (): string => {
    let out = ''
    i++
    for (;;) {
      if (i >= text.length) fail()
      const ch = text[i++]
      if (ch === '"') return out
      if (ch !== '\\') { out += ch; continue }
      const e = text[i++]
      if (e === 'u') { const h = text.slice(i, i + 4); if (!/^[0-9a-fA-F]{4}$/.test(h)) fail(); out += String.fromCharCode(parseInt(h, 16)); i += 4 }
      else { const m = ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' } as Record<string, string>)[e]; if (m === undefined) fail(); out += m }
    }
  }
  const value = (): JNode => {
    ws()
    const ch = text[i]
    if (ch === '{') {
      i++
      const v: Members = []
      ws()
      if (text[i] === '}') { i++; return { k: 'obj', v } }
      for (;;) {
        ws()
        if (text[i] !== '"') fail()
        const key = str()
        ws()
        if (text[i++] !== ':') fail()
        v.push([key, value()])
        ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === '}') { i++; return { k: 'obj', v } }
        fail()
      }
    }
    if (ch === '[') {
      i++
      const v: JNode[] = []
      ws()
      if (text[i] === ']') { i++; return { k: 'arr', v } }
      for (;;) {
        v.push(value())
        ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === ']') { i++; return { k: 'arr', v } }
        fail()
      }
    }
    if (ch === '"') return { k: 'str', v: str() }
    if (text.startsWith('true', i)) { i += 4; return { k: 'bool', v: true } }
    if (text.startsWith('false', i)) { i += 5; return { k: 'bool', v: false } }
    if (text.startsWith('null', i)) { i += 4; return { k: 'null' } }
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 40))
    if (!m) fail()
    i += m![0].length
    return { k: 'num', v: Number(m![0]), int: !m![2] && !m![3] }
  }
  try {
    const root = value()
    ws()
    return i === text.length ? root : null
  } catch { return null }
}

const quote = (s: string) => '"' + s.replace(/["\\\u0000-\u001f]/g, ch => {
  const short = ({ '"': '\\"', '\\': '\\\\', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' } as Record<string, string>)[ch]
  return short ?? '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()
}) + '"'

/** A floating-point number the way the writer prints it: always with a point, cut after `dp` places. */
export function double(v: number, dp: number): string {
  if (!Number.isFinite(v)) return 'null'
  let s = String(v)
  if (s.includes('e')) return s.replace('e+', 'e')
  if (!s.includes('.')) s += '.0'
  if (dp >= 0) {
    const [whole, frac] = s.split('.')
    s = whole + '.' + (frac.slice(0, dp).replace(/0+$/, '') || '0')
    if (/^-0\.0$/.test(s)) s = '0.0'
  }
  return s
}

interface Style { dp: number; pretty: boolean; indent: string; singleLineArrays: boolean }
const COMPACT: Style = { dp: -1, pretty: false, indent: '', singleLineArrays: false }

export function stringify(n: JNode, style: Style = COMPACT, level = 0): string {
  switch (n.k) {
    case 'null': return 'null'
    case 'bool': return n.v ? 'true' : 'false'
    case 'num': return n.int ? String(Math.trunc(n.v)) : double(n.v, style.dp)
    case 'str': return quote(n.v)
    case 'raw': return n.v
    case 'arr': {
      const items = (n.v as JNode[]).map(x => stringify(x, style, level + 1))
      if (!items.length) return '[]'
      if (!style.pretty) return '[' + items.join(',') + ']'
      if (style.singleLineArrays) return '[' + items.join(', ') + ']'
      const pad = style.indent.repeat(level + 1)
      return '[\n' + items.map(x => pad + x).join(',\n') + '\n' + style.indent.repeat(level) + ']'
    }
    case 'obj': {
      const items = (n.v as Members).map(([key, x]) => quote(key) + (style.pretty ? ': ' : ':') + stringify(x, style, level + 1))
      if (!items.length) return '{}'
      if (!style.pretty) return '{' + items.join(',') + '}'
      const pad = style.indent.repeat(level + 1)
      return '{\n' + items.map(x => pad + x).join(',\n') + '\n' + style.indent.repeat(level) + '}'
    }
  }
}

// ───────── dates, bytes ─────────

const DC_2000 = 946684800000, FT_1970 = 11644473600000
const iso = (ms: number, digits: number, fraction = 0): string => {
  const d = new Date(Number.isFinite(ms) ? ms : 0).toISOString()
  return digits ? d.slice(0, 19) + '.' + String(Math.max(0, Math.trunc(fraction))).padStart(digits, '0').slice(0, digits) : d.slice(0, 19)
}
const dtText = (seconds: number) => iso(seconds * 1000, 0)
const dcText = (ns: number) => iso(DC_2000 + Math.floor(ns / 1e6), 9, ns % 1e9)
const ftText = (ft: number) => iso(Math.floor(ft / 1e4) - FT_1970, 7, ft % 1e7)
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|[+-]\d{2}:?\d{2})?$/
const isoMs = (s: string): number | null => { const m = ISO.exec(s); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null }
const isoFraction = (s: string, digits: number): number => { const m = ISO.exec(s); return m && m[7] ? +m[7].padEnd(digits, '0').slice(0, digits) : 0 }

/** The bytes a pointer points to: the characters of a string, or the elements of an array of numbers. */
export function bytesAt(p: any, n: number): number[] {
  if (!(p instanceof Ref)) return []
  const v = p.v
  if (typeof v === 'string') return Array.from({ length: Math.max(0, n) }, (_, i) => (i < v.length ? v.charCodeAt(i) & 0xff : 0))
  if (Array.isArray(v)) return v.slice(0, Math.max(0, n)).map(x => Number(x) & 0xff)
  if (typeof v === 'number') return [v & 0xff].slice(0, n)
  return []
}
/** Writes bytes where a pointer points. Gives the number written, or -1 when they do not fit. */
export function putBytes(p: any, n: number, bytes: number[]): number {
  if (!(p instanceof Ref) || bytes.length > n) return -1
  const v = p.v
  if (typeof v === 'string') { p.v = String.fromCharCode(...bytes); return bytes.length }
  if (Array.isArray(v)) { if (bytes.length > v.length) return -1; for (let i = 0; i < bytes.length; i++) v[i] = bytes[i]; return bytes.length }
  return -1
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function base64(bytes: number[]): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2]
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)] + (b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]) + (c === undefined ? '=' : B64[c & 63])
  }
  return out
}
function unbase64(s: string): number[] | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) return null
  const out: number[] = []
  for (let i = 0; i < s.length; i += 4) {
    const q = [0, 1, 2, 3].map(k => (s[i + k] === '=' ? 0 : B64.indexOf(s[i + k])))
    out.push((q[0] << 2) | (q[1] >> 4))
    if (s[i + 2] !== '=') out.push(((q[1] & 15) << 4) | (q[2] >> 2))
    if (s[i + 3] !== '=') out.push(((q[2] & 3) << 6) | q[3])
  }
  return out
}
const hex = (bytes: number[]) => bytes.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join('')
const unhex = (s: string): number[] | null => (/^(?:[0-9a-fA-F]{2})*$/.test(s) ? (s.match(/../g) ?? []).map(h => parseInt(h, 16)) : null)

// ───────── PLC values to JSON and back (FB_JsonReadWriteDataType) ─────────

/** A REAL as the shortest number that is still the same REAL. */
function shortReal(v: number): number {
  for (let p = 1; p <= 9; p++) { const x = Number(v.toPrecision(p)); if (Math.fround(x) === v) return x }
  return v
}

export function toNode(t: Type, v: any): JNode {
  switch (t.k) {
    case 'bool': return { k: 'bool', v: !!v }
    case 'int': case 'enum': case 'anyint': return { k: 'num', v: Number(v) || 0, int: true }
    case 'real': return { k: 'num', v: t.bits === 32 ? shortReal(Number(v) || 0) : Number(v) || 0, int: false }
    case 'anyreal': return { k: 'num', v: Number(v) || 0, int: false }
    case 'string': return { k: 'str', v: String(v ?? '') }
    case 'time': return t.name === 'DT' || t.name === 'DATE' ? { k: 'str', v: t.name === 'DT' ? dtText(v) : dtText(v).slice(0, 10) } : { k: 'num', v: Number(v) || 0, int: true }
    case 'array': {
      // a flat list, first index slowest: fold it back into its dimensions
      const fold = (dim: number, at: number, span: number): JNode => {
        const d = t.dims[dim], n = d.hi - d.lo + 1, step = span / n
        const items: JNode[] = []
        for (let i = 0; i < n; i++) items.push(dim === t.dims.length - 1 ? toNode(t.elem, v?.[at + i]) : fold(dim + 1, at + i * step, step))
        return { k: 'arr', v: items }
      }
      return fold(0, 0, t.size)
    }
    case 'struct':
      return { k: 'obj', v: t.fields.filter(f => !f.raw.startsWith('_')).map(f => [f.raw, toNode(f.type, v?.[f.name])] as [string, JNode]) }
    default: return { k: 'null' }
  }
}

/** Puts a JSON value into a PLC variable. `set` writes a plain value; structs and arrays are filled in place. */
function fromNode(t: Type, n: JNode, cur: any, set: (x: any) => void): void {
  switch (t.k) {
    case 'bool': if (n.k === 'bool') set(n.v); else if (n.k === 'num') set(n.v !== 0); return
    case 'int': if (n.k === 'num') set(wrapFor(t)(Math.trunc(n.v))); else if (n.k === 'bool') set(n.v ? 1 : 0); return
    case 'enum': if (n.k === 'num') set(Math.trunc(n.v)); return
    case 'real': if (n.k === 'num') set(t.bits === 32 ? Math.fround(n.v) : n.v); return
    case 'string': if (n.k === 'str') set(n.v.slice(0, t.len)); return
    case 'time':
      if (n.k === 'num') set(Math.max(0, Math.trunc(n.v)))
      else if (n.k === 'str') { const ms = isoMs(n.v.length === 10 ? n.v + 'T00:00:00' : n.v); if (ms !== null) set(Math.floor(ms / 1000)) }
      return
    case 'array': {
      if (n.k !== 'arr' || !Array.isArray(cur)) return
      const fill = (dim: number, at: number, span: number, node: JNode) => {
        if (node.k !== 'arr') return
        const d = t.dims[dim], count = d.hi - d.lo + 1, step = span / count
        for (let i = 0; i < count && i < node.v.length; i++) {
          if (dim === t.dims.length - 1) fromNode(t.elem, node.v[i], cur[at + i], x => { cur[at + i] = x })
          else fill(dim + 1, at + i * step, step, node.v[i])
        }
      }
      fill(0, 0, t.size, n)
      return
    }
    case 'struct': {
      if (n.k !== 'obj' || !cur) return
      for (const [key, child] of n.v as Members) {
        const f = t.fields.find(x => x.raw === key) ?? t.byName.get(key.toLowerCase())
        if (f) fromNode(f.type, child, cur[f.name], x => { cur[f.name] = x })
      }
      return
    }
  }
}

/** The type of what a pointer points to: from the value when it is a struct, from the name otherwise. */
function typeAt(c: Compiler, p: any, name: string): Type | null {
  if (!(p instanceof Ref)) return null
  const key = name.trim().toLowerCase()
  return p.v?.$t ?? p.t ?? c.types.get(key) ?? ELEMENTARY[key] ?? null
}
const structNamed = (c: Compiler, name: string): Type | null => c.types.get(name.trim().toLowerCase()) ?? null

/** {attribute 'Unit' := 'm/s'} on the members of a struct, as one JSON object per member. */
function properties(t: Type, wanted: string): JNode {
  const names = wanted.split('|').map(s => s.trim()).filter(Boolean)
  const out: Members = []
  if (t.k !== 'struct') return { k: 'obj', v: out }
  for (const f of t.fields) {
    const attrs = new Map<string, string>()
    for (const a of f.decl.attrs) { const m = /^attribute\s+'([^']+)'\s*(?::=\s*'([^']*)')?/i.exec(a); if (m) attrs.set(m[1].toLowerCase(), m[2] ?? '') }
    const props: Members = names.filter(n => attrs.has(n.toLowerCase())).map(n => [n, { k: 'str', v: attrs.get(n.toLowerCase()) }])
    if (props.length) out.push([f.raw, { k: 'obj', v: props }])
  }
  return { k: 'obj', v: out }
}

// ───────── the writer ─────────

const E_FAIL = -2147467259          // 16#80004005
interface Writer { out: string; stack: { arr: boolean; n: number }[]; keyed: boolean; style: Style; hr: number }
const writer = (self: Obj): Writer => native(self, () => ({ out: '', stack: [], keyed: false, style: { ...COMPACT }, hr: 0 }))
const lineBreak = (w: Writer, level: number) => { if (w.style.pretty) w.out += '\n' + w.style.indent.repeat(level) }

/** Makes room for a value: the comma and the line break before it. */
function before(w: Writer) {
  const top = w.stack[w.stack.length - 1]
  if (!top) return
  if (top.arr) {
    if (top.n > 0) w.out += w.style.pretty && w.style.singleLineArrays ? ', ' : ','
    if (!w.style.singleLineArrays) lineBreak(w, w.stack.length)
    top.n++
  } else if (!w.keyed) w.hr = E_FAIL            // a value in an object needs a key first
  w.keyed = false
}
function addKey(w: Writer, key: string) {
  const top = w.stack[w.stack.length - 1]
  if (!top || top.arr) { w.hr = E_FAIL; return }
  if (top.n > 0) w.out += ','
  lineBreak(w, w.stack.length)
  w.out += quote(key) + (w.style.pretty ? ': ' : ':')
  top.n++
  w.keyed = true
}
const addValue = (w: Writer, text: string) => { before(w); w.out += text }
const addNode = (w: Writer, n: JNode) => { before(w); w.out += stringify(n, w.style, w.stack.length) }
function open(w: Writer, arr: boolean) { before(w); w.out += arr ? '[' : '{'; w.stack.push({ arr, n: 0 }) }
function close(w: Writer, arr: boolean): number {
  const top = w.stack[w.stack.length - 1]
  if (!top || top.arr !== arr) { w.hr = E_FAIL; return E_FAIL }
  w.stack.pop()
  if (top.n > 0 && !(arr && w.style.singleLineArrays)) lineBreak(w, w.stack.length)
  w.out += arr ? ']' : '}'
  return 0
}
/** Copies text into a STRING variable of any length. Gives the length with the end byte, or 0 when it does not fit. */
function copyOut(p: any, room: number, text: string): number {
  if (!(p instanceof Ref) || typeof p.v !== 'string') return 0
  if (text.length + 1 > room) { p.v = ''; return 0 }
  p.v = text
  return text.length + 1
}

// ───────── the parser ─────────

interface Dom { root: JNode | null; ids: Map<number, JNode>; back: WeakMap<JNode, number>; next: number; dp: number }
const dom = (self: Obj): Dom => native(self, () => ({ root: null, ids: new Map(), back: new WeakMap(), next: 1, dp: -1 }))
/** The number a program holds for a value (an SJsonValue). 0 means "no value". */
function handle(d: Dom, n: JNode | null | undefined): number {
  if (!n) return 0
  let id = d.back.get(n)
  if (!id) { id = d.next++; d.back.set(n, id); d.ids.set(id, n) }
  return id
}
const ITER = 1048576          // an iterator is the value's number and a position in it
const member = (n: JNode | undefined, key: string): JNode | undefined => (n?.k === 'obj' ? (n.v as Members).find(m => m[0] === key)?.[1] : undefined)

function domOp(fr: Frame, c: Compiler, op: string, a: any, b: any, x: any, y: any): any {
  const d = dom(fr.self)
  const node = (id: any): JNode | undefined => d.ids.get(Number(id))
  const style: Style = { ...COMPACT, dp: d.dp }
  const add = (parent: JNode | undefined, key: string, child: JNode): number => {
    if (parent?.k !== 'obj') return 0
    ;(parent.v as Members).push([String(key), child])
    return handle(d, child)
  }
  const push = (parent: JNode | undefined, child: JNode): number => { if (parent?.k !== 'arr') return 0; parent.v.push(child); return handle(d, child) }
  const become = (n: JNode | undefined, as: JNode): number => { if (!n) return 0; n.k = as.k; n.v = as.v; n.int = as.int; return handle(d, n) }
  const n = node(a)
  switch (op) {
    case 'parse': d.ids.clear(); d.back = new WeakMap(); d.next = 1; d.root = parseJson(String(a)); return handle(d, d.root)
    case 'new': d.ids.clear(); d.back = new WeakMap(); d.next = 1; d.root = { k: 'obj', v: [] }; return handle(d, d.root)
    case 'root': return handle(d, d.root)
    case 'doc': return d.root ? stringify(d.root, style) : ''
    case 'docLength': return d.root ? stringify(d.root, style).length : 0
    case 'copyDoc': return d.root ? copyOut(a, Number(b), stringify(d.root, style)) : 0
    case 'json': return n ? stringify(n, style) : ''
    case 'jsonLength': return n ? stringify(n, style).length : 0
    case 'copyJson': return n ? copyOut(b, Number(x), stringify(n, style)) : 0
    case 'getDp': return d.dp
    case 'setDp': d.dp = Number(a); return 1
    case 'find': return handle(d, member(n, String(b)))
    case 'findPath': { let cur = n; for (const part of String(b).split('/').filter(Boolean)) cur = member(cur, part); return handle(d, cur) }
    case 'has': return member(n, String(b)) ? 1 : 0
    case 'size': return n?.k === 'arr' ? n.v.length : 0
    case 'index': return n?.k === 'arr' ? handle(d, n.v[Number(b)]) : 0
    case 'begin': return n?.k === 'obj' || n?.k === 'arr' ? Number(a) * ITER : 0
    case 'end': return n?.k === 'obj' || n?.k === 'arr' ? Number(a) * ITER + n.v.length : 0
    case 'next': return Number(a) + 1
    case 'memberName': { const o = node(Math.floor(Number(a) / ITER)); return o?.k === 'obj' ? (o.v as Members)[Number(a) % ITER]?.[0] ?? '' : '' }
    case 'memberValue': { const o = node(Math.floor(Number(a) / ITER)); return o?.k === 'obj' ? handle(d, (o.v as Members)[Number(a) % ITER]?.[1]) : 0 }
    case 'arrayValue': { const o = node(Math.floor(Number(a) / ITER)); return o?.k === 'arr' ? handle(d, o.v[Number(a) % ITER]) : 0 }
    // what kind of value it is
    case 'type': return !n ? 0 : n.k === 'null' ? 0 : n.k === 'bool' ? (n.v ? 2 : 1) : n.k === 'obj' ? 3 : n.k === 'arr' ? 4 : n.k === 'str' ? 5 : 6
    case 'isArray': return n?.k === 'arr' ? 1 : 0
    case 'isObject': return n?.k === 'obj' ? 1 : 0
    case 'isString': return n?.k === 'str' ? 1 : 0
    case 'isNull': return n?.k === 'null' ? 1 : 0
    case 'isBool': return n?.k === 'bool' ? 1 : 0
    case 'isTrue': return n?.k === 'bool' && n.v ? 1 : 0
    case 'isFalse': return n?.k === 'bool' && !n.v ? 1 : 0
    case 'isNumber': return n?.k === 'num' ? 1 : 0
    case 'isDouble': return n?.k === 'num' && !n.int ? 1 : 0
    case 'isInt': return n?.k === 'num' && n.int && n.v >= -2147483648 && n.v <= 2147483647 ? 1 : 0
    case 'isUint': return n?.k === 'num' && n.int && n.v >= 0 && n.v <= 4294967295 ? 1 : 0
    case 'isInt64': return n?.k === 'num' && n.int ? 1 : 0
    case 'isUint64': return n?.k === 'num' && n.int && n.v >= 0 ? 1 : 0
    case 'isIso': return n?.k === 'str' && ISO.test(n.v) ? 1 : 0
    case 'isBase64': return n?.k === 'str' && unbase64(n.v) ? 1 : 0
    case 'isHex': return n?.k === 'str' && unhex(n.v) ? 1 : 0
    // reading
    case 'getBool': return n?.k === 'bool' && n.v ? 1 : 0
    case 'getNum': return n?.k === 'num' ? n.v : 0
    case 'getInt': return n?.k === 'num' ? Math.trunc(n.v) : 0
    case 'getString': return n?.k === 'str' ? n.v : ''
    case 'stringLength': return n?.k === 'str' ? n.v.length : 0
    case 'copyString': return n?.k === 'str' ? copyOut(b, Number(x), n.v) : 0
    case 'getDt': { const ms = n?.k === 'str' ? isoMs(n.v) : null; return ms === null ? 0 : Math.max(0, Math.floor(ms / 1000)) }
    case 'getDc': { const ms = n?.k === 'str' ? isoMs(n.v) : null; return ms === null ? 0 : Math.max(0, (ms - DC_2000) * 1e6 + isoFraction(n!.v, 9)) }
    case 'getFt': { const ms = n?.k === 'str' ? isoMs(n.v) : null; return ms === null ? 0 : (ms + FT_1970) * 1e4 + isoFraction(n!.v, 7) }
    case 'getBase64': { const bytes = n?.k === 'str' ? unbase64(n.v) : null; return bytes ? putBytes(b, Number(x), bytes) : -1 }
    case 'getHex': { const bytes = n?.k === 'str' ? unhex(n.v) : null; return bytes ? putBytes(b, Number(x), bytes) : -1 }
    // adding members to an object
    case 'addBool': return add(n, x, { k: 'bool', v: !!b })
    case 'addInt': return add(n, x, { k: 'num', v: Math.trunc(Number(b)), int: true })
    case 'addDouble': return add(n, x, { k: 'num', v: Number(b), int: false })
    case 'addString': return add(n, b, { k: 'str', v: String(x) })
    case 'addNull': return add(n, b, { k: 'null' })
    case 'addObject': return add(n, b, { k: 'obj', v: [] })
    case 'addArray': return add(n, b, { k: 'arr', v: [] })
    case 'addJson': { const child = parseJson(String(x)); return child ? add(n, b, child) : 0 }
    case 'addDt': return add(n, x, { k: 'str', v: dtText(Number(b)) })
    case 'addDc': return add(n, x, { k: 'str', v: dcText(Number(b)) })
    case 'addFt': return add(n, x, { k: 'str', v: ftText(Number(b)) })
    case 'addBase64': return add(n, y, { k: 'str', v: base64(bytesAt(b, Number(x))) })
    case 'addHex': return add(n, y, { k: 'str', v: hex(bytesAt(b, Number(x))) })
    // adding values to an array
    case 'pushBool': return push(n, { k: 'bool', v: !!b })
    case 'pushInt': return push(n, { k: 'num', v: Math.trunc(Number(b)), int: true })
    case 'pushDouble': return push(n, { k: 'num', v: Number(b), int: false })
    case 'pushString': return push(n, { k: 'str', v: String(b) })
    case 'pushNull': return push(n, { k: 'null' })
    case 'pushJson': { const child = parseJson(String(b)); return child ? push(n, child) : 0 }
    case 'pushCopy': { const src = node(b); return src ? push(n, parseJson(stringify(src))!) : 0 }
    case 'pushDt': return push(n, { k: 'str', v: dtText(Number(b)) })
    case 'pushDc': return push(n, { k: 'str', v: dcText(Number(b)) })
    case 'pushFt': return push(n, { k: 'str', v: ftText(Number(b)) })
    case 'pushBase64': return push(n, { k: 'str', v: base64(bytesAt(b, Number(x))) })
    case 'pushHex': return push(n, { k: 'str', v: hex(bytesAt(b, Number(x))) })
    // changing a value
    case 'setBool': return become(n, { k: 'bool', v: !!b })
    case 'setInt': return become(n, { k: 'num', v: Math.trunc(Number(b)), int: true })
    case 'setDouble': return become(n, { k: 'num', v: Number(b), int: false })
    case 'setString': return become(n, { k: 'str', v: String(b) })
    case 'setNull': return become(n, { k: 'null' })
    case 'setObject': return become(n, { k: 'obj', v: [] })
    case 'setArray': return become(n, { k: 'arr', v: [] })
    case 'setJson': { const as = parseJson(String(b)); return as ? become(n, as) : 0 }
    case 'setDt': return become(n, { k: 'str', v: dtText(Number(b)) })
    case 'setDc': return become(n, { k: 'str', v: dcText(Number(b)) })
    case 'setFt': return become(n, { k: 'str', v: ftText(Number(b)) })
    case 'setBase64': return become(n, { k: 'str', v: base64(bytesAt(b, Number(x))) })
    case 'setHex': return become(n, { k: 'str', v: hex(bytesAt(b, Number(x))) })
    case 'copyFrom': { const src = node(b); return src ? become(n, parseJson(stringify(src))!) : 0 }
    case 'swap': { const w = node(b); if (!n || !w) return 0; const keep = { ...n }; n.k = w.k; n.v = w.v; n.int = w.int; w.k = keep.k; w.v = keep.v; w.int = keep.int; return 1 }
    // removing
    case 'removeAll': if (n?.k !== 'obj') return 0; n.v = []; return 1
    case 'removeByName': { if (n?.k !== 'obj') return 0; const i = (n.v as Members).findIndex(m => m[0] === String(b)); if (i < 0) return 0; n.v.splice(i, 1); return 1 }
    case 'removeAt': { if ((n?.k !== 'obj' && n?.k !== 'arr') || Math.floor(Number(b) / ITER) !== Number(a)) return 0; const i = Number(b) % ITER; if (i >= n.v.length) return 0; n.v.splice(i, 1); return 1 }
    case 'clearArray': { if (n?.k !== 'arr') return 0; n.v.length = 0; return 1 }
  }
  void c
  return 0
}

function writerOp(fr: Frame, c: Compiler, op: string, a: any, b: any, x: any, y: any, z: any): any {
  // the blocks that turn a struct into JSON are given the writer to add to; everything else is the writer itself
  const target = op.startsWith('sym') ? a : fr.self
  const w = writer(target)
  switch (op) {
    case 'reset': w.out = ''; w.stack = []; w.keyed = false; w.hr = 0; return 0
    case 'key': addKey(w, String(a)); return 0
    case 'null': addValue(w, 'null'); return 0
    case 'bool': addValue(w, a ? 'true' : 'false'); return 0
    case 'int': addValue(w, String(Math.trunc(Number(a)))); return 0
    case 'lreal': addValue(w, double(Number(a), w.style.dp)); return 0
    case 'real': addValue(w, double(Math.fround(Number(a)), w.style.dp)); return 0
    case 'string': addValue(w, quote(String(a))); return 0
    case 'raw': addValue(w, String(a)); return 0
    case 'dt': addValue(w, quote(dtText(Number(a)))); return 0
    case 'dc': addValue(w, quote(dcText(Number(a)))); return 0
    case 'ft': addValue(w, quote(ftText(Number(a)))); return 0
    case 'base64': addValue(w, quote(base64(bytesAt(a, Number(b))))); return 0
    case 'hex': addValue(w, quote(hex(bytesAt(a, Number(b))))); return 0
    case 'startObject': open(w, false); return 0
    case 'startArray': open(w, true); return 0
    case 'endObject': return close(w, false)
    case 'endArray': return close(w, true)
    case 'doc': w.hr = w.out.length > 255 ? E_FAIL : 0; return w.out.length > 255 ? '' : w.out
    case 'length': return w.out.length
    case 'copy': { const n = copyOut(a, Number(b), w.out); w.hr = n ? 0 : E_FAIL; return n }
    case 'hr': return w.hr
    case 'getDp': return w.style.dp
    case 'setDp': w.style.dp = Number(a); return 0
    case 'pretty': w.style.pretty = true; if (!w.style.indent) w.style.indent = '    '; return 0
    case 'options': w.style.singleLineArrays = (Number(a) & 1) !== 0; return 0
    case 'indent': w.style.indent = String.fromCharCode(Number(a) & 0xff).repeat(Math.max(0, Math.min(32, Number(b)))); return 0
    // from a PLC variable: a = the writer, b = key, x = type name, y = pointer
    case 'symValue': case 'symKeyValue': {
      const t = typeAt(c, y, String(x))
      if (!t) { w.hr = E_FAIL; return 0 }
      if (op === 'symKeyValue') addKey(w, String(b))
      addNode(w, toNode(t, (y as Ref).v))
      return 1
    }
    case 'symKeyProps': {
      const t = structNamed(c, String(x))
      if (!t) { w.hr = E_FAIL; return 0 }
      addKey(w, String(b))
      addNode(w, properties(t, String(y)))
      return 1
    }
  }
  void z
  return 0
}

/** The full name of the variable a pointer points at, as ADS names it: MAIN.fbPump.stData. '' when it is not one that has a name. */
function symbolName(c: Compiler, p: Ref): string {
  const x = p.o[p.k]
  const target = x && typeof x === 'object' && !(x instanceof Ref) ? x : null
  const seen = new Set<object>()
  let budget = 200000
  const inside = (val: any, t: Type, path: string, depth: number): string => {
    if (!val || typeof val !== 'object' || val instanceof Ref || depth > 12 || seen.has(val) || budget-- < 0) return ''
    seen.add(val)
    if (t.k === 'fb') return members(val, t.pou.allVars.map(v => ({ key: v.key, raw: v.raw, type: v.type, skip: v.byRef })), path, depth)
    if (t.k === 'struct') return members(val, t.fields.map(f => ({ key: f.name, raw: f.raw, type: f.type, skip: false })), path, depth)
    if (t.k === 'array') {
      const name = (i: number) => {
        const idx: number[] = []
        for (let d = t.dims.length - 1, rest = i; d >= 0; d--) { const n = t.dims[d].hi - t.dims[d].lo + 1; idx.unshift(t.dims[d].lo + (rest % n)); rest = Math.floor(rest / n) }
        return `${path}[${idx.join(',')}]`
      }
      const simple = t.elem.k !== 'fb' && t.elem.k !== 'struct' && t.elem.k !== 'array'
      if (!target && val === p.o && typeof p.k === 'number') return name(p.k)
      if (simple) return ''
      for (let i = 0; i < val.length; i++) {
        if (target && val[i] === target) return name(i)
        const r = inside(val[i], t.elem, name(i), depth + 1)
        if (r) return r
      }
    }
    return ''
  }
  const members = (obj: any, vars: { key: string; raw: string; type: Type; skip: boolean }[], path: string, depth: number): string => {
    for (const v of vars) {
      if (v.skip) continue
      const here = `${path}.${v.raw}`
      if (target ? obj[v.key] === target : obj === p.o && v.key === p.k) return here
    }
    for (const v of vars) {
      if (v.skip) continue
      const r = inside(obj[v.key], v.type, `${path}.${v.raw}`, depth + 1)
      if (r) return r
    }
    return ''
  }
  for (const pou of c.pous.values()) {
    if (pou.kind !== 'program' || pou.system || !pou.inst) continue
    const r = members(pou.inst, pou.allVars.map(v => ({ key: v.key, raw: v.raw, type: v.type, skip: v.byRef })), pou.raw, 0)
    if (r) return r
  }
  for (const g of c.gvls) {
    if (g.system) continue
    const r = members(g.store, g.vars.map(v => ({ key: v.key, raw: v.raw, type: v.type, skip: v.byRef })), g.raw, 0)
    if (r) return r
  }
  return ''
}

/** FB_JsonReadWriteDataType's own methods: a = type name, b = pointer, then what the method needs. */
function symbolOp(_fr: Frame, c: Compiler, op: string, a: any, b: any, x: any, y: any): any {
  switch (op) {
    case 'json': { const t = typeAt(c, b, String(a)); return t ? stringify(toNode(t, (b as Ref).v)) : '' }
    case 'jsonSize': { const t = typeAt(c, b, String(a)); return t ? stringify(toNode(t, (b as Ref).v)).length + 1 : 0 }
    case 'copyJson': { const t = typeAt(c, b, String(a)); return t ? copyOut(x, Number(y), stringify(toNode(t, (b as Ref).v))) : 0 }
    case 'props': { const t = structNamed(c, String(a)); return t ? stringify(properties(t, String(b))) : '' }
    case 'copyProps': { const t = structNamed(c, String(a)); return t ? copyOut(x, Number(y), stringify(properties(t, String(b)))) : 0 }
    case 'set': {
      const t = typeAt(c, b, String(a)), n = parseJson(String(x))
      if (!t || !n || !(b instanceof Ref)) return 0
      fromNode(t, n, b.v, v => { b.v = v })
      return 1
    }
    case 'symName': return b instanceof Ref ? symbolName(c, b) : ''
    case 'copySymName': return b instanceof Ref ? copyOut(x, Number(y), symbolName(c, b)) : 0
    case 'typeName': { const t = typeAt(c, b, ''); return t && 'raw' in t ? (t as { raw: string }).raw : t && 'name' in t ? (t as { name: string }).name : '' }
  }
  return 0
}

// ───────── FB_JsonSaxReader ─────────
// The reader goes through a document and tells a handler what it meets, piece by piece. Here the
// document is read in one go and its pieces are kept; the block then calls the handler for each.

/** One piece: 1 object starts, 2 object ends, 3 array starts, 4 array ends, 5 key, 6 string, 7 DINT, 8 UDINT, 9 LINT, 10 ULINT, 11 LREAL, 12 BOOL, 13 null. */
interface Piece { k: number; n?: number; s?: string }
const reader = (self: Obj): { pieces: Piece[] } => native(self, () => ({ pieces: [] }))

function pieces(n: JNode, out: Piece[]) {
  switch (n.k) {
    case 'obj': out.push({ k: 1 }); for (const [key, v] of n.v as Members) { out.push({ k: 5, s: key }); pieces(v, out) } out.push({ k: 2 }); break
    case 'arr': out.push({ k: 3 }); for (const v of n.v as JNode[]) pieces(v, out); out.push({ k: 4 }); break
    case 'str': out.push({ k: 6, s: n.v }); break
    case 'bool': out.push({ k: 12, n: n.v ? 1 : 0 }); break
    case 'num':
      // a whole number without a sign is unsigned, one below zero signed; each in 32 bits when it fits
      if (!n.int) out.push({ k: 11, n: n.v })
      else if (n.v < 0) out.push({ k: n.v >= -2147483648 ? 7 : 9, n: n.v })
      else out.push({ k: n.v <= 4294967295 ? 8 : 10, n: n.v })
      break
    default: out.push({ k: 13 })
  }
}

function readerOp(fr: Frame, op: string, a: any, b: any, x: any): any {
  switch (op) {
    case 'parse': {
      const r = reader(fr.self), n = parseJson(String(a))
      r.pieces = []
      if (!n) return -1
      pieces(n, r.pieces)
      return r.pieces.length
    }
    case 'kind': return reader(fr.self).pieces[Number(a)]?.k ?? 0
    case 'num': return reader(fr.self).pieces[Number(a)]?.n ?? 0
    case 'str': return reader(fr.self).pieces[Number(a)]?.s ?? ''
    case 'len': return reader(fr.self).pieces[Number(a)]?.s?.length ?? 0
    // what a string holds: a = the string
    case 'isIso': return ISO.test(String(a)) ? 1 : 0
    case 'isBase64': return unbase64(String(a)) ? 1 : 0
    case 'isHex': return unhex(String(a)) ? 1 : 0
    case 'dt': { const ms = isoMs(String(a)); return ms === null ? -1 : Math.max(0, Math.floor(ms / 1000)) }
    case 'dc': { const ms = isoMs(String(a)); return ms === null ? -1 : Math.max(0, (ms - DC_2000) * 1e6 + isoFraction(String(a), 9)) }
    case 'ft': { const ms = isoMs(String(a)); return ms === null ? -1 : (ms + FT_1970) * 1e4 + isoFraction(String(a), 7) }
    // b = where the bytes go, x = the room there
    case 'base64': { const bytes = unbase64(String(a)); return bytes ? putBytes(b, Number(x), bytes) : -1 }
    case 'hex': { const bytes = unhex(String(a)); return bytes ? putBytes(b, Number(x), bytes) : -1 }
  }
  return 0
}

const STR255 = strType(255)
const ARGS = ['op', 'a', 'b', 'c', 'd', 'e']
export const JSON_NATIVES: Record<string, NativeDef> = {
  __fs_jr: fn('__FS_JR', ['op', 'a', 'b', 'c'], 'sxxx', T.LINT, (fr, _c, op, a, b, x) => Number(readerOp(fr, op, a, b, x)) || 0, 1),
  __fs_jr_f: fn('__FS_JR_F', ['op', 'a'], 'sx', T.LREAL, (fr, _c, op, a) => Number(readerOp(fr, op, a, 0, 0)) || 0, 1),
  __fs_jr_s: fn('__FS_JR_S', ['op', 'a'], 'sx', strType(4095), (fr, _c, op, a) => String(readerOp(fr, op, a, 0, 0)), 1),
  __fs_jw: fn('__FS_JW', ARGS, 'sxxxxx', T.DINT, (fr, c, op, a, b, x, y, z) => Number(writerOp(fr, c, op, a, b, x, y, z)) || 0, 1),
  __fs_jw_s: fn('__FS_JW_S', ARGS, 'sxxxxx', STR255, (fr, c, op, a, b, x, y, z) => String(writerOp(fr, c, op, a, b, x, y, z)), 1),
  __fs_jd: fn('__FS_JD', ARGS, 'sxxxxx', T.ULINT, (fr, c, op, a, b, x, y) => Number(domOp(fr, c, op, a, b, x, y)) || 0, 1),
  __fs_jd_i: fn('__FS_JD_I', ARGS, 'sxxxxx', T.LINT, (fr, c, op, a, b, x, y) => Number(domOp(fr, c, op, a, b, x, y)) || 0, 1),
  __fs_jd_f: fn('__FS_JD_F', ARGS, 'sxxxxx', T.LREAL, (fr, c, op, a, b, x, y) => Number(domOp(fr, c, op, a, b, x, y)) || 0, 1),
  __fs_jd_s: fn('__FS_JD_S', ARGS, 'sxxxxx', STR255, (fr, c, op, a, b, x, y) => String(domOp(fr, c, op, a, b, x, y)), 1),
  __fs_js: fn('__FS_JS', ARGS, 'sxxxxx', T.UDINT, (fr, c, op, a, b, x, y) => Number(symbolOp(fr, c, op, a, b, x, y)) || 0, 1),
  __fs_js_s: fn('__FS_JS_S', ARGS, 'sxxxxx', STR255, (fr, c, op, a, b, x, y) => String(symbolOp(fr, c, op, a, b, x, y)), 1),
}

// ───────── the Structured Text ─────────

const KEY = 'VAR_IN_OUT CONSTANT\n    key : STRING;\nEND_VAR'
const cref = (...names: string[]) => `VAR_IN_OUT CONSTANT\n${names.map(n => `    ${n} : STRING;`).join('\n')}\nEND_VAR`
const input = (...decls: string[]) => `VAR_INPUT\n${decls.map(d => `    ${d};`).join('\n')}\nEND_VAR`
const HR = 'VAR_OUTPUT\n    hrErrorCode : HRESULT;\nEND_VAR'
const method = (head: string, decl: string, body: string) => `\nMETHOD ${head}\n${decl ? decl + '\n' : ''}${body}\nEND_METHOD\n`

/** The methods both writers have. */
const WRITER_METHODS = [
  method('AddKey', KEY, `__FS_JW('key', key);`),
  method('AddNull', '', `__FS_JW('null');`),
  method('AddBool', input('value : BOOL'), `__FS_JW('bool', value);`),
  method('AddDint', input('value : DINT'), `__FS_JW('int', value);`),
  method('AddUdint', input('value : UDINT'), `__FS_JW('int', value);`),
  method('AddLint', input('value : LINT'), `__FS_JW('int', value);`),
  method('AddUlint', input('value : ULINT'), `__FS_JW('int', value);`),
  method('AddReal', input('value : REAL'), `__FS_JW('real', value);`),
  method('AddLreal', input('value : LREAL'), `__FS_JW('lreal', value);`),
  method('AddString', cref('value'), `__FS_JW('string', value);`),
  method('AddDateTime', input('value : DATE_AND_TIME'), `__FS_JW('dt', value);`),
  method('AddDcTime', input('value : DCTIME'), `__FS_JW('dc', value);`),
  method('AddFileTime', input('value : FILETIME'), `__FS_JW('ft', value);`),
  method('AddBase64', input('pBytes : POINTER TO BYTE', 'nBytes : DINT'), `__FS_JW('base64', pBytes, nBytes);`),
  method('AddHexBinary', input('pBytes : POINTER TO BYTE', 'nBytes : DINT'), `__FS_JW('hex', pBytes, nBytes);`),
  method('AddRawObject', cref('rawJson'), `__FS_JW('raw', rawJson);`),
  method('AddRawArray', cref('rawJson'), `__FS_JW('raw', rawJson);`),
  method('AddKeyNull', KEY, `__FS_JW('key', key); __FS_JW('null');`),
  method('AddKeyBool', KEY + '\n' + input('value : BOOL'), `__FS_JW('key', key); __FS_JW('bool', value);`),
  method('AddKeyNumber', KEY + '\n' + input('value : DINT'), `__FS_JW('key', key); __FS_JW('int', value);`),
  method('AddKeyLreal', KEY + '\n' + input('value : LREAL'), `__FS_JW('key', key); __FS_JW('lreal', value);`),
  method('AddKeyString', cref('key', 'value'), `__FS_JW('key', key); __FS_JW('string', value);`),
  method('AddKeyDateTime', KEY + '\n' + input('value : DATE_AND_TIME'), `__FS_JW('key', key); __FS_JW('dt', value);`),
  method('AddKeyDcTime', KEY + '\n' + input('value : DCTIME'), `__FS_JW('key', key); __FS_JW('dc', value);`),
  method('AddKeyFileTime', KEY + '\n' + input('value : FILETIME'), `__FS_JW('key', key); __FS_JW('ft', value);`),
  method('StartObject : HRESULT', '', `StartObject := __FS_JW('startObject');`),
  method('EndObject : HRESULT', '', `EndObject := __FS_JW('endObject');`),
  method('StartArray : HRESULT', '', `StartArray := __FS_JW('startArray');`),
  method('EndArray : HRESULT', '', `EndArray := __FS_JW('endArray');`),
  method('ResetDocument : HRESULT', '', `ResetDocument := __FS_JW('reset');`),
  method('GetDocument : STRING(255)', HR, `GetDocument := __FS_JW_S('doc');\nhrErrorCode := __FS_JW('hr');`),
  method('GetDocumentLength : UDINT', HR, `GetDocumentLength := DINT_TO_UDINT(__FS_JW('length'));`),
  method('CopyDocument : UDINT', cref('pDoc') + '\n' + input('nDoc : UDINT') + '\n' + HR, `CopyDocument := DINT_TO_UDINT(__FS_JW('copy', ADR(pDoc), nDoc));\nhrErrorCode := __FS_JW('hr');`),
  method('GetMaxDecimalPlaces : DINT', '', `GetMaxDecimalPlaces := __FS_JW('getDp');`),
  method('SetMaxDecimalPlaces : HRESULT', input('decimalPlaces : DINT'), `SetMaxDecimalPlaces := __FS_JW('setDp', decimalPlaces);`),
].join('')

const V = 'v : SJsonValue'
/** [method, return type, parameters, native call]. In a call, $ stands for "v". */
const DOM: [string, string, string, string][] = [
  ['ParseDocument', 'SJsonValue', cref('sJson'), `__FS_JD('parse', sJson)`],
  ['NewDocument', 'SJsonValue', '', `__FS_JD('new')`],
  ['GetDocumentRoot', 'SJsonValue', '', `__FS_JD('root')`],
  ['GetDocument', 'STRING(255)', '', `__FS_JD_S('doc')`],
  ['GetDocumentLength', 'UDINT', '', `ULINT_TO_UDINT(__FS_JD('docLength'))`],
  ['CopyDocument', 'UDINT', cref('pDoc') + '\n' + input('nDoc : DINT'), `ULINT_TO_UDINT(__FS_JD('copyDoc', ADR(pDoc), nDoc))`],
  ['GetJson', 'STRING(255)', input(V), `__FS_JD_S('json', v)`],
  ['GetJsonLength', 'UDINT', input(V), `ULINT_TO_UDINT(__FS_JD('jsonLength', v))`],
  ['CopyJson', 'UDINT', input(V) + '\n' + cref('pDoc') + '\n' + input('nDoc : UDINT'), `ULINT_TO_UDINT(__FS_JD('copyJson', v, ADR(pDoc), nDoc))`],
  ['GetMaxDecimalPlaces', 'DINT', '', `LINT_TO_DINT(__FS_JD_I('getDp'))`],
  ['SetMaxDecimalPlaces', 'BOOL', input('dp : DINT'), `__FS_JD('setDp', dp) <> 0`],
  ['FindMember', 'SJsonValue', input(V) + '\n' + cref('member'), `__FS_JD('find', v, member)`],
  ['FindMemberPath', 'SJsonValue', input(V) + '\n' + cref('member'), `__FS_JD('findPath', v, member)`],
  ['HasMember', 'BOOL', input(V) + '\n' + cref('member'), `__FS_JD('has', v, member) <> 0`],
  ['GetArraySize', 'UDINT', input(V), `ULINT_TO_UDINT(__FS_JD('size', v))`],
  ['GetArrayValueByIdx', 'SJsonValue', input(V, 'idx : UDINT'), `__FS_JD('index', v, idx)`],
  ['MemberBegin', 'SJsonIterator', input(V), `__FS_JD('begin', v)`],
  ['MemberEnd', 'SJsonIterator', input(V), `__FS_JD('end', v)`],
  ['NextMember', 'SJsonIterator', input('i : SJsonIterator'), `__FS_JD('next', i)`],
  ['GetMemberName', 'STRING(255)', input('i : SJsonIterator'), `__FS_JD_S('memberName', i)`],
  ['GetMemberValue', 'SJsonValue', input('i : SJsonIterator'), `__FS_JD('memberValue', i)`],
  ['ArrayBegin', 'SJsonAIterator', input(V), `__FS_JD('begin', v)`],
  ['ArrayEnd', 'SJsonAIterator', input(V), `__FS_JD('end', v)`],
  ['NextArray', 'SJsonAIterator', input('i : SJsonAIterator'), `__FS_JD('next', i)`],
  ['GetArrayValue', 'SJsonValue', input('i : SJsonAIterator'), `__FS_JD('arrayValue', i)`],
  ['GetType', 'EJsonType', input(V), `__FS_JD('type', v)`],
  ...(['Array', 'Object', 'String', 'Null', 'Bool', 'True', 'False', 'Number', 'Double', 'Int', 'Uint', 'Int64', 'Uint64'] as const)
    .map(k => [`Is${k}`, 'BOOL', input(V), `__FS_JD('is${k}', v) <> 0`] as [string, string, string, string]),
  ['IsISO8601TimeFormat', 'BOOL', input(V), `__FS_JD('isIso', v) <> 0`],
  ['IsBase64', 'BOOL', input(V), `__FS_JD('isBase64', v) <> 0`],
  ['IsHexBinary', 'BOOL', input(V), `__FS_JD('isHex', v) <> 0`],
  ['GetBool', 'BOOL', input(V), `__FS_JD('getBool', v) <> 0`],
  ['GetInt', 'DINT', input(V), `LINT_TO_DINT(__FS_JD_I('getInt', v))`],
  ['GetInt64', 'LINT', input(V), `__FS_JD_I('getInt', v)`],
  ['GetUint', 'UDINT', input(V), `LINT_TO_UDINT(__FS_JD_I('getInt', v))`],
  ['GetUint64', 'ULINT', input(V), `LINT_TO_ULINT(__FS_JD_I('getInt', v))`],
  ['GetDouble', 'LREAL', input(V), `__FS_JD_F('getNum', v)`],
  ['GetString', 'STRING(255)', input(V), `__FS_JD_S('getString', v)`],
  ['GetStringLength', 'UDINT', input(V), `ULINT_TO_UDINT(__FS_JD('stringLength', v))`],
  ['CopyString', 'UDINT', input(V) + '\n' + cref('pStr') + '\n' + input('nStr : UDINT'), `ULINT_TO_UDINT(__FS_JD('copyString', v, ADR(pStr), nStr))`],
  ['GetDateTime', 'DATE_AND_TIME', input(V), `ULINT_TO_DT(__FS_JD('getDt', v))`],
  ['GetDcTime', 'DCTIME', input(V), `__FS_JD('getDc', v)`],
  ['GetFileTime', 'FILETIME', input(V), `__FS_JD('getFt', v)`],
  ['GetBase64', 'DINT', input(V, 'p : PVOID', 'n : DINT'), `LINT_TO_DINT(__FS_JD_I('getBase64', v, p, n))`],
  ['GetHexBinary', 'DINT', input(V, 'p : PVOID', 'n : DINT'), `LINT_TO_DINT(__FS_JD_I('getHex', v, p, n))`],
  ['AddBoolMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : BOOL'), `__FS_JD('addBool', v, value, member)`],
  ['AddIntMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : DINT'), `__FS_JD('addInt', v, value, member)`],
  ['AddInt64Member', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : LINT'), `__FS_JD('addInt', v, value, member)`],
  ['AddUintMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : UDINT'), `__FS_JD('addInt', v, value, member)`],
  ['AddUint64Member', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : ULINT'), `__FS_JD('addInt', v, value, member)`],
  ['AddDoubleMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : LREAL'), `__FS_JD('addDouble', v, value, member)`],
  ['AddStringMember', 'SJsonValue', input(V) + '\n' + cref('member', 'value'), `__FS_JD('addString', v, member, value)`],
  ['AddNullMember', 'SJsonValue', input(V) + '\n' + cref('member'), `__FS_JD('addNull', v, member)`],
  ['AddObjectMember', 'SJsonValue', input(V) + '\n' + cref('member'), `__FS_JD('addObject', v, member)`],
  ['AddArrayMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('reserve : UDINT'), `__FS_JD('addArray', v, member)`],
  ['AddJsonMember', 'SJsonValue', input(V) + '\n' + cref('member', 'rawJson'), `__FS_JD('addJson', v, member, rawJson)`],
  ['AddDateTimeMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : DATE_AND_TIME'), `__FS_JD('addDt', v, value, member)`],
  ['AddDcTimeMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : DCTIME'), `__FS_JD('addDc', v, value, member)`],
  ['AddFileTimeMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('value : FILETIME'), `__FS_JD('addFt', v, value, member)`],
  ['AddBase64Member', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('p : PVOID', 'n : DINT'), `__FS_JD('addBase64', v, p, n, member)`],
  ['AddHexBinaryMember', 'SJsonValue', input(V) + '\n' + cref('member') + '\n' + input('p : PVOID', 'n : DINT'), `__FS_JD('addHex', v, p, n, member)`],
  ['PushbackBoolValue', 'SJsonValue', input(V, 'value : BOOL'), `__FS_JD('pushBool', v, value)`],
  ['PushbackIntValue', 'SJsonValue', input(V, 'value : DINT'), `__FS_JD('pushInt', v, value)`],
  ['PushbackInt64Value', 'SJsonValue', input(V, 'value : LINT'), `__FS_JD('pushInt', v, value)`],
  ['PushbackUintValue', 'SJsonValue', input(V, 'value : UDINT'), `__FS_JD('pushInt', v, value)`],
  ['PushbackUint64Value', 'SJsonValue', input(V, 'value : ULINT'), `__FS_JD('pushInt', v, value)`],
  ['PushbackDoubleValue', 'SJsonValue', input(V, 'value : LREAL'), `__FS_JD('pushDouble', v, value)`],
  ['PushbackStringValue', 'SJsonValue', input(V) + '\n' + cref('value'), `__FS_JD('pushString', v, value)`],
  ['PushbackNullValue', 'SJsonValue', input(V), `__FS_JD('pushNull', v)`],
  ['PushbackJsonValue', 'SJsonValue', input(V) + '\n' + cref('rawJson'), `__FS_JD('pushJson', v, rawJson)`],
  ['PushbackCopyValue', 'SJsonValue', input(V, 'json : SJsonValue'), `__FS_JD('pushCopy', v, json)`],
  ['PushbackDateTimeValue', 'SJsonValue', input(V, 'value : DATE_AND_TIME'), `__FS_JD('pushDt', v, value)`],
  ['PushbackDcTimeValue', 'SJsonValue', input(V, 'value : DCTIME'), `__FS_JD('pushDc', v, value)`],
  ['PushbackFileTimeValue', 'SJsonValue', input(V, 'value : FILETIME'), `__FS_JD('pushFt', v, value)`],
  ['PushbackBase64Value', 'SJsonValue', input(V, 'p : PVOID', 'n : DINT'), `__FS_JD('pushBase64', v, p, n)`],
  ['PushbackHexBinaryValue', 'SJsonValue', input(V, 'p : PVOID', 'n : DINT'), `__FS_JD('pushHex', v, p, n)`],
  ['SetBool', 'SJsonValue', input(V, 'value : BOOL'), `__FS_JD('setBool', v, value)`],
  ['SetInt', 'SJsonValue', input(V, 'value : DINT'), `__FS_JD('setInt', v, value)`],
  ['SetInt64', 'SJsonValue', input(V, 'value : LINT'), `__FS_JD('setInt', v, value)`],
  ['SetUint', 'SJsonValue', input(V, 'value : UDINT'), `__FS_JD('setInt', v, value)`],
  ['SetUint64', 'SJsonValue', input(V, 'value : ULINT'), `__FS_JD('setInt', v, value)`],
  ['SetDouble', 'SJsonValue', input(V, 'value : LREAL'), `__FS_JD('setDouble', v, value)`],
  ['SetString', 'SJsonValue', input(V) + '\n' + cref('value'), `__FS_JD('setString', v, value)`],
  ['SetNull', 'SJsonValue', input(V), `__FS_JD('setNull', v)`],
  ['SetObject', 'SJsonValue', input(V), `__FS_JD('setObject', v)`],
  ['SetArray', 'SJsonValue', input(V), `__FS_JD('setArray', v)`],
  ['SetJson', 'SJsonValue', input(V) + '\n' + cref('rawJson'), `__FS_JD('setJson', v, rawJson)`],
  ['SetDateTime', 'SJsonValue', input(V, 'value : DATE_AND_TIME'), `__FS_JD('setDt', v, value)`],
  ['SetDcTime', 'SJsonValue', input(V, 'value : DCTIME'), `__FS_JD('setDc', v, value)`],
  ['SetFileTime', 'SJsonValue', input(V, 'value : FILETIME'), `__FS_JD('setFt', v, value)`],
  ['SetBase64', 'SJsonValue', input(V, 'p : PVOID', 'n : DINT'), `__FS_JD('setBase64', v, p, n)`],
  ['SetHexBinary', 'SJsonValue', input(V, 'p : PVOID', 'n : DINT'), `__FS_JD('setHex', v, p, n)`],
  ['CopyFrom', 'SJsonValue', input(V, 'w : SJsonValue'), `__FS_JD('copyFrom', v, w)`],
  ['Swap', 'BOOL', input(V, 'w : SJsonValue'), `__FS_JD('swap', v, w) <> 0`],
  ['RemoveAllMembers', 'BOOL', input(V), `__FS_JD('removeAll', v) <> 0`],
  ['RemoveMemberByName', 'BOOL', input(V) + '\n' + cref('member') + '\n' + input('keepOrder : BOOL'), `__FS_JD('removeByName', v, member) <> 0`],
  ['RemoveMember', 'BOOL', input(V, 'i : SJsonIterator', 'keepOrder : BOOL'), `__FS_JD('removeAt', v, i) <> 0`],
  ['RemoveArray', 'BOOL', input(V, 'i : SJsonAIterator'), `__FS_JD('removeAt', v, i) <> 0`],
  ['ClearArray', 'BOOL', input(V, 'i : SJsonAIterator'), `__FS_JD('clearArray', v) <> 0`],
  ['ExceptionRaised', 'BOOL', '', `FALSE`],
  ['SetAdsProvider', 'BOOL', input('oid : UDINT'), `TRUE`],
]

const SYMBOL = cref('sDatatype') + '\n' + input('nData : UDINT', 'pData : PVOID')

export const JSON_LIB = `
TYPE EJsonType : (eNullType := 0, eFalseType := 1, eTrueType := 2, eObjectType := 3, eArrayType := 4, eStringType := 5, eNumberType := 6) DINT; END_TYPE
TYPE EJsonPrettyFormatOptions : (eFormatDefault := 0, eFormatSingleLineArray := 1) DINT; END_TYPE

// Builds a JSON document piece by piece: StartObject, AddKey, a value, …, EndObject.
FUNCTION_BLOCK FB_JsonSaxWriter
${WRITER_METHODS}END_FUNCTION_BLOCK

// The same, with line breaks and indentation.
FUNCTION_BLOCK FB_JsonSaxPrettyWriter
VAR
    {attribute 'hide'} _pretty : BOOL;
END_VAR

METHOD FB_init : BOOL
VAR_INPUT
    bInitRetains : BOOL;
    bInCopyCode : BOOL;
END_VAR
__FS_JW('pretty');
END_METHOD
${WRITER_METHODS}${method('SetFormatOptions : HRESULT', input('options : EJsonPrettyFormatOptions'), `SetFormatOptions := __FS_JW('options', options);`)}${method('SetIndent : HRESULT', input('indentChar : SINT', 'indentCharCount : UDINT'), `SetIndent := __FS_JW('indent', indentChar, indentCharCount);`)}END_FUNCTION_BLOCK

// Reads a JSON document into a tree and lets a program walk and change it.
// A value is held as an SJsonValue; 0 means "there is none".
FUNCTION_BLOCK FB_JsonDomParser
${DOM.map(([name, ret, decl, call]) => method(`${name} : ${ret}`, decl, `${name} := ${call};`)).join('')}
// Files are not available here: these two always say no.
METHOD LoadDocumentFromFile : BOOL
${cref('sFile')}
VAR_INPUT
    bExec : REFERENCE TO BOOL;
END_VAR
${HR}
hrErrorCode := -2147467263;
END_METHOD

METHOD SaveDocumentToFile : BOOL
${cref('sFile')}
VAR_INPUT
    bExec : REFERENCE TO BOOL;
END_VAR
${HR}
hrErrorCode := -2147467263;
END_METHOD
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_JsonDynDomParser EXTENDS FB_JsonDomParser
END_FUNCTION_BLOCK

// What FB_JsonSaxReader.Parse tells about the document it reads, one call for each piece of it.
// A method that does not return S_OK stops the reading.
INTERFACE ITcJsonSaxHandler EXTENDS ITcUnknown
METHOD OnStartObject : HRESULT
END_METHOD
METHOD OnEndObject : HRESULT
END_METHOD
METHOD OnStartArray : HRESULT
END_METHOD
METHOD OnEndArray : HRESULT
END_METHOD
METHOD OnKey : HRESULT
VAR_IN_OUT CONSTANT
    key : STRING;
END_VAR
VAR_INPUT
    len : UDINT;
END_VAR
END_METHOD
METHOD OnString : HRESULT
VAR_IN_OUT CONSTANT
    value : STRING;
END_VAR
VAR_INPUT
    len : UDINT;
END_VAR
END_METHOD
METHOD OnBool : HRESULT
VAR_INPUT
    value : BOOL;
END_VAR
END_METHOD
METHOD OnDint : HRESULT
VAR_INPUT
    value : DINT;
END_VAR
END_METHOD
METHOD OnUdint : HRESULT
VAR_INPUT
    value : UDINT;
END_VAR
END_METHOD
METHOD OnLint : HRESULT
VAR_INPUT
    value : LINT;
END_VAR
END_METHOD
METHOD OnUlint : HRESULT
VAR_INPUT
    value : ULINT;
END_VAR
END_METHOD
METHOD OnLreal : HRESULT
VAR_INPUT
    value : LREAL;
END_VAR
END_METHOD
METHOD OnNull : HRESULT
END_METHOD
END_INTERFACE

// Reads a JSON document piece by piece and calls a handler for each piece.
FUNCTION_BLOCK FB_JsonSaxReader
VAR_OUTPUT
    initStatus : HRESULT;
END_VAR
VAR
    {attribute 'hide'} _n : LINT;
    {attribute 'hide'} _i : LINT;
    {attribute 'hide'} _hr : HRESULT;
    {attribute 'hide'} _s : STRING(4095);
END_VAR

METHOD Parse : BOOL
VAR_IN_OUT CONSTANT
    sJson : STRING;
END_VAR
VAR_INPUT
    ipHdl : ITcJsonSaxHandler;
END_VAR
VAR_OUTPUT
    hrErrorCode : HRESULT;
END_VAR
_n := __FS_JR('parse', sJson);
IF _n < 0 OR ipHdl = 0 THEN
    hrErrorCode := -2147467259;         // not JSON, or nobody to tell
    RETURN;
END_IF
_i := 0;
_hr := 0;
WHILE _i < _n AND _hr = 0 DO
    CASE LINT_TO_INT(__FS_JR('kind', _i)) OF
        1: _hr := ipHdl.OnStartObject();
        2: _hr := ipHdl.OnEndObject();
        3: _hr := ipHdl.OnStartArray();
        4: _hr := ipHdl.OnEndArray();
        5: _s := __FS_JR_S('str', _i); _hr := ipHdl.OnKey(key := _s, len := LINT_TO_UDINT(__FS_JR('len', _i)));
        6: _s := __FS_JR_S('str', _i); _hr := ipHdl.OnString(value := _s, len := LINT_TO_UDINT(__FS_JR('len', _i)));
        7: _hr := ipHdl.OnDint(LINT_TO_DINT(__FS_JR('num', _i)));
        8: _hr := ipHdl.OnUdint(LINT_TO_UDINT(__FS_JR('num', _i)));
        9: _hr := ipHdl.OnLint(__FS_JR('num', _i));
        10: _hr := ipHdl.OnUlint(LINT_TO_ULINT(__FS_JR('num', _i)));
        11: _hr := ipHdl.OnLreal(__FS_JR_F('num', _i));
        12: _hr := ipHdl.OnBool(__FS_JR('num', _i) <> 0);
        13: _hr := ipHdl.OnNull();
    END_CASE
    _i := _i + 1;
END_WHILE
hrErrorCode := _hr;
Parse := _hr = 0;
END_METHOD

METHOD IsBase64 : BOOL
VAR_IN_OUT CONSTANT
    sBase64 : STRING;
END_VAR
IsBase64 := __FS_JR('isBase64', sBase64) <> 0;
END_METHOD

METHOD IsHexBinary : BOOL
VAR_IN_OUT CONSTANT
    sHex : STRING;
END_VAR
IsHexBinary := __FS_JR('isHex', sHex) <> 0;
END_METHOD

METHOD IsISO8601TimeFormat : BOOL
VAR_IN_OUT CONSTANT
    sDT : STRING;
END_VAR
IsISO8601TimeFormat := __FS_JR('isIso', sDT) <> 0;
END_METHOD

METHOD DecodeBase64 : BOOL
VAR_INPUT
    sBase64 : STRING;
    pBytes : POINTER TO BYTE;
    nBytes : REFERENCE TO DINT;         // in: the room at pBytes; out: how many bytes were written
END_VAR
VAR_OUTPUT
    hrErrorCode : HRESULT;
END_VAR
_n := __FS_JR('base64', sBase64, pBytes, nBytes);
DecodeBase64 := _n >= 0;
IF DecodeBase64 THEN nBytes := LINT_TO_DINT(_n); ELSE hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD DecodeHexBinary : BOOL
VAR_IN_OUT CONSTANT
    sHex : STRING;
END_VAR
VAR_INPUT
    pBytes : POINTER TO BYTE;
    nBytes : REFERENCE TO DINT;
END_VAR
VAR_OUTPUT
    hrErrorCode : HRESULT;
END_VAR
_n := __FS_JR('hex', sHex, pBytes, nBytes);
DecodeHexBinary := _n >= 0;
IF DecodeHexBinary THEN nBytes := LINT_TO_DINT(_n); ELSE hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD DecodeDateTime : BOOL
VAR_IN_OUT CONSTANT
    sDT : STRING;
END_VAR
VAR_OUTPUT
    nDT : DATE_AND_TIME;
    hrErrorCode : HRESULT;
END_VAR
_n := __FS_JR('dt', sDT);
DecodeDateTime := _n >= 0;
IF DecodeDateTime THEN nDT := UDINT_TO_DT(LINT_TO_UDINT(_n)); ELSE hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD DecodeDcTime : BOOL
VAR_IN_OUT CONSTANT
    sDC : STRING;
END_VAR
VAR_OUTPUT
    nDC : DCTIME;
    hrErrorCode : HRESULT;
END_VAR
_n := __FS_JR('dc', sDC);
DecodeDcTime := _n >= 0;
IF DecodeDcTime THEN nDC := LINT_TO_ULINT(_n); ELSE hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD DecodeFileTime : BOOL
VAR_IN_OUT CONSTANT
    sFT : STRING;
END_VAR
VAR_OUTPUT
    nFT : T_FILETIME64;
    hrErrorCode : HRESULT;
END_VAR
_n := __FS_JR('ft', sFT);
DecodeFileTime := _n >= 0;
IF DecodeFileTime THEN nFT := LINT_TO_ULINT(_n); ELSE hrErrorCode := -2147467259; END_IF
END_METHOD
END_FUNCTION_BLOCK

// Turns a PLC variable into JSON by its type, and JSON back into a variable.
FUNCTION_BLOCK FB_JsonReadWriteDataType
${method('AddJsonValueFromSymbol : BOOL', 'VAR_IN_OUT\n    fbWriter : FB_JsonSaxWriter;\nEND_VAR\n' + SYMBOL + '\n' + HR, `AddJsonValueFromSymbol := __FS_JW('symValue', fbWriter, '', sDatatype, pData) <> 0;\nIF NOT AddJsonValueFromSymbol THEN hrErrorCode := -2147467259; END_IF`)}${method('AddJsonKeyValueFromSymbol : BOOL', 'VAR_IN_OUT\n    fbWriter : FB_JsonSaxWriter;\nEND_VAR\n' + cref('sKey', 'sDatatype') + '\n' + input('nData : UDINT', 'pData : PVOID') + '\n' + HR, `AddJsonKeyValueFromSymbol := __FS_JW('symKeyValue', fbWriter, sKey, sDatatype, pData) <> 0;\nIF NOT AddJsonKeyValueFromSymbol THEN hrErrorCode := -2147467259; END_IF`)}${method('AddJsonKeyPropertiesFromSymbol : BOOL', 'VAR_IN_OUT\n    fbWriter : FB_JsonSaxWriter;\nEND_VAR\n' + cref('sKey', 'sDatatype', 'sProperties') + '\n' + HR, `AddJsonKeyPropertiesFromSymbol := __FS_JW('symKeyProps', fbWriter, sKey, sDatatype, sProperties) <> 0;\nIF NOT AddJsonKeyPropertiesFromSymbol THEN hrErrorCode := -2147467259; END_IF`)}${method('GetJsonStringFromSymbol : STRING(255)', SYMBOL + '\n' + HR, `GetJsonStringFromSymbol := __FS_JS_S('json', sDatatype, pData);`)}${method('GetSizeJsonStringFromSymbol : UDINT', SYMBOL + '\n' + HR, `GetSizeJsonStringFromSymbol := __FS_JS('jsonSize', sDatatype, pData);`)}${method('CopyJsonStringFromSymbol : UDINT', SYMBOL + '\n' + cref('pDoc') + '\n' + input('nDoc : UDINT') + '\n' + HR, `CopyJsonStringFromSymbol := __FS_JS('copyJson', sDatatype, pData, ADR(pDoc), nDoc);`)}${method('GetJsonStringFromSymbolProperties : STRING(255)', cref('sDatatype', 'sProperties') + '\n' + HR, `GetJsonStringFromSymbolProperties := __FS_JS_S('props', sDatatype, sProperties);`)}${method('CopyJsonStringFromSymbolProperties : UDINT', cref('sDatatype', 'sProperties', 'pDoc') + '\n' + input('nDoc : UDINT') + '\n' + HR, `CopyJsonStringFromSymbolProperties := __FS_JS('copyProps', sDatatype, sProperties, ADR(pDoc), nDoc);`)}${method('SetSymbolFromJson : BOOL', cref('sJson', 'sDatatype') + '\n' + input('nData : UDINT', 'pData : PVOID') + '\n' + HR, `SetSymbolFromJson := __FS_JS('set', sDatatype, pData, sJson) <> 0;\nIF NOT SetSymbolFromJson THEN hrErrorCode := -2147467259; END_IF`)}${method('GetDataTypeNameByAddress : STRING', input('nData : UDINT', 'pData : PVOID') + '\n' + HR, `GetDataTypeNameByAddress := __FS_JS_S('typeName', '', pData);`)}${
method('GetSymbolNameByAddress : STRING(255)', input('nData : UDINT', 'pData : PVOID') + '\n' + HR, `GetSymbolNameByAddress := __FS_JS_S('symName', '', pData);\nIF GetSymbolNameByAddress = '' THEN hrErrorCode := -2147467259; END_IF`)}${
method('CopySymbolNameByAddress : UDINT', input('nData : UDINT', 'pData : PVOID') + '\nVAR_IN_OUT CONSTANT\n    sName : STRING;\nEND_VAR\n' + input('nName : UDINT') + '\n' + HR, `CopySymbolNameByAddress := __FS_JS('copySymName', '', pData, ADR(sName), nName);\nIF CopySymbolNameByAddress = 0 THEN hrErrorCode := -2147467259; END_IF`)}END_FUNCTION_BLOCK
`
