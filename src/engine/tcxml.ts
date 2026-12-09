// Reading and writing TwinCAT 3 PLC object files: .TcPOU, .TcGVL, .TcDUT, .TcIO.
// TwinCAT keeps the declaration and the body of every POU, method and property in
// separate CDATA blocks. FirstScan works on one text per object, so on import
// the pieces are joined with END_METHOD / END_FUNCTION_BLOCK markers and on
// export they are cut apart again.

import { lex } from './lexer'

export interface XmlNode { tag: string; attrs: Record<string, string>; children: XmlNode[]; text: string }

const decodeEntities = (s: string) => s.replace(/&(#x?[0-9a-fA-F]+|lt|gt|amp|quot|apos);/g, (_, e: string) => {
  if (e === 'lt') return '<'
  if (e === 'gt') return '>'
  if (e === 'amp') return '&'
  if (e === 'quot') return '"'
  if (e === 'apos') return "'"
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
  return String.fromCodePoint(code)
})

/** A small XML reader: enough for TwinCAT's object files, and the same in Node and the browser. */
export function parseXml(src: string): XmlNode | null {
  const root: XmlNode = { tag: '#root', attrs: {}, children: [], text: '' }
  const stack: XmlNode[] = [root]
  let i = 0
  const n = src.length
  while (i < n) {
    const lt = src.indexOf('<', i)
    if (lt < 0) { stack[stack.length - 1].text += decodeEntities(src.slice(i)); break }
    if (lt > i) stack[stack.length - 1].text += decodeEntities(src.slice(i, lt))
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt)
      if (end < 0) return null
      stack[stack.length - 1].text += src.slice(lt + 9, end)
      i = end + 3
    } else if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt)
      if (end < 0) return null
      i = end + 3
    } else if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt)
      if (end < 0) return null
      i = end + 2
    } else if (src.startsWith('<!', lt)) {
      const end = src.indexOf('>', lt)
      if (end < 0) return null
      i = end + 1
    } else if (src[lt + 1] === '/') {
      const end = src.indexOf('>', lt)
      if (end < 0) return null
      if (stack.length > 1) stack.pop()
      i = end + 1
    } else {
      // opening tag; attribute values may contain ">"
      let j = lt + 1
      let quote = ''
      while (j < n) {
        const ch = src[j]
        if (quote) { if (ch === quote) quote = '' }
        else if (ch === '"' || ch === "'") quote = ch
        else if (ch === '>') break
        j++
      }
      if (j >= n) return null
      let inner = src.slice(lt + 1, j)
      const selfClose = inner.endsWith('/')
      if (selfClose) inner = inner.slice(0, -1)
      const m = /^([^\s]+)/.exec(inner)
      if (!m) return null
      const node: XmlNode = { tag: m[1], attrs: {}, children: [], text: '' }
      const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g
      let a: RegExpExecArray | null
      while ((a = re.exec(inner.slice(m[1].length)))) node.attrs[a[1]] = decodeEntities(a[3] ?? a[4] ?? '')
      stack[stack.length - 1].children.push(node)
      if (!selfClose) stack.push(node)
      i = j + 1
    }
  }
  return root.children[0] ?? null
}

const child = (n: XmlNode | undefined, tag: string) => n?.children.find(c => c.tag === tag)
const kids = (n: XmlNode, tag: string) => n.children.filter(c => c.tag === tag)

export type UnitKind = 'pou' | 'gvl' | 'dut' | 'itf'
/** A part of a TwinCAT object inside the joined text: "FB_Lamp.Reset (Impl)" starting at a line. */
export interface UnitPart { line: number; label: string }
export interface ImportedUnit { name: string; kind: UnitKind; text: string; warnings: string[]; parts: UnitPart[] }

/** Builds the joined text and notes the first line of every declaration and implementation. */
class Joiner {
  text = ''
  parts: UnitPart[] = []
  add(chunk: string, label?: string) {
    if (label && chunk) this.parts.push({ line: this.text.split('\n').length, label })
    this.text += chunk
  }
}

/** Where a line of a unit's text sits in the original TwinCAT object. */
export function locate(parts: UnitPart[], line: number): { label: string; line: number } | null {
  let hit: UnitPart | null = null
  for (const p of parts) if (p.line <= line) hit = p
  return hit ? { label: hit.label, line: line - hit.line + 1 } : null
}

