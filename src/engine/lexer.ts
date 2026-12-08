// Lexer for IEC 61131-3 Structured Text in the TwinCAT 3 dialect.
// Case-insensitive keywords, nested (* *) comments, // comments, {pragmas},
// typed literals (INT#5, 16#FF, T#1s500ms), 'strings' with $ escapes.

export type TokKind =
  | 'id' | 'kw' | 'int' | 'real' | 'time' | 'date' | 'str' | 'op' | 'pragma' | 'eof'

export interface Token {
  k: TokKind
  /** Lower-cased text for id/kw/op; the literal value otherwise. */
  v: any
  /** Original spelling (identifiers keep their case for display). */
  raw: string
  pos: number
  end: number
  line: number
  col: number
  /** For typed literals: INT, REAL, LTIME, DATE … (lower case). */
  ty?: string
  /** A // or (* *) comment that sits on the same line after this token. */
  comment?: string
}

export interface LexError { msg: string; pos: number; end: number; line: number; col: number }

export const KEYWORDS = new Set([
  'program', 'end_program', 'function', 'end_function', 'function_block', 'end_function_block',
  'method', 'end_method', 'property', 'end_property', 'get', 'end_get', 'set', 'end_set',
  'action', 'end_action', 'interface', 'end_interface',
  'var', 'var_input', 'var_output', 'var_in_out', 'var_temp', 'var_stat', 'var_inst', 'var_global',
  'var_external', 'var_config', 'end_var', 'constant', 'retain', 'persistent', 'at',
  'type', 'end_type', 'struct', 'end_struct', 'union', 'end_union',
  'array', 'of', 'pointer', 'reference', 'to',
  'if', 'then', 'elsif', 'else', 'end_if', 'case', 'end_case',
  'for', 'by', 'do', 'end_for', 'while', 'end_while', 'repeat', 'until', 'end_repeat',
  'exit', 'continue', 'return',
  'and', 'or', 'xor', 'not', 'mod', 'and_then', 'or_else',
  'true', 'false', 'extends', 'implements', 'abstract', 'final',
  'public', 'private', 'protected', 'internal', 'this', 'super',
])
// GET/SET/BY/TO/AT are only keywords in certain places; the parser treats them
// as identifiers elsewhere so `Set`, `at` or `to` can still be variable names.
export const SOFT_KEYWORDS = new Set(['get', 'set', 'end_get', 'end_set', 'at', 'by', 'to', 'of',
  'public', 'private', 'protected', 'internal', 'final', 'abstract', 'action', 'end_action',
  'property', 'end_property', 'interface', 'end_interface', 'union', 'end_union', 'continue'])

const TIME_PREFIX = new Set(['t', 'time', 'ltime'])
const DATE_PREFIX = new Set(['d', 'date', 'tod', 'time_of_day', 'dt', 'date_and_time', 'ldate', 'ltod', 'ldt'])
const NUM_TYPES = new Set(['bool', 'bit', 'sint', 'usint', 'int', 'uint', 'dint', 'udint', 'lint', 'ulint',
  'byte', 'word', 'dword', 'lword', 'real', 'lreal'])

const isIdStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
const isDigit = (c: number) => c >= 48 && c <= 57
const isIdPart = (c: number) => isIdStart(c) || isDigit(c)

