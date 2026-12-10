// The data types a TwinCAT project keeps outside the PLC project: the structures that a terminal,
// a fieldbus device or an OPC UA client generated. They are in the I/O configuration (.xti files)
// and in the .tsproj file; the PLC project uses them by name and declares them nowhere.

export interface ProjectTypeDef {
  name: string
  /** The type as Structured Text. */
  st: string
  /** The other types it is made of, by name. */
  uses: string[]
}

const IDENT = /^[A-Za-z_]\w*$/
const ELEMENTARY = new Set(['bit', 'bool', 'byte', 'word', 'dword', 'lword', 'sint', 'usint', 'int', 'uint', 'dint', 'udint', 'lint', 'ulint', 'real', 'lreal',
  'time', 'ltime', 'date', 'dt', 'tod', 'date_and_time', 'time_of_day', 'string', 'wstring', 'pvoid', 'xint', 'uxint', 'xword'])

const text = (s: string | undefined) => (s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()

/** The System Manager's own names for small arrays and bit fields: UINTARR2, BITARR8. */
function systemType(name: string): string {
  const arr = /^(BYTE|WORD|DWORD|LWORD|U?SINT|U?INT|U?DINT|U?LINT|REAL|LREAL)ARR(\d+)$/i.exec(name)
  if (arr && +arr[2] > 0) return `ARRAY [0..${+arr[2] - 1}] OF ${arr[1].toUpperCase()}`
  const bits = /^BITARR(8|16|32|64)$/i.exec(name)
  if (bits) return ({ 8: 'BYTE', 16: 'WORD', 32: 'DWORD', 64: 'LWORD' } as Record<string, string>)[bits[1]]
  return name
}

function arrayOf(body: string, elem: string): string {
  const dims = [...body.matchAll(/<ArrayInfo>\s*<LBound>\s*(-?\d+)\s*<\/LBound>\s*<Elements>\s*(\d+)\s*<\/Elements>\s*<\/ArrayInfo>/g)]
    .filter(d => +d[2] > 0).map(d => `${+d[1]}..${+d[1] + +d[2] - 1}`)
  return dims.length ? `ARRAY [${dims.join(', ')}] OF ${elem}` : elem
}

/** A type as it is written in the file, as Structured Text; undefined when it cannot be written. */
function typeText(tag: string, attrs: string, used: Set<string>): string | undefined {
  let t = systemType(text(tag))
  if (!t) return undefined
  // only what Structured Text can say: a name, STRING(80), ARRAY [0..9] OF name, POINTER TO name
  if (!/^[A-Za-z_][\w.]*(\s*\(\s*\d+\s*\))?$/.test(t) && !/^(ARRAY\s*\[[^\]]+\]\s*OF\s+|POINTER\s+TO\s+|REFERENCE\s+TO\s+)+[A-Za-z_][\w.]*(\s*\(\s*\d+\s*\))?$/i.test(t)) return undefined
  const base = /([A-Za-z_]\w*)(\s*\(\s*\d+\s*\))?$/.exec(t)![1]
  if (!ELEMENTARY.has(base.toLowerCase())) used.add(base)
  const levels = /\bPointerTo="(\d+)"/.exec(attrs)
  if (levels) for (let i = 0; i < +levels[1]; i++) t = `POINTER TO ${t}`
  if (/\bReferenceTo="true"/.test(attrs)) t = `REFERENCE TO ${t}`
  return t
}

/**
 * The data types in a .tsproj or .xti file that a PLC project can use by name. Types that belong
 * to a library (they carry a namespace), function blocks and event classes are left out.
 */
export function projectTypesIn(xml: string): ProjectTypeDef[] {
  const out: ProjectTypeDef[] = []
  const seen = new Set<string>()
  for (const m of xml.matchAll(/<DataType\b[^>]*>([\s\S]*?)<\/DataType>/g)) {
    const body = m[1]
    const head = /<Name\b([^>]*)>([\s\S]*?)<\/Name>/.exec(body)
    if (!head) continue
    const name = text(head[2])
    if (!IDENT.test(name) || /\bNamespace="/.test(head[1]) || seen.has(name.toLowerCase())) continue
    if (/<(EventId|Method|Implements|FunctionPointer|PropertyItem)\b/.test(body) || /<Name>\s*PouType\s*<\/Name>/.test(body)) continue
    const used = new Set<string>()
    let st: string | undefined
    const subs = [...body.matchAll(/<SubItem\b[^>]*>([\s\S]*?)<\/SubItem>/g)]
    const outer = body.replace(/<SubItem\b[^>]*>[\s\S]*?<\/SubItem>/g, '')
    const baseTag = /<BaseType\b([^>]*)>([\s\S]*?)<\/BaseType>/.exec(outer)
    const enums = [...outer.matchAll(/<EnumInfo>\s*<Text>([\s\S]*?)<\/Text>\s*<Enum>\s*(-?\d+)\s*<\/Enum>/g)]
    if (subs.length) {
      const lines: string[] = []
      const taken = new Set<string>()
      let ok = true
      for (const s of subs) {
        const n = /<Name\b[^>]*>([\s\S]*?)<\/Name>/.exec(s[1])
        const t = /<Type\b([^>]*)>([\s\S]*?)<\/Type>/.exec(s[1])
        const type = t && typeText(t[2], t[1], used)
        if (!n || !type) { ok = false; break }
        // a name with a blank or a dot in it becomes one with underscores, as TwinCAT writes it in the PLC
        let member = text(n[1]).replace(/\W+/g, '_').replace(/^(\d)/, '_$1')
        if (!member) { ok = false; break }
        while (taken.has(member.toLowerCase())) member += '_'
        taken.add(member.toLowerCase())
        lines.push(`    ${member} : ${arrayOf(s[1], type)};`)
      }
      if (ok) st = `TYPE ${name} :\nSTRUCT\n${lines.join('\n')}\nEND_STRUCT\nEND_TYPE`
    } else if (enums.length && baseTag) {
      const base = typeText(baseTag[2], baseTag[1], new Set())
      const members = enums.map(e => [text(e[1]), e[2]]).filter(e => IDENT.test(e[0]))
      if (base && members.length) st = `TYPE ${name} : (${members.map(e => `${e[0]} := ${e[1]}`).join(', ')}) ${base};\nEND_TYPE`
    } else if (baseTag) {
      const base = typeText(baseTag[2], baseTag[1], used)
      if (base) st = `TYPE ${name} : ${arrayOf(outer, base)};\nEND_TYPE`
    }
    if (!st) continue
    seen.add(name.toLowerCase())
    out.push({ name, st, uses: [...used] })
  }
  return out
}

/**
 * Of all the types found, the ones a project needs: those its source mentions and nothing else
 * declares, and the types these are made of.
 */
export function neededProjectTypes(defs: ProjectTypeDef[], mentioned: (name: string) => boolean, known: (name: string) => boolean): ProjectTypeDef[] {
  const byName = new Map(defs.map(d => [d.name.toLowerCase(), d] as const))
  const out: ProjectTypeDef[] = []
  const done = new Set<string>()
  const take = (d: ProjectTypeDef) => {
    const k = d.name.toLowerCase()
    if (done.has(k) || known(k)) return
    done.add(k)
    for (const u of d.uses) { const inner = byName.get(u.toLowerCase()); if (inner) take(inner) }
    out.push(d)
  }
  for (const d of defs) if (mentioned(d.name.toLowerCase())) take(d)
  return out
}