const LANG_NAMES: Record<string, string> = {
  NWL: 'ladder or function block diagram', LD: 'ladder', FBD: 'function block diagram', CFC: 'CFC',
  SFC: 'sequential function chart', IL: 'instruction list', UML: 'UML',
}

function implText(owner: XmlNode, what: string, warnings: string[]): string {
  const impl = child(owner, 'Implementation')
  if (!impl) return ''
  const st = child(impl, 'ST')
  if (st) return st.text
  const other = impl.children[0]
  if (other) warnings.push(`${what} is written in ${LANG_NAMES[other.tag] ?? other.tag}. FirstScan only runs Structured Text, so its body was left empty.`)
  return ''
}

const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/^﻿/, '')
const block = (s: string) => { const t = tidy(s).replace(/\s+$/, ''); return t ? t + '\n' : '' }

function membersText(j: Joiner, owner: XmlNode, ownerName: string, warnings: string[], isInterface: boolean) {
  for (const c of owner.children) {
    const full = `${ownerName}.${c.attrs.Name}`
    if (c.tag === 'Method') {
      j.add('\n')
      j.add(block(child(c, 'Declaration')?.text ?? `METHOD ${c.attrs.Name}`), `${full} (Decl)`)
      if (!isInterface) j.add(block(implText(c, `Method ${full}`, warnings)), `${full} (Impl)`)
      j.add('END_METHOD\n')
    } else if (c.tag === 'Property') {
      j.add('\n')
      j.add(block(child(c, 'Declaration')?.text ?? `PROPERTY ${c.attrs.Name} : INT`), `${full} (Decl)`)
      for (const acc of ['Get', 'Set'] as const) {
        const a = child(c, acc)
        if (!a) continue
        j.add(acc.toUpperCase() + '\n')
        j.add(block(child(a, 'Declaration')?.text ?? ''), `${full}.${acc} (Decl)`)
        if (!isInterface) j.add(block(implText(a, `Property ${full}`, warnings)), `${full}.${acc} (Impl)`)
        j.add(`END_${acc.toUpperCase()}\n`)
      }
      j.add('END_PROPERTY\n')
    } else if (c.tag === 'Action') {
      j.add(`\nACTION ${c.attrs.Name}:\n`)
      j.add(block(implText(c, `Action ${full}`, warnings)), `${full} (Impl)`)
      j.add('END_ACTION\n')
    } else if (c.tag === 'Transition') {
      warnings.push(`Transition ${full} was skipped. Transitions belong to SFC, which FirstScan does not run.`)
    }
  }
}

/** Turn one TwinCAT object file into a FirstScan text unit. */
export function importTcFile(xml: string, fileName = ''): ImportedUnit | { error: string } {
  const root = parseXml(xml)
  if (!root || root.tag !== 'TcPlcObject') return { error: `${fileName || 'This file'} is not a TwinCAT PLC object file (no <TcPlcObject> inside).` }
  const warnings: string[] = []
  const pou = child(root, 'POU')
  if (pou) {
    const name = pou.attrs.Name
    const decl = block(child(pou, 'Declaration')?.text ?? '')
    const first = lex(decl).toks.find(t => t.k === 'kw' && (t.v === 'function_block' || t.v === 'program' || t.v === 'function'))
    const endKw = first?.v === 'program' ? 'END_PROGRAM' : first?.v === 'function' ? 'END_FUNCTION' : 'END_FUNCTION_BLOCK'
    const j = new Joiner()
    j.add(decl, `${name} (Decl)`)
    j.add(block(implText(pou, name, warnings)), `${name} (Impl)`)
    membersText(j, pou, name, warnings, false)
    j.add(endKw + '\n')
    return { name, kind: 'pou', text: j.text, warnings, parts: j.parts }
  }
  const gvl = child(root, 'GVL')
  if (gvl) return { name: gvl.attrs.Name, kind: 'gvl', text: block(child(gvl, 'Declaration')?.text ?? ''), warnings, parts: [{ line: 1, label: `${gvl.attrs.Name} (Decl)` }] }
  const dut = child(root, 'DUT')
  if (dut) return { name: dut.attrs.Name, kind: 'dut', text: block(child(dut, 'Declaration')?.text ?? ''), warnings, parts: [{ line: 1, label: `${dut.attrs.Name} (Decl)` }] }
  const itf = child(root, 'Itf')
  if (itf) {
    const name = itf.attrs.Name
    const j = new Joiner()
    j.add(block(child(itf, 'Declaration')?.text ?? `INTERFACE ${name}`), `${name} (Decl)`)
    membersText(j, itf, name, warnings, true)
    j.add('END_INTERFACE\n')
    return { name, kind: 'itf', text: j.text, warnings, parts: j.parts }
  }
  return { error: `${fileName || 'This file'} holds a TwinCAT object FirstScan does not read (${root.children[0]?.tag ?? 'empty'}).` }
}