export function lex(src: string): { toks: Token[]; errors: LexError[] } {
  const toks: Token[] = []
  const errors: LexError[] = []
  const n = src.length
  let i = 0, line = 1, lineStart = 0

  const err = (msg: string, pos: number, end: number) =>
    errors.push({ msg, pos, end, line, col: pos - lineStart + 1 })
  const push = (k: TokKind, v: any, pos: number, end: number, ty?: string) => {
    toks.push({ k, v, raw: src.slice(pos, end), pos, end, line, col: pos - lineStart + 1, ty })
  }
  const attachComment = (text: string, startLine: number) => {
    const last = toks[toks.length - 1]
    if (last && last.line === startLine && !last.comment) last.comment = text.trim()
  }

  while (i < n) {
    const c = src.charCodeAt(i)
    if (c === 10) { i++; line++; lineStart = i; continue }
    if (c === 32 || c === 9 || c === 13 || c === 0xfeff || c === 0xa0) { i++; continue }

    // comments
    if (c === 47 && src.charCodeAt(i + 1) === 47) {
      const s = i + 2
      while (i < n && src.charCodeAt(i) !== 10) i++
      attachComment(src.slice(s, i), line)
      continue
    }
    if ((c === 40 && src.charCodeAt(i + 1) === 42) || (c === 47 && src.charCodeAt(i + 1) === 42)) {
      const open = c === 40 ? '(*' : '/*', close = c === 40 ? '*)' : '*/'
      const s = i, startLine = line
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (src.startsWith(close, i)) { depth--; i += 2 }
        else if (open === '(*' && src.startsWith(open, i)) { depth++; i += 2 }
        else { if (src.charCodeAt(i) === 10) { line++; lineStart = i + 1 } i++ }
      }
      if (depth > 0) err('This comment is never closed', s, s + 2)
      else if (startLine === line) attachComment(src.slice(s + 2, i - 2), startLine)
      continue
    }

    // pragma { ... }
    if (c === 123) {
      const s = i
      while (i < n && src.charCodeAt(i) !== 125) { if (src.charCodeAt(i) === 10) { line++; lineStart = i + 1 } i++ }
      if (i >= n) { err('This pragma is never closed with }', s, s + 1); break }
      i++
      const saveLine = line
      toks.push({ k: 'pragma', v: src.slice(s + 1, i - 1).trim(), raw: src.slice(s, i), pos: s, end: i, line: saveLine, col: s - lineStart + 1 })
      continue
    }

    // identifiers, keywords, typed literals
    if (isIdStart(c)) {
      const s = i
      while (i < n && isIdPart(src.charCodeAt(i))) i++
      const raw = src.slice(s, i)
      const low = raw.toLowerCase()
      if (src.charCodeAt(i) === 35) { // '#'
        if (TIME_PREFIX.has(low)) {
          let j = i + 1
          while (j < n && /[0-9a-zA-Z_.\-]/.test(src[j]) && !(src[j] === '.' && src[j + 1] === '.')) j++
          const body = src.slice(i + 1, j)
          const ms = parseTime(body, low === 'ltime')
          if (ms === null) err(`"${raw}#${body}" is not a valid time. Write it like T#1s500ms`, s, j)
          i = j
          push('time', ms ?? 0, s, j, low === 'ltime' ? 'ltime' : 'time')
          continue
        }
        if (DATE_PREFIX.has(low)) {
          let j = i + 1
          while (j < n && /[0-9:.\-]/.test(src[j]) && !(src[j] === '.' && src[j + 1] === '.')) j++
          const body = src.slice(i + 1, j)
          const kind = low === 'd' || low === 'date' || low === 'ldate' ? 'date'
            : low === 'tod' || low === 'time_of_day' || low === 'ltod' ? 'tod' : 'dt'
          const val = parseDate(body, kind)
          if (val === null) err(`"${raw}#${body}" is not a valid ${kind === 'tod' ? 'time of day' : 'date'}`, s, j)
          i = j
          push('date', val ?? 0, s, j, kind)
          continue
        }
        if (NUM_TYPES.has(low)) {
          // INT#5, UINT#16#FF, REAL#1.5, BOOL#TRUE, INT#-3
          let j = i + 1
          let neg = false
          if (src[j] === '-') { neg = true; j++ } else if (src[j] === '+') j++
          if (isDigit(src.charCodeAt(j))) {
            const num = readNumber(src, j)
            if (num.err) err(num.err, j, num.end)
            i = num.end
            const isReal = low === 'real' || low === 'lreal'
            push(isReal || num.real ? 'real' : 'int', neg ? -num.value : num.value, s, i, low === 'bit' ? 'bool' : low)
            continue
          }
          const m = /^(true|false)\b/i.exec(src.slice(j, j + 6))
          if (m && !neg) {
            i = j + m[0].length
            push('int', m[1].toLowerCase() === 'true' ? 1 : 0, s, i, 'bool')
            continue
          }
        }
      }
      push(KEYWORDS.has(low) ? 'kw' : 'id', low, s, i)
      continue
    }

    // numbers
    if (isDigit(c)) {
      const s = i
      const num = readNumber(src, i)
      if (num.err) err(num.err, s, num.end)
      i = num.end
      push(num.real ? 'real' : 'int', num.value, s, i)
      continue
    }

    // strings
    if (c === 39 || c === 34) {
      const s = i
      const q = c
      i++
      let out = ''
      let closed = false
      while (i < n) {
        const d = src.charCodeAt(i)
        if (d === q) { i++; closed = true; break }
        if (d === 10) break
        if (d === 36 && i + 1 < n) { // $ escapes
          const e = src[i + 1]
          const E = e.toUpperCase()
          if (e === '$' || e === "'" || e === '"') { out += e; i += 2; continue }
          if (E === 'L' || E === 'N') { out += '\n'; i += 2; continue }
          if (E === 'R') { out += '\r'; i += 2; continue }
          if (E === 'T') { out += '\t'; i += 2; continue }
          if (E === 'P') { out += '\f'; i += 2; continue }
          const hex = src.slice(i + 1, i + (q === 34 ? 5 : 3))
          if (/^[0-9a-fA-F]+$/.test(hex) && hex.length === (q === 34 ? 4 : 2)) {
            out += String.fromCharCode(parseInt(hex, 16)); i += 1 + hex.length; continue
          }
        }
        out += src[i]; i++
      }
      if (!closed) err(q === 39 ? "This string is never closed with '" : 'This string is never closed with "', s, i)
      push('str', out, s, i, q === 34 ? 'wstring' : 'string')
      continue
    }

    // direct addresses: %I*, %Q*, %IX0.0, %MW10
    if (c === 37) {
      const m = /^%[IQMiqm][XBWDLxbwdl]?(\*|\d+(\.\d+)*)/.exec(src.slice(i, i + 24))
      if (m) { push('id', m[0].toLowerCase(), i, i + m[0].length); i += m[0].length; continue }
    }

    // operators
    const s = i
    const two = src.slice(i, i + 2)
    const up2 = two.toUpperCase()
    if (two === ':=' || two === '=>' || two === '<=' || two === '>=' || two === '<>' || two === '**' || two === '..') {
      i += 2; push('op', two, s, i); continue
    }
    if ('+-*/=<>()[],;:.^&#'.includes(src[i])) { i++; push('op', src[s], s, i); continue }
    void up2
    err(`Unexpected character "${src[i]}"`, i, i + 1)
    i++
  }

  // S= R= REF= are written as an identifier followed by '='. Merge them here so
  // the parser sees a single assignment operator.
  const out: Token[] = []
  for (let t = 0; t < toks.length; t++) {
    const a = toks[t], b = toks[t + 1]
    if (b && b.k === 'op' && b.v === '=' && b.pos === a.end && a.k === 'id' && (a.v === 's' || a.v === 'r' || a.v === 'ref')) {
      // only when it follows something that can end an expression and is separated by space: `x S= y`
      const prev = out[out.length - 1]
      const prevEndsExpr = prev && (prev.k === 'id' || (prev.k === 'op' && (prev.v === ')' || prev.v === ']' || prev.v === '^')) || (prev.k === 'kw' && prev.v === 'this'))
      if (prevEndsExpr && prev.end < a.pos) {
        out.push({ ...a, k: 'op', v: a.v + '=', raw: a.raw + '=', end: b.end })
        t++
        continue
      }
    }
    out.push(a)
  }
  const last = out[out.length - 1]
  out.push({ k: 'eof', v: '', raw: '', pos: n, end: n, line, col: n - lineStart + 1 })
  void last
  return { toks: out, errors }
}

