// Saving an edited object back into the TwinCAT file it came from. Only the declarations and bodies
// that were changed are written; ids, folders, drawings in other languages and everything FirstScan
// does not know stay as they are, byte for byte, so a change of one line is a change of one line in
// version control too.

import { lex } from './lexer'
import { accessorXml, exportUnit, attr, block, cdata, child, guid, importTcFile, LANG_NAMES, memberXml, parseXml, st, tidy, type XmlNode } from './tcxml'
import { hintOf, memberKey, SplitError, splitUnit, unclosed, type Hints, type Member, type Piece, type Pieces } from './tcsplit'

/** Why a text cannot be written as a TwinCAT file, in words for the person who wrote it. */
export class SaveError extends Error {
  constructor(message: string, public line = 1) { super(message) }
}

const same = (a: string, b: string) => block(a) === block(b)
/** Some declarations start with an empty line. In the joined text it cannot be told from the space between two methods. */
const emptyTop = (s: string) => /^(?:[ \t]*\r?\n)*/.exec(s)![0]
const sameDecl = (a: string, b: string) => same(a.slice(emptyTop(a).length), b.slice(emptyTop(b).length))
const samePiece = (a?: Piece, b?: Piece) => (!a && !b) || (!!a && !!b && sameDecl(a.decl, b.decl) && same(a.impl, b.impl))

interface Edit { from: number; to: number; text: string }

const declOf = (n: XmlNode) => tidy(child(n, 'Declaration')?.text ?? '')
function implOf(n: XmlNode): { text: string; other?: string } {
  const impl = child(n, 'Implementation')
  const st = child(impl, 'ST')
  if (st) return { text: tidy(st.text) }
  const other = impl?.children[0]?.tag
  return { text: '', other }
}
const pieceOf = (n: XmlNode): Piece => ({ decl: declOf(n), impl: implOf(n).text })
const isMember = (n: XmlNode) => n.tag === 'Method' || n.tag === 'Property' || n.tag === 'Action'

/** The pieces of an object as its file has them. */
function piecesIn(obj: XmlNode): Pieces {
  const members: Member[] = []
  for (const c of obj.children) {
    if (!isMember(c)) continue
    const m: Member = { kind: c.tag as Member['kind'], name: c.attrs.Name, ...(c.tag === 'Property' ? { decl: declOf(c), impl: '' } : pieceOf(c)) }
    const get = child(c, 'Get'), set = child(c, 'Set')
    if (c.tag === 'Property' && get) m.get = pieceOf(get)
    if (c.tag === 'Property' && set) m.set = pieceOf(set)
    members.push(m)
  }
  return { kind: obj.tag === 'Itf' ? 'itf' : 'pou', name: obj.attrs.Name, members, ...pieceOf(obj) }
}

function hintsOf(p: Pieces): Hints {
  const h: Hints = new Map()
  h.set('', hintOf(p.decl, 'unit'))
  for (const m of p.members) {
    h.set(memberKey(m), hintOf(m.decl, 'member'))
    if (m.get) h.set(`${memberKey(m)}.get`, hintOf(m.get.decl, 'accessor'))
    if (m.set) h.set(`${memberKey(m)}.set`, hintOf(m.set.decl, 'accessor'))
  }
  return h
}