export interface PlcprojInfo {
  /** The names the project goes by when another project refers to it as a library. */
  names: string[]
  /** The name its own code may write before its names: TcoCore in TcoCore.TcoTask. */
  namespace: string
  /** The libraries it refers to. */
  refs: { name: string; namespace: string }[]
}

/** What a .plcproj says about the project as a library, and which libraries it refers to. */
export function plcprojInfo(xml: string): PlcprojInfo {
  const one = (tag: string) => { const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml); return m ? decodeEntities(m[1]).trim() : '' }
  const title = one('Title'), name = one('Name'), dflt = one('DefaultNamespace'), placeholder = one('Placeholder')
  const refs: PlcprojInfo['refs'] = []
  const re = /<(PlaceholderReference|LibraryReference)\s+Include="([^"]+)"\s*(?:\/>|>([\s\S]*?)<\/\1>)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    // "TcoCore" or "Tc2_EtherCAT,newest,Beckhoff Automation GmbH"
    const lib = decodeEntities(m[2]).split(',')[0].trim()
    const ns = /<Namespace>([^<]*)<\/Namespace>/.exec(m[3] ?? '')
    if (lib && !refs.some(r => r.name.toLowerCase() === lib.toLowerCase())) refs.push({ name: lib, namespace: (ns ? decodeEntities(ns[1]).trim() : '') || lib })
  }
  return { names: [...new Set([title, name, placeholder, dflt].filter(Boolean))], namespace: dflt || title || name, refs }
}

/** The PLC object files a .plcproj lists, in project order, without those excluded from the build. */
export function plcprojFiles(xml: string): string[] {
  const out: string[] = []
  const re = /<Compile\s+Include="([^"]+)"\s*(?:\/>|>([\s\S]*?)<\/Compile>)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    if (m[2] && /<ExcludeFromBuild>\s*true\s*<\/ExcludeFromBuild>/i.test(m[2])) continue
    out.push(decodeEntities(m[1]).replace(/\\/g, '/'))
  }
  return out
}

void kids

// ───────── export ─────────
import { parseFile } from './parser'
import type { MethodDecl, PropertyDecl } from './ast'

export interface ExportedFile { path: string; xml: string }

const guid = () => {
  const b = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b)
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `{${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}}`
}
const cdata = (t: string) => `<![CDATA[${t.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`
const attr = (t: string) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const wrap = (inner: string) => `<?xml version="1.0" encoding="utf-8"?>\n<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4024.12">\n${inner}</TcPlcObject>\n`
const trimBlock = (t: string) => t.replace(/^\s*\n/, '').replace(/\s+$/, '')

function methodXml(text: string, m: MethodDecl, indent: string, withBody: boolean): string {
  const decl = trimBlock(text.slice(m.range.declStart, m.range.declEnd))
  const impl = trimBlock(text.slice(m.range.implStart, m.range.implEnd))
  if (m.kind === 'action') {
    return `${indent}<Action Name="${attr(m.raw)}" Id="${guid()}">\n${indent}  <Implementation>\n${indent}    <ST>${cdata(impl)}</ST>\n${indent}  </Implementation>\n${indent}</Action>\n`
  }
  return `${indent}<Method Name="${attr(m.raw)}" Id="${guid()}">\n${indent}  <Declaration>${cdata(decl)}</Declaration>\n`
    + (withBody ? `${indent}  <Implementation>\n${indent}    <ST>${cdata(impl)}</ST>\n${indent}  </Implementation>\n` : '')
    + `${indent}</Method>\n`
}