function readNumber(src: string, i: number): { value: number; end: number; real: boolean; err?: string } {
  const n = src.length
  let j = i
  while (j < n && (isDigit(src.charCodeAt(j)) || src[j] === '_')) j++
  // based literal 16#FF
  if (src[j] === '#') {
    const base = parseInt(src.slice(i, j).replace(/_/g, ''), 10)
    let k = j + 1
    while (k < n && /[0-9a-zA-Z_]/.test(src[k])) k++
    const digits = src.slice(j + 1, k).replace(/_/g, '')
    if (![2, 8, 10, 16].includes(base)) return { value: 0, end: k, real: false, err: `Base ${base} is not supported. Use 2#, 8#, 10# or 16#` }
    const ok = base === 16 ? /^[0-9a-fA-F]+$/ : base === 10 ? /^[0-9]+$/ : base === 8 ? /^[0-7]+$/ : /^[01]+$/
    if (!ok.test(digits)) return { value: 0, end: k, real: false, err: `"${digits}" is not a base ${base} number` }
    return { value: parseInt(digits, base), end: k, real: false }
  }
  let real = false
  if (src[j] === '.' && isDigit(src.charCodeAt(j + 1))) {
    real = true
    j++
    while (j < n && (isDigit(src.charCodeAt(j)) || src[j] === '_')) j++
  }
  if ((src[j] === 'e' || src[j] === 'E') && (isDigit(src.charCodeAt(j + 1)) || ((src[j + 1] === '+' || src[j + 1] === '-') && isDigit(src.charCodeAt(j + 2))))) {
    real = true
    j += 2
    while (j < n && isDigit(src.charCodeAt(j))) j++
  }
  const text = src.slice(i, j).replace(/_/g, '')
  return { value: real ? parseFloat(text) : parseInt(text, 10), end: j, real }
}