/** Turn an edited text into the TwinCAT file it came from, with the edits in it. */
export function saveTcFile(xml: string, text: string): string {
  const root = parseXml(xml)
  const obj = root?.children.find(c => ['POU', 'Itf', 'GVL', 'DUT'].includes(c.tag))
  const before = importTcFile(xml)
  if (!root || !obj || 'error' in before) throw new SaveError('The file on disk is not a TwinCAT object FirstScan can write to')
  text = tidy(text)
  if (text === before.text) return xml

  const edits: Edit[] = []
  const eolIn = (s: string) => (s.includes('\n') ? (s.includes('\r\n') ? '\r\n' : '\n') : null)
  const eol = eolIn(xml) ?? '\n'
  const withEol = (s: string, e: string) => (e === '\n' ? s : s.replace(/\n/g, e))

  /** New text for an element that holds code. What the old text ended with (a line break or not) is kept. */
  const put = (n: XmlNode, code: string) => {
    const end = n.text.trim() ? /\s*$/.exec(n.text)![0] : ''
    const top = n.tag === 'Declaration' && n.text.trim() && !emptyTop(code) ? emptyTop(n.text) : ''
    const e = eolIn(n.text) ?? eol
    const inside = cdata(top + withEol(code.replace(/\s+$/, ''), e) + end)
    if (xml.slice(n.start, n.end).endsWith('/>')) edits.push({ from: n.start, to: n.end, text: xml.slice(n.start, n.end).replace(/\s*\/>$/, '>') + inside + `</${n.tag}>` })
    else edits.push({ from: n.innerStart, to: n.innerEnd, text: inside })
  }
  const insert = (at: number, s: string) => edits.push({ from: at, to: at, text: withEol(s, eol) })
  /** An element together with the line it stands on. */
  const remove = (n: XmlNode) => {
    let from = n.start
    while (from > 0 && (xml[from - 1] === ' ' || xml[from - 1] === '\t')) from--
    let to = n.end
    if (from === 0 || xml[from - 1] === '\n') { if (xml.startsWith('\r\n', to)) to += 2; else if (xml[to] === '\n') to++ } else from = n.start
    edits.push({ from, to, text: '' })
  }
  const setName = (n: XmlNode, name: string) => {
    const open = xml.slice(n.start, n.innerStart)
    const m = /(\sName\s*=\s*)("[^"]*"|'[^']*')/.exec(open)
    if (m) edits.push({ from: n.start + m.index + m[1].length, to: n.start + m.index + m[0].length, text: `"${attr(name)}"` })
  }

  if (obj.tag === 'GVL' || obj.tag === 'DUT') {
    try { unclosed(text) } catch (e) { throw new SaveError((e as SplitError).message, (e as SplitError).line) }
    const words = lex(text).toks.filter(t => t.k === 'kw')
    const wrong = words.find(t => ['program', 'function_block', 'function', 'method'].includes(t.v) || (obj.tag === 'GVL' ? t.v === 'type' : t.v === 'var_global'))
      ?? (obj.tag === 'DUT' ? words.filter(t => t.v === 'type')[1] : undefined)
    if (wrong) throw new SaveError(`${wrong.raw.toUpperCase()} does not belong in ${obj.attrs.Name}. A TwinCAT file holds one object: put another one in a file of its own`, wrong.line)
    const decl = child(obj, 'Declaration')
    if (!decl) throw new SaveError('The file on disk has no declaration to write to')
    put(decl, text)
    if (obj.tag === 'DUT') {
      const toks = lex(text).toks
      const name = toks[toks.findIndex(t => t.k === 'kw' && t.v === 'type') + 1]
      if (name && name.k === 'id' && name.raw !== obj.attrs.Name) setName(obj, name.raw)
    }
    return apply(xml, edits)
  }

  const old = piecesIn(obj)
  let now: Pieces
  try { now = splitUnit(text, hintsOf(old)) } catch (e) {
    if (e instanceof SplitError) throw new SaveError(e.message, e.line)
    throw e
  }
  if (now.kind !== old.kind) throw new SaveError(`${obj.attrs.Name} is ${old.kind === 'itf' ? 'an interface' : 'not an interface'} on disk. Make a new file for ${now.name} instead`)
  const withBody = now.kind === 'pou'
  const stale = new Set<string>()   // bodies whose saved line numbers no longer fit

  const savePiece = (n: XmlNode, was: Piece, is: Piece, name: string, pad: string) => {
    if (!sameDecl(was.decl, is.decl)) {
      const d = child(n, 'Declaration')
      if (d) put(d, is.decl)
      else insert(n.innerStart, `\n${pad}<Declaration>${cdata(is.decl)}</Declaration>`)
    }
    if (withBody && !same(was.impl, is.impl)) {
      const impl = child(n, 'Implementation'), body = child(impl, 'ST')
      stale.add(name.toLowerCase())
      if (body) put(body, is.impl)
      else if (implOf(n).other) throw new SaveError(`The body of ${name} is written in ${LANG_NAMES[implOf(n).other!] ?? implOf(n).other}. Saving Structured Text there would replace the drawing, so FirstScan leaves it alone`)
      else if (impl) edits.push({ from: impl.start, to: impl.end, text: withEol(st(is.impl, pad).trim(), eol) })
      else insert(child(n, 'Declaration')?.end ?? n.innerStart, '\n' + st(is.impl, pad).replace(/\n$/, ''))
    }
  }

  savePiece(obj, old, now, old.name, '    ')
  const renamedUnit = now.name !== old.name
  if (renamedUnit) setName(obj, now.name)

  // ── members: which are still there, which are new, which are gone
  const nodes = new Map(obj.children.filter(isMember).map(c => [memberKey({ kind: c.tag, name: c.attrs.Name }), c]))
  const was = new Map(old.members.map(m => [memberKey(m), m]))
  const gone = old.members.filter(m => !now.members.some(x => memberKey(x) === memberKey(m)))
  const fresh = now.members.filter(m => !was.has(memberKey(m)))
  // one gone and one new of the same kind is a new name: it keeps its id and its folder
  const from = new Map<Member, Member>()
  for (const kind of ['Method', 'Property', 'Action'] as const) {
    const g = gone.filter(m => m.kind === kind), f = fresh.filter(m => m.kind === kind)
    if (g.length === 1 && f.length === 1) from.set(f[0], g[0])
  }
  for (const m of gone) if (![...from.values()].includes(m)) { remove(nodes.get(memberKey(m))!); stale.add(`${old.name}.${m.name}`.toLowerCase()) }

  let after = Math.max(child(obj, 'Declaration')?.end ?? obj.innerStart, child(obj, 'Implementation')?.end ?? 0)
  for (const c of obj.children) if (c.tag === 'Folder') after = Math.max(after, c.end)
  for (const m of now.members) {
    const o = was.get(memberKey(m)) ?? from.get(m)
    if (!o) { insert(after, '\n' + memberXml(m, '    ', withBody).replace(/\n$/, '')); continue }
    const n = nodes.get(memberKey(o))!
    const full = `${old.name}.${o.name}`
    after = n.end
    if (m.name !== o.name) { setName(n, m.name); stale.add(full.toLowerCase()) }
    if (m.kind !== 'Property') { savePiece(n, o, m, full, '      '); continue }
    if (!sameDecl(o.decl, m.decl)) savePiece(n, { decl: o.decl, impl: '' }, { decl: m.decl, impl: '' }, full, '      ')
    let end = child(n, 'Declaration')?.end ?? n.innerStart
    for (const acc of ['Get', 'Set'] as const) {
      const key = acc.toLowerCase() as 'get' | 'set'
      const an = child(n, acc), a = o[key], b = m[key]
      if (samePiece(a, b)) { if (an) end = an.end; continue }
      if (an && !b) { remove(an); stale.add(`${full}.${acc}`.toLowerCase()) }
      else if (an && a && b) { savePiece(an, a, b, `${full}.${acc}`, '        '); end = an.end }
      else if (b) insert(end, '\n' + accessorXml(acc, b, '      ', withBody).replace(/\n$/, ''))
    }
  }

  // TwinCAT notes a number per line of code for its breakpoints. For a body that changed they no longer
  // fit; without them TwinCAT numbers the lines afresh, as it does in projects that do not keep them.
  for (const c of obj.children) {
    if (c.tag !== 'LineIds') continue
    const name = (c.attrs.Name ?? '').toLowerCase()
    if (renamedUnit || stale.has(name) || [...stale].some(s => s !== old.name.toLowerCase() && name.startsWith(s + '.'))) remove(c)
  }

  const out = apply(xml, edits)

  // trust, but verify: what was written has to read back as what was asked for
  const back = parseXml(out)?.children.find(c => c.tag === obj.tag)
  const got = back && piecesIn(back)
  const ok = got && got.name === now.name && sameDecl(got.decl, now.decl) && same(got.impl, now.impl) && got.members.length === now.members.length
    && now.members.every(m => { const g = got.members.find(x => memberKey(x) === memberKey(m)); return !!g && samePiece(g, m) && samePiece(g.get, m.get && { ...m.get, decl: m.get.decl || g.get?.decl || '' }) && samePiece(g.set, m.set && { ...m.set, decl: m.set.decl || g.set?.decl || '' }) })
  if (!ok) throw new SaveError('FirstScan could not write this file without losing something, so it was left as it is. Please report the file that caused it')
  return out
}

