// FirstScan's own version of FB_XmlDomParser from Beckhoff's Tc3_JsonXml library: an XML
// document read into a tree, walked, changed and written out again. The methods have the
// names, inputs and results Beckhoff documents. No Beckhoff code is used.
//
// The reader takes elements, attributes, text, CDATA and the usual entities; comments, the
// XML declaration and a DOCTYPE are passed over. The writer writes the tree without line
// breaks or indentation.

import type { Compiler } from '../compiler'
import { Ref, T, strType, type Frame, type Obj } from '../types'
import { fn, native, type NativeDef } from './natives'

interface XNode { id: number; name: string; attrs: XAttr[]; children: XNode[]; text: string; cdata: boolean; parent: XNode | null }
interface XAttr { id: number; name: string; value: string; owner: XNode }

/** One FB_XmlDomParser: its document and what its handles (SXmlNode, SXmlAttribute, SXmlIterator) stand for. */
interface Dom {
  doc: XNode
  nodes: Map<number, XNode>
  attrs: Map<number, XAttr>
  /** What an iterator walks over. Its handle is the number of the list times ITER plus the place in it. */
  lists: Map<number, (XNode | XAttr)[]>
  next: number
}
const ITER = 1048576
const MAX_LISTS = 2048

function fresh(): Dom {
  const d: Dom = { doc: null as unknown as XNode, nodes: new Map(), attrs: new Map(), lists: new Map(), next: 1 }
  d.doc = node(d, '', null)
  return d
}
function node(d: Dom, name: string, parent: XNode | null): XNode {
  const n: XNode = { id: d.next++, name, attrs: [], children: [], text: '', cdata: false, parent }
  d.nodes.set(n.id, n)
  return n
}
function attr(d: Dom, owner: XNode, name: string, value: string): XAttr {
  const a: XAttr = { id: d.next++, name, value, owner }
  d.attrs.set(a.id, a)
  return a
}
const dom = (self: Obj): Dom => native(self, fresh)

// ───────── reading ─────────

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s: string) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e: string) =>
  e[0] === '#' ? String.fromCharCode(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e] ?? all)