/** T#1d2h3m4s5ms → milliseconds (TIME) or nanoseconds (LTIME). */
export function parseTime(body: string, ltime: boolean): number | null {
  let s = body.replace(/_/g, '').toLowerCase()
  let neg = false
  if (s.startsWith('-')) { neg = true; s = s.slice(1) }
  if (!s) return null
  const re = /(\d+(?:\.\d+)?)(ms|us|ns|d|h|m|s)/y
  let total = 0 // in ns
  let at = 0
  while (at < s.length) {
    re.lastIndex = at
    const m = re.exec(s)
    if (!m) return null
    const v = parseFloat(m[1])
    const mult = m[2] === 'd' ? 86400e9 : m[2] === 'h' ? 3600e9 : m[2] === 'm' ? 60e9 : m[2] === 's' ? 1e9 : m[2] === 'ms' ? 1e6 : m[2] === 'us' ? 1e3 : 1
    total += v * mult
    at = re.lastIndex
  }
  const val = ltime ? Math.round(total) : Math.round(total / 1e6)
  return neg ? -val : val
}

/** DATE and DT are seconds since 1970-01-01, TOD is milliseconds since midnight. */
function parseDate(body: string, kind: 'date' | 'tod' | 'dt'): number | null {
  if (kind === 'tod') {
    const m = /^(\d+):(\d+)(?::(\d+(?:\.\d+)?))?$/.exec(body)
    if (!m) return null
    return Math.round((+m[1] * 3600 + +m[2] * 60 + (m[3] ? parseFloat(m[3]) : 0)) * 1000)
  }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:-(\d+):(\d+)(?::(\d+(?:\.\d+)?))?)?$/.exec(body)
  if (!m) return null
  if (kind === 'date' && m[4] !== undefined) return null
  const secs = Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, m[6] ? Math.floor(parseFloat(m[6])) : 0) / 1000
  return secs
}