function apply(src: string, edits: Edit[]): string {
  // inserts at the same place keep the order they were made in
  const order = edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.from - b.from || a.to - b.to || a.i - b.i)
  let out = '', at = 0
  for (const e of order) {
    if (e.from < at) continue   // inside something that is being replaced as a whole
    out += src.slice(at, e.from) + e.text
    at = e.to
  }
  return out + src.slice(at)
}

/** A new TwinCAT file for a text that has none yet. It has to hold exactly one object. */
export function newTcFile(name: string, text: string): { ext: string; folder: string; name: string; xml: string } {
  const files = exportUnit(name, text)
  if (files.length !== 1) throw new SaveError(files.length ? `This holds ${files.length} objects (${files.slice(0, 4).map(f => f.path.replace(/^.*\/|\.\w+$/g, '')).join(', ')}). A TwinCAT file holds one: put each in a file of its own` : 'There is nothing in this file that TwinCAT knows: start it with PROGRAM, FUNCTION_BLOCK, FUNCTION, INTERFACE, TYPE or VAR_GLOBAL')
  const m = /^(.*)\/([^/]+)\.(\w+)$/.exec(files[0].path)!
  return { folder: m[1], name: m[2], ext: m[3], xml: files[0].xml }
}

// ───────── the project file ─────────