const encode = (s: string, quote: boolean) => s.replace(/[&<>"]/g, ch => (ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : quote ? '&quot;' : ch))

/** Reads a document into a fresh tree. Null when the text is not well-formed. */
function parse(text: string): Dom | null {
  const d = fresh()
  let cur = d.doc
  let i = 0
  const n = text.length
  while (i < n) {
    if (text[i] !== '<') {
      const end = text.indexOf('<', i)
      const piece = text.slice(i, end < 0 ? n : end)
      if (cur !== d.doc && piece.trim()) cur.text += decode(piece)
      else if (cur === d.doc && piece.trim()) return null            // text outside the root element
      i = end < 0 ? n : end
      continue
    }
    if (text.startsWith('<!--', i)) { const e = text.indexOf('-->', i); if (e < 0) return null; i = e + 3; continue }
    if (text.startsWith('<![CDATA[', i)) { const e = text.indexOf(']]>', i); if (e < 0 || cur === d.doc) return null; cur.text += text.slice(i + 9, e); cur.cdata = true; i = e + 3; continue }
    if (text.startsWith('<?', i)) { const e = text.indexOf('?>', i); if (e < 0) return null; i = e + 2; continue }
    if (text.startsWith('<!', i)) { const e = text.indexOf('>', i); if (e < 0) return null; i = e + 1; continue }
    if (text[i + 1] === '/') {
      const e = text.indexOf('>', i)
      if (e < 0 || cur === d.doc || text.slice(i + 2, e).trim() !== cur.name) return null
      cur = cur.parent!
      i = e + 1
      continue
    }
    const m = /^<([^\s/>=]+)/.exec(text.slice(i, i + 300))
    if (!m) return null
    const el = node(d, m[1], cur)
    cur.children.push(el)
    i += m[0].length
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++
      if (text[i] === '>') { i++; cur = el; break }
      if (text[i] === '/' && text[i + 1] === '>') { i += 2; break }
      const am = /^([^\s/>=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(text.slice(i))
      if (!am) return null
      el.attrs.push(attr(d, el, am[1], decode(am[2] ?? am[3] ?? '')))
      i += am[0].length
    }
  }
  return cur === d.doc ? d : null
}

// ───────── writing ─────────

function write(n: XNode, out: string[]) {
  if (!n.name) { for (const c of n.children) write(c, out); return }
  out.push('<', n.name)
  for (const a of n.attrs) out.push(' ', a.name, '="', encode(a.value, true), '"')
  if (!n.text && !n.children.length) { out.push(' />'); return }
  out.push('>')
  if (n.text) out.push(n.cdata ? `<![CDATA[${n.text}]]>` : encode(n.text, false))
  for (const c of n.children) write(c, out)
  out.push('</', n.name, '>')
}
const xmlOf = (n: XNode) => { const out: string[] = []; write(n, out); return out.join('') }

// ───────── values as text and back ─────────

/** A number the way "%.17g" prints it: all the digits that matter, no zeros at the end. */
function general(x: number, digits: number): string {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'nan' : x < 0 ? '-inf' : 'inf'
  if (x === 0) return '0'
  const exp = Math.floor(Math.log10(Math.abs(x)))
  if (exp < -5 || exp >= digits) return x.toExponential(digits - 1).replace(/\.?0+e/, 'e').replace(/e([+-])(\d)$/, 'e$10$2')
  const s = x.toPrecision(digits)
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s
}
const asBool = (s: string) => /^[1tTyY]/.test(s)
const asInt = (s: string) => { const m = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|\d+)/.exec(s); if (!m) return 0; const v = m[2].toLowerCase().startsWith('0x') ? parseInt(m[2], 16) : Number(m[2]); return m[1] === '-' ? -v : v }
const asReal = (s: string) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0 }
/** What a value of a kind is as text: b bool, i whole number, d LREAL, f REAL, s as it is. */
function textOf(kind: string, v: any): string {
  switch (kind) {
    case 'b': return v ? 'true' : 'false'
    case 'i': return String(Math.trunc(Number(v) || 0))
    case 'd': return general(Number(v) || 0, 17)
    case 'f': return general(Math.fround(Number(v) || 0), 9)
  }
  return String(v ?? '')
}

function copyOut(p: any, room: number, text: string): number {
  if (!(p instanceof Ref) || typeof p.v !== 'string') return 0
  if (text.length + 1 > room) { p.v = ''; return 0 }
  p.v = text
  return text.length + 1
}

// ───────── the operations ─────────

function op(fr: Frame, what: string, a: any, b: any, x: any, y: any, z: any): any {
  const d = dom(fr.self)
  const N = (h: any): XNode | undefined => d.nodes.get(Number(h))
  const A = (h: any): XAttr | undefined => d.attrs.get(Number(h))
  const list = (items: (XNode | XAttr)[]): number => {
    if (d.lists.size >= MAX_LISTS) d.lists.delete(d.lists.keys().next().value as number)
    const id = d.next++
    d.lists.set(id, items)
    return id * ITER
  }
  const at = (h: any): XNode | XAttr | undefined => { const n = Number(h); return d.lists.get(Math.floor(n / ITER))?.[n % ITER] }
  const isNode = (v: XNode | XAttr | undefined): v is XNode => !!v && 'children' in v
  const forget = (n: XNode) => { d.nodes.delete(n.id); for (const t of n.attrs) d.attrs.delete(t.id); for (const c of n.children) forget(c) }
  const copyOf = (src: XNode, parent: XNode): XNode => {
    const n = node(d, src.name, parent)
    n.text = src.text; n.cdata = src.cdata
    for (const t of src.attrs) n.attrs.push(attr(d, n, t.name, t.value))
    for (const c of src.children) n.children.push(copyOf(c, n))
    return n
  }
  const put = (parent: XNode, n: XNode, before?: XNode) => {
    const i = before ? parent.children.indexOf(before) : -1
    if (i >= 0) parent.children.splice(i, 0, n); else parent.children.push(n)
    return n.id
  }
  switch (what) {
    // ── the document ──
    case 'parse': {
      const fresh = parse(String(a))
      if (!fresh) return 0
      Object.assign(d, fresh)
      return d.doc.id
    }
    case 'new': Object.assign(d, fresh()); return 1
    case 'doc': return d.doc.id
    case 'root': return d.doc.children[0]?.id ?? 0
    case 'docLen': return xmlOf(d.doc).length
    case 'copyDoc': return copyOut(a, Number(b), xmlOf(d.doc))
    // ── a node: a = node ──
    case 'name': return N(a)?.name ?? ''
    case 'text': return N(a)?.text ?? ''
    case 'textLen': return N(a)?.text.length ?? 0
    case 'copyText': { const n = N(a); return n ? copyOut(b, Number(x), n.text) : 0 }
    case 'xmlLen': { const n = N(a); return n ? xmlOf(n).length : 0 }
    case 'copyXml': { const n = N(a); return n ? copyOut(b, Number(x), xmlOf(n)) : 0 }
    case 'asBool': return asBool(N(a)?.text ?? '') ? 1 : 0
    case 'asInt': return asInt(N(a)?.text ?? '')
    case 'asReal': return asReal(N(a)?.text ?? '')
    // b = name ('' for any)
    case 'child': { const n = N(a); return n?.children.find(c => !b || c.name === String(b))?.id ?? 0 }
    // b = attribute name, x = its value, y = the child's name ('' for any)
    case 'childByAttr': { const n = N(a); return n?.children.find(c => (!y || c.name === String(y)) && c.attrs.some(t => t.name === String(b) && t.value === String(x)))?.id ?? 0 }
    case 'byPath': {
      let n = N(a)
      for (const part of String(b).split('/')) {
        if (!n) break
        if (part === '' || part === '.') continue
        n = part === '..' ? n.parent ?? undefined : n.children.find(c => c.name === part)
      }
      return n && n !== N(a) ? n.id : 0
    }
    case 'sibling': { const n = N(a); const sibs = n?.parent?.children ?? []; return sibs.slice(sibs.indexOf(n!) + 1).find(c => !b || c.name === String(b))?.id ?? 0 }
    // b = name, x = text, y = cdata?, z = the node to put it before
    case 'append': {
      const p = N(a)
      if (!p || !b) return 0
      const n = node(d, String(b), p)
      n.text = String(x ?? ''); n.cdata = !!y
      return put(p, n, N(z))
    }
    // b = the node to copy, x = the node to put it before
    case 'appendCopy': { const p = N(a), src = N(b); return p && src ? put(p, copyOf(src, p), N(x)) : 0 }
    case 'setText': { const n = N(a); if (!n || n === d.doc) return 0; n.text = String(b ?? ''); n.cdata = !!x; return n.id }
    case 'remove': {
      const p = N(a), c = b && typeof b === 'string' ? p?.children.find(k => k.name === b) : N(b)
      const i = p && c ? p.children.indexOf(c) : -1
      if (i < 0) return 0
      forget(c!)
      p!.children.splice(i, 1)
      return 1
    }
    // ── attributes: a = node, b = name ──
    case 'attr': return N(a)?.attrs.find(t => t.name === String(b))?.id ?? 0
    // x = value, y = the attribute to put it before
    case 'addAttr': {
      const n = N(a)
      if (!n || n === d.doc || !b) return 0
      const t = attr(d, n, String(b), String(x ?? ''))
      const i = y ? n.attrs.indexOf(A(y)!) : -1
      if (i >= 0) n.attrs.splice(i, 0, t); else n.attrs.push(t)
      return t.id
    }
    // a = attribute
    case 'setAttr': { const t = A(a); if (!t) return 0; t.value = String(b ?? ''); return t.id }
    case 'attrName': return A(a)?.name ?? ''
    case 'attrText': return A(a)?.value ?? ''
    case 'attrLen': return A(a)?.value.length ?? 0
    case 'copyAttr': { const t = A(a); return t ? copyOut(b, Number(x), t.value) : 0 }
    case 'attrBool': return asBool(A(a)?.value ?? '') ? 1 : 0
    case 'attrInt': return asInt(A(a)?.value ?? '')
    case 'attrReal': return asReal(A(a)?.value ?? '')
    case 'nextAttr': { const t = A(a); return t ? t.owner.attrs[t.owner.attrs.indexOf(t) + 1]?.id ?? 0 : 0 }
    // ── iterators ──
    // a = node, b = name ('' for all children)
    case 'begin': { const n = N(a); return n ? list(n.children.filter(c => !b || c.name === String(b))) : 0 }
    case 'attrBegin': { const n = N(a); return n ? list([...n.attrs]) : 0 }
    case 'isEnd': return at(a) ? 0 : 1
    case 'next': return at(a) ? Number(a) + 1 : Number(a)
    case 'nextByName': {
      const h = Number(a), items = d.lists.get(Math.floor(h / ITER)) ?? []
      let i = (h % ITER) + 1
      while (i < items.length && !(isNode(items[i]) && (items[i] as XNode).name === String(b))) i++
      return Math.floor(h / ITER) * ITER + Math.min(i, items.length)
    }
    case 'node': { const v = at(a); return isNode(v) ? v.id : 0 }
    case 'attrAt': { const v = at(a); return v && !isNode(v) ? v.id : 0 }
    case 'clear': return d.lists.delete(Math.floor(Number(a) / ITER)) ? 1 : 0
  }
  return 0
}

const ARGS = ['op', 'a', 'b', 'c', 'd', 'e']
const run = (fr: Frame, _c: Compiler, what: string, a: any, b: any, x: any, y: any, z: any) => op(fr, what, a, b, x, y, z)
export const XML_NATIVES: Record<string, NativeDef> = {
  __fs_xml: fn('__FS_XML', ARGS, 'sxxxxx', T.LINT, (fr, c, what, a, b, x, y, z) => Number(run(fr, c, what, a, b, x, y, z)) || 0, 1),
  __fs_xml_s: fn('__FS_XML_S', ARGS, 'sxxxxx', strType(255), (fr, c, what, a, b, x, y, z) => String(run(fr, c, what, a, b, x, y, z)), 1),
  __fs_xml_r: fn('__FS_XML_R', ARGS, 'sxxxxx', T.LREAL, (fr, c, what, a, b, x, y, z) => Number(run(fr, c, what, a, b, x, y, z)) || 0, 1),
  // a value as the text an attribute or a node gets: kind b, i, d (LREAL) or f (REAL)
  __fs_xml_t: fn('__FS_XML_T', ['kind', 'v'], 'sx', strType(255), (_fr, _c, kind: string, v: any) => textOf(kind, v)),
}

// ───────── the Structured Text ─────────

const cref = (...names: string[]) => `VAR_IN_OUT CONSTANT\n${names.map(n => `    ${n} : STRING;`).join('\n')}\nEND_VAR`
const input = (...decls: string[]) => `VAR_INPUT\n${decls.map(d => `    ${d};`).join('\n')}\nEND_VAR`
const method = (head: string, decl: string, body: string) => `\nMETHOD ${head}\n${decl ? decl + '\n' : ''}${body}\nEND_METHOD\n`

const NODE = 'n : SXmlNode', ATTR = 'a : SXmlAttribute', IT = 'it : SXmlIterator'
/** The number types the As… methods come in: [suffix, type, how the text is made, how it is read back]. */
const KINDS: [string, string, string, string][] = [
  ['Bool', 'BOOL', `__FS_XML_T('b', value)`, '<> 0'],
  ['Double', 'LREAL', `__FS_XML_T('d', value)`, ''],
  ['Float', 'REAL', `__FS_XML_T('f', value)`, ''],
  ['Int', 'DINT', `__FS_XML_T('i', value)`, ''],
  ['Lint', 'LINT', `__FS_XML_T('i', value)`, ''],
  ['Uint', 'UDINT', `__FS_XML_T('i', value)`, ''],
  ['Ulint', 'ULINT', `__FS_XML_T('i', value)`, ''],
]
const readAs = (suffix: string, type: string, node: boolean, h: string) => {
  const p = node ? 'as' : 'attr'
  if (suffix === 'Bool') return `__FS_XML('${p}Bool', ${h}) <> 0`
  if (suffix === 'Double') return `__FS_XML_R('${p}Real', ${h})`
  if (suffix === 'Float') return `LREAL_TO_REAL(__FS_XML_R('${p}Real', ${h}))`
  return `LINT_TO_${type}(__FS_XML('${p}Int', ${h}))`
}
const H = (call: string) => `LINT_TO_ULINT(${call})`

/** [method, return type, parameters, what it gives]. */
const METHODS: [string, string, string, string][] = [
  // the document
  ['ParseDocument', 'SXmlNode', cref('sXml'), H(`__FS_XML('parse', sXml)`)],
  ['NewDocument', 'BOOL', '', `__FS_XML('new') <> 0`],
  ['GetDocumentNode', 'SXmlNode', '', H(`__FS_XML('doc')`)],
  ['GetRootNode', 'SXmlNode', '', H(`__FS_XML('root')`)],
  ['GetDocumentLength', 'UDINT', '', `LINT_TO_UDINT(__FS_XML('docLen'))`],
  ['CopyDocument', 'UDINT', cref('sXml') + '\n' + input('nXml : UDINT'), `LINT_TO_UDINT(__FS_XML('copyDoc', ADR(sXml), nXml))`],
  // a node
  ['NodeName', 'STRING', input(NODE), `__FS_XML_S('name', n)`],
  ['NodeText', 'STRING(255)', input(NODE), `__FS_XML_S('text', n)`],
  ['GetNodeTextLength', 'UDINT', input(NODE), `LINT_TO_UDINT(__FS_XML('textLen', n))`],
  ['CopyNodeText', 'UDINT', input(NODE) + '\n' + cref('sXml') + '\n' + input('nXml : UDINT'), `LINT_TO_UDINT(__FS_XML('copyText', n, ADR(sXml), nXml))`],
  ['GetNodeXmlLength', 'UDINT', input(NODE), `LINT_TO_UDINT(__FS_XML('xmlLen', n))`],
  ['CopyNodeXml', 'UDINT', input('a : SXmlNode') + '\n' + cref('sXml') + '\n' + input('nXml : UDINT'), `LINT_TO_UDINT(__FS_XML('copyXml', a, ADR(sXml), nXml))`],
  ...KINDS.map(([s, t]) => [`NodeAs${s}`, t, input(NODE), readAs(s, t, true, 'n')] as [string, string, string, string]),
  // finding nodes
  ['Child', 'SXmlNode', input(NODE), H(`__FS_XML('child', n, '')`)],
  ['ChildByName', 'SXmlNode', input(NODE) + '\n' + cref('name'), H(`__FS_XML('child', n, name)`)],
  ['ChildByAttribute', 'SXmlNode', input(NODE) + '\n' + cref('attr', 'value'), H(`__FS_XML('childByAttr', n, attr, value, '')`)],
  ['ChildByAttributeAndName', 'SXmlNode', input(NODE) + '\n' + cref('attr', 'value', 'child'), H(`__FS_XML('childByAttr', n, attr, value, child)`)],
  ['FirstNodeByPath', 'SXmlNode', input(NODE, 'path : STRING'), H(`__FS_XML('byPath', n, path)`)],
  ['NextSibling', 'SXmlNode', input(NODE), H(`__FS_XML('sibling', n, '')`)],
  ['NextSiblingByName', 'SXmlNode', input(NODE) + '\n' + cref('name'), H(`__FS_XML('sibling', n, name)`)],
  // adding and changing nodes
  ['AppendNode', 'SXmlNode', input(NODE) + '\n' + cref('name'), H(`__FS_XML('append', n, name, '', FALSE, 0)`)],
  ['AppendChild', 'SXmlNode', input(NODE) + '\n' + cref('name', 'value') + '\n' + input('cdata : BOOL'), H(`__FS_XML('append', n, name, value, cdata, 0)`)],
  ...KINDS.map(([s, t, make]) => [`AppendChildAs${s}`, 'SXmlNode', input(NODE) + '\n' + cref('name') + '\n' + input(`value : ${t}`), H(`__FS_XML('append', n, name, ${make}, FALSE, 0)`)] as [string, string, string, string]),
  ['AppendCopy', 'SXmlNode', input(NODE, 'copy : SXmlNode'), H(`__FS_XML('appendCopy', n, copy, 0)`)],
  ['InsertChild', 'SXmlNode', input(NODE, 'before : SXmlNode') + '\n' + cref('name'), H(`__FS_XML('append', n, name, '', FALSE, before)`)],
  ['InsertCopy', 'SXmlNode', input(NODE, 'before : SXmlNode', 'copy : SXmlNode'), H(`__FS_XML('appendCopy', n, copy, before)`)],
  ['SetChild', 'SXmlNode', input(NODE) + '\n' + cref('value') + '\n' + input('cdata : BOOL'), H(`__FS_XML('setText', n, value, cdata)`)],
  ...KINDS.map(([s, t, make]) => [`SetChildAs${s}`, 'SXmlNode', input(NODE, `value : ${t}`), H(`__FS_XML('setText', n, ${make}, FALSE)`)] as [string, string, string, string]),
  ['RemoveChild', 'BOOL', input(NODE, 'child : SXmlNode'), `__FS_XML('remove', n, child) <> 0`],
  ['RemoveChildByName', 'BOOL', input(NODE) + '\n' + cref('name'), `name <> '' AND_THEN __FS_XML('remove', n, name) <> 0`],
  // attributes
  ['Attribute', 'SXmlAttribute', input(NODE) + '\n' + cref('name'), H(`__FS_XML('attr', n, name)`)],
  ['AttributeName', 'STRING', input(ATTR), `__FS_XML_S('attrName', a)`],
  ['AttributeText', 'STRING(255)', input(ATTR), `__FS_XML_S('attrText', a)`],
  ['GetAttributeTextLength', 'UDINT', input(ATTR), `LINT_TO_UDINT(__FS_XML('attrLen', a))`],
  ['CopyAttributeText', 'UDINT', input(ATTR) + '\n' + cref('sXml') + '\n' + input('nXml : UDINT'), `LINT_TO_UDINT(__FS_XML('copyAttr', a, ADR(sXml), nXml))`],
  ...KINDS.map(([s, t]) => [`AttributeAs${s}`, t, input(ATTR), readAs(s, t, false, 'a')] as [string, string, string, string]),
  ['AppendAttribute', 'SXmlAttribute', input(NODE) + '\n' + cref('name', 'value'), H(`__FS_XML('addAttr', n, name, value, 0)`)],
  ...KINDS.map(([s, t, make]) => [`AppendAttributeAs${s}`, 'SXmlAttribute', input(NODE) + '\n' + cref('name') + '\n' + input(`value : ${t}`), H(`__FS_XML('addAttr', n, name, ${make}, 0)`)] as [string, string, string, string]),
  ['AppendAttributeCopy', 'SXmlAttribute', input(NODE, 'copy : SXmlAttribute'), H(`__FS_XML('addAttr', n, __FS_XML_S('attrName', copy), __FS_XML_S('attrText', copy), 0)`)],
  ['InsertAttribute', 'SXmlAttribute', input(NODE, 'before : SXmlAttribute') + '\n' + cref('name'), H(`__FS_XML('addAttr', n, name, '', before)`)],
  ['InsertAttributeCopy', 'SXmlAttribute', input(NODE, 'before : SXmlAttribute', 'copy : SXmlAttribute'), H(`__FS_XML('addAttr', n, __FS_XML_S('attrName', copy), __FS_XML_S('attrText', copy), before)`)],
  ['SetAttribute', 'SXmlAttribute', input(ATTR) + '\n' + cref('value'), H(`__FS_XML('setAttr', a, value)`)],
  ...KINDS.map(([s, t, make]) => [`SetAttributeAs${s}`, 'SXmlAttribute', input(ATTR, `value : ${t}`), H(`__FS_XML('setAttr', a, ${make})`)] as [string, string, string, string]),
  ['NextAttribute', 'SXmlAttribute', input(ATTR), H(`__FS_XML('nextAttr', a)`)],
  // iterators
  ['Begin', 'SXmlIterator', input(NODE), H(`__FS_XML('begin', n, '')`)],
  ['BeginByName', 'SXmlIterator', input(NODE) + '\n' + cref('name'), H(`__FS_XML('begin', n, name)`)],
  ['AttributeBegin', 'SXmlIterator', input(NODE), H(`__FS_XML('attrBegin', n)`)],
  ['IsEnd', 'BOOL', input(IT), `__FS_XML('isEnd', it) <> 0`],
  ['Next', 'SXmlIterator', input(IT), H(`__FS_XML('next', it)`)],
  ['NextByName', 'SXmlIterator', input(IT) + '\n' + cref('name'), H(`__FS_XML('nextByName', it, name)`)],
  ['Node', 'SXmlNode', input(IT), H(`__FS_XML('node', it)`)],
  ['AttributeFromIterator', 'SXmlAttribute', input(IT), H(`__FS_XML('attrAt', it)`)],
  ['ClearIterator', 'BOOL', input(IT), `__FS_XML('clear', it) <> 0`],
  ['Compare', 'BOOL', input('it1 : SXmlIterator', 'it2 : SXmlIterator'), `it1 = it2`],
]

export const XML_LIB = `
// Reads, changes and writes XML documents. A node, an attribute and an iterator are handles
// that mean something to the block that gave them out; 0 is none.
FUNCTION_BLOCK FB_XmlDomParser
VAR_OUTPUT
    initStatus : HRESULT;
END_VAR
${METHODS.map(([name, ret, decl, call]) => method(`${name} : ${ret}`, decl, `${name} := ${call};`)).join('')}
// The first of the children (with a name: of those called so), and an iterator that goes on from there.
METHOD Children : SXmlNode
VAR_INPUT
    n : SXmlNode;
    it : REFERENCE TO SXmlIterator;
END_VAR
it := LINT_TO_ULINT(__FS_XML('begin', n, ''));
Children := LINT_TO_ULINT(__FS_XML('node', it));
END_METHOD

METHOD ChildrenByName : SXmlNode
VAR_INPUT
    n : SXmlNode;
    it : REFERENCE TO SXmlIterator;
END_VAR
${cref('name')}
it := LINT_TO_ULINT(__FS_XML('begin', n, name));
ChildrenByName := LINT_TO_ULINT(__FS_XML('node', it));
END_METHOD

METHOD Attributes : SXmlAttribute
VAR_INPUT
    n : SXmlNode;
    it : REFERENCE TO SXmlIterator;
END_VAR
it := LINT_TO_ULINT(__FS_XML('attrBegin', n));
Attributes := LINT_TO_ULINT(__FS_XML('attrAt', it));
END_METHOD

// Files are not available here: these two always say no.
METHOD LoadDocumentFromFile : BOOL
${cref('sFile')}
VAR_INPUT
    bExec : REFERENCE TO BOOL;
END_VAR
VAR_OUTPUT
    hrErrorCode : HRESULT;
END_VAR
hrErrorCode := -2147467263;
END_METHOD

METHOD SaveDocumentToFile : BOOL
${cref('sFile')}
VAR_INPUT
    bExec : REFERENCE TO BOOL;
END_VAR
VAR_OUTPUT
    hrErrorCode : HRESULT;
END_VAR
hrErrorCode := -2147467263;
END_METHOD

METHOD SetAdsProvider : BOOL
VAR_INPUT
    oid : OTCID;
END_VAR
SetAdsProvider := FALSE;
END_METHOD
END_FUNCTION_BLOCK
`