function propertyXml(text: string, p: PropertyDecl, indent: string, withBody: boolean): string {
  const decl = trimBlock(text.slice(p.start, p.declEnd)).replace(/;$/, '')
  let out = `${indent}<Property Name="${attr(p.raw)}" Id="${guid()}">\n${indent}  <Declaration>${cdata(decl)}</Declaration>\n`
  for (const acc of ['get', 'set'] as const) {
    const part = p[acc]
    if (!part) continue
    const Tag = acc === 'get' ? 'Get' : 'Set'
    const d = trimBlock(text.slice(part.range.declStart, part.range.declEnd)) || 'VAR\nEND_VAR'
    const impl = trimBlock(text.slice(part.range.implStart, part.range.implEnd))
    out += `${indent}  <${Tag} Name="${Tag}" Id="${guid()}">\n${indent}    <Declaration>${cdata(d + '\n')}</Declaration>\n`
      + (withBody ? `${indent}    <Implementation>\n${indent}      <ST>${cdata(impl)}</ST>\n${indent}    </Implementation>\n` : '')
      + `${indent}  </${Tag}>\n`
  }
  return out + `${indent}</Property>\n`
}

/**
 * Turn one FirstScan text unit into TwinCAT object files. A unit may hold
 * several objects (a struct and a program, say); each gets its own file,
 * in the folder TwinCAT projects usually keep it in.
 */
export function exportUnit(name: string, text: string): ExportedFile[] {
  const { decls } = parseFile(text, 0, name)
  const out: ExportedFile[] = []
  const gvlParts: string[] = []
  let prevEnd = 0
  for (const d of decls) {
    if (d.k === 'pou') {
      // comments above the POU keyword belong to its declaration
      const lead = text.slice(prevEnd, d.range.declStart)
      const leadComment = /\S/.test(lead) && /^\s*(\/\/|\(\*)/.test(lead) ? trimBlock(lead) + '\n' : ''
      let decl = trimBlock(text.slice(d.range.declStart, d.range.declEnd))
      if (d.implicit) decl = `PROGRAM ${d.raw}\n${decl}`
      const impl = trimBlock(text.slice(d.range.implStart, d.range.implEnd))
      let body = `  <POU Name="${attr(d.raw)}" Id="${guid()}" SpecialFunc="None">\n    <Declaration>${cdata(leadComment + decl + '\n')}</Declaration>\n`
        + `    <Implementation>\n      <ST>${cdata(impl)}</ST>\n    </Implementation>\n`
      for (const p of d.properties) body += propertyXml(text, p, '    ', true)
      for (const m of d.methods) body += methodXml(text, m, '    ', true)
      body += '  </POU>\n'
      out.push({ path: `POUs/${d.raw}.TcPOU`, xml: wrap(body) })
      prevEnd = d.end
    } else if (d.k === 'type') {
      let decl = trimBlock(text.slice(d.start, d.end))
      if (!/\bTYPE\b/i.test(decl.replace(/\{[^}]*\}/g, '').slice(0, 12))) decl = 'TYPE ' + decl
      if (!/END_TYPE\s*$/i.test(decl)) decl += '\nEND_TYPE'
      out.push({ path: `DUTs/${d.raw}.TcDUT`, xml: wrap(`  <DUT Name="${attr(d.raw)}" Id="${guid()}">\n    <Declaration>${cdata(decl + '\n')}</Declaration>\n  </DUT>\n`) })
      prevEnd = d.end
    } else if (d.k === 'gvl') {
      const lead = text.slice(prevEnd, d.start)
      gvlParts.push((/^\s*(\/\/|\(\*)/.test(lead) ? trimBlock(lead) + '\n' : '') + trimBlock(text.slice(d.start, d.end)))
      prevEnd = d.end
    } else {
      const firstMember = Math.min(...d.methods.map(m => m.range.declStart), ...d.properties.map(p => p.start), d.end)
      const decl = trimBlock(text.slice(d.start, firstMember)).replace(/\s*END_INTERFACE\s*$/i, '')
      let body = `  <Itf Name="${attr(d.raw)}" Id="${guid()}">\n    <Declaration>${cdata(decl + '\n')}</Declaration>\n`
      for (const m of d.methods) body += methodXml(text, m, '    ', false)
      for (const p of d.properties) body += propertyXml(text, p, '    ', false)
      body += '  </Itf>\n'
      out.push({ path: `ITFs/${d.raw}.TcIO`, xml: wrap(body) })
      prevEnd = d.end
    }
  }
  if (gvlParts.length) {
    out.push({ path: `GVLs/${name}.TcGVL`, xml: wrap(`  <GVL Name="${attr(name)}" Id="${guid()}">\n    <Declaration>${cdata(gvlParts.join('\n\n') + '\n')}</Declaration>\n  </GVL>\n`) })
  }
  return out
}