const winPath = (p: string) => p.replace(/\//g, '\\')
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const entry = (path: string) => new RegExp(`([ \\t]*)<Compile\\s+Include="${reEsc(attr(winPath(path)))}"\\s*(?:/>|>[\\s\\S]*?</Compile>)[ \\t]*(\\r?\\n)?`, 'i')

/** List a new object in a .plcproj, with its folder. */
export function plcprojAdd(xml: string, path: string): string {
  if (entry(path).test(xml)) return xml
  const eol = /\r\n/.test(xml) ? '\r\n' : '\n'
  const item = `    <Compile Include="${attr(winPath(path))}">${eol}      <SubType>Code</SubType>${eol}    </Compile>`
  const lastEnd = (re: RegExp) => { let end = -1; for (const m of xml.matchAll(re)) end = m.index + m[0].length; return end }
  const at = lastEnd(/<Compile\s+Include="[^"]*"\s*(?:\/>|>[\s\S]*?<\/Compile>)/g)
  if (at >= 0) xml = xml.slice(0, at) + eol + item + xml.slice(at)
  else {
    const g = xml.lastIndexOf('</PropertyGroup>')
    if (g < 0) throw new SaveError('The .plcproj has no place to list a new object')
    const p = g + '</PropertyGroup>'.length
    xml = xml.slice(0, p) + `${eol}  <ItemGroup>${eol}${item}${eol}  </ItemGroup>` + xml.slice(p)
  }
  const dirs = path.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))
  for (const d of dirs) {
    if (new RegExp(`<Folder\\s+Include="${reEsc(attr(winPath(d)))}\\\\?"`, 'i').test(xml)) continue
    const line = `    <Folder Include="${attr(winPath(d))}" />`
    const f = lastEnd(/<Folder\s+Include="[^"]*"\s*(?:\/>|>[\s\S]*?<\/Folder>)/g)
    if (f >= 0) xml = xml.slice(0, f) + eol + line + xml.slice(f)
    else {
      const c = xml.search(/[ \t]*<ItemGroup>\s*<Compile\s/)
      if (c >= 0) xml = xml.slice(0, c) + `  <ItemGroup>${eol}${line}${eol}  </ItemGroup>${eol}` + xml.slice(c)
    }
  }
  return xml
}

export function plcprojRemove(xml: string, path: string): string { return xml.replace(entry(path), '') }

export function plcprojRename(xml: string, path: string, to: string): string {
  return xml.replace(entry(path), m => m.replace(/Include="[^"]*"/, () => `Include="${attr(winPath(to))}"`))
}

/** The files of a new, empty TwinCAT PLC project. */
export function newProjectFiles(name: string): { path: string; text: string }[] {
  const main = newTcFile('MAIN', 'PROGRAM MAIN\nVAR\n    nCycles : UDINT;    // counts up once per cycle\nEND_VAR\n\nnCycles := nCycles + 1;\nEND_PROGRAM\n')
  const lib = (n: string) => `    <PlaceholderReference Include="${n}">\n      <DefaultResolution>${n}, * (Beckhoff Automation GmbH)</DefaultResolution>\n      <Namespace>${n}</Namespace>\n    </PlaceholderReference>\n`
  const item = (p: string) => `    <Compile Include="${p}">\n      <SubType>Code</SubType>\n    </Compile>\n`
  return [
    { path: `${name}.plcproj`, text: `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup>
    <FileVersion>1.0.0.0</FileVersion>
    <SchemaVersion>2.0</SchemaVersion>
    <ProjectGuid>${guid()}</ProjectGuid>
    <SubObjectsSortedByName>True</SubObjectsSortedByName>
    <DownloadApplicationInfo>true</DownloadApplicationInfo>
    <WriteProductVersion>true</WriteProductVersion>
    <GenerateTpy>false</GenerateTpy>
    <Name>${attr(name)}</Name>
    <ProgramVersion>3.1.4024.0</ProgramVersion>
    <Application>${guid()}</Application>
    <TypeSystem>${guid()}</TypeSystem>
    <Implicit_Task_Info>${guid()}</Implicit_Task_Info>
    <Implicit_KindOfTask>${guid()}</Implicit_KindOfTask>
    <Implicit_Jitter_Distribution>${guid()}</Implicit_Jitter_Distribution>
    <LibraryReferences>${guid()}</LibraryReferences>
  </PropertyGroup>
  <ItemGroup>
    <Folder Include="DUTs" />
    <Folder Include="GVLs" />
    <Folder Include="POUs" />
  </ItemGroup>
  <ItemGroup>
${item('PlcTask.TcTTO')}${item('POUs\\MAIN.TcPOU')}  </ItemGroup>
  <ItemGroup>
${lib('Tc2_Standard')}${lib('Tc2_System')}${lib('Tc3_Module')}  </ItemGroup>
</Project>
` },
    { path: 'PlcTask.TcTTO', text: `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4024.12">
  <Task Name="PlcTask" Id="${guid()}">
    <!--CycleTime in micro seconds.-->
    <CycleTime>10000</CycleTime>
    <Priority>20</Priority>
    <PouCall>
      <Name>MAIN</Name>
    </PouCall>
    <TaskFBGuid>${guid()}</TaskFBGuid>
    <Fb_init>${guid()}</Fb_init>
    <Fb_exit>${guid()}</Fb_exit>
    <CycleUpdate>${guid()}</CycleUpdate>
    <PostCycleUpdate>${guid()}</PostCycleUpdate>
    <ObjectProperties />
  </Task>
</TcPlcObject>
` },
    { path: 'POUs/MAIN.TcPOU', text: '\uFEFF' + main.xml },
  ]
}
