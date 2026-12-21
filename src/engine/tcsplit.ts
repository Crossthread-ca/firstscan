// FirstScan shows a TwinCAT object as one text; TwinCAT keeps every declaration and every body in a
// place of its own. This cuts the one text apart again. It goes by keywords, not by the parser, so
// that half-written code can still be saved, and it never drops anything: text that has no place in
// a TwinCAT object is an error that names the line.

import { lex, SOFT_KEYWORDS, type Token } from './lexer'

export class SplitError extends Error {
  constructor(message: string, public line: number) { super(message) }
}

export interface Piece { decl: string; impl: string }
export interface Member extends Piece {
  kind: 'Method' | 'Property' | 'Action'
  name: string
  get?: Piece
  set?: Piece
}
export interface Pieces extends Piece { kind: 'pou' | 'itf'; name: string; members: Member[] }

/**
 * Where comments belong cannot be read off the text alone: a comment between END_VAR and the first
 * statement may end the declaration or start the body. For an object that came from a file, this
 * says how it was: per declaration, the text before its keyword and the text after its last END_VAR.
 */
export type Hints = Map<string, { lead: string; tail: string }>

const VAR_KW = new Set(['var', 'var_input', 'var_output', 'var_in_out', 'var_temp', 'var_stat', 'var_inst', 'var_external', 'var_config'])
const ACCESS = new Set(['public', 'private', 'protected', 'internal', 'abstract', 'final'])
const NOT_A_NAME = new Set([':=', 's=', 'r=', 'ref=', '.', '[', '(', '^'])
const UNIT_END: Record<string, string> = { program: 'end_program', function_block: 'end_function_block', function: 'end_function', interface: 'end_interface' }

export const memberKey = (m: { kind: string; name: string }) => `${m.kind}:${m.name.toLowerCase()}`
const trimEnd = (s: string) => s.replace(/\s+$/, '')
/** What follows a declaration or an opening keyword starts on the next line. */
const afterBreak = (s: string) => s.replace(/^[ \t]*\n/, '')

/**
 * A comment that is never closed runs to the end of the text and takes the methods after it with it. Saved
 * like that, they would be gone from the file, so it is an error here even though it is common while typing.
 */
export function unclosed(text: string) {
  const e = lex(text).errors.find(e => /^This (comment|pragma) is never closed/.test(e.msg))
  if (e) throw new SplitError(`${e.msg}, so it would take everything after it along`, text.slice(0, e.pos).split('\n').length)
}

class Splitter {
  toks: Token[]
  p = 0
  constructor(public text: string, public hints: Hints, public lenient: boolean) { this.toks = lex(text).toks }

  get t() { return this.toks[this.p] }
  at(i: number) { return this.toks[Math.min(i, this.toks.length - 1)] }
  kw(v: string, t = this.t) { return t.k === 'kw' && t.v === v }
  op(v: string, t = this.t) { return t.k === 'op' && t.v === v }
  isName(t: Token) { return t.k === 'id' || t.k === 'kw' }
  /** A word that can really be a name: not VAR or END_METHOD, which may follow where a name is missing. */
  isRealName(t: Token) { return t.k === 'id' || (t.k === 'kw' && SOFT_KEYWORDS.has(t.v) && !t.v.startsWith('end_')) }
  lineAt(pos: number) { let n = 1; for (let i = 0; i < pos; i++) if (this.text.charCodeAt(i) === 10) n++; return n }
  prevEnd() { return this.p > 0 ? this.toks[this.p - 1].end : 0 }

  skipPragmas() { while (this.t.k === 'pragma') this.p++ }

  /** Text that TwinCAT has no place for. */
  nothingIn(from: number, to: number, why: string) {
    const gap = this.text.slice(from, to)
    const at = gap.search(/\S/)
    if (at >= 0 && !this.lenient) throw new SplitError(why, this.lineAt(from + at))
  }

  /** The keyword of a method, property or action, with any {attributes} before it. */
  memberAt(i: number): 'method' | 'property' | 'action' | null {
    while (this.at(i).k === 'pragma') i++
    const t = this.at(i)
    if (t.k !== 'kw') return null
    if (t.v === 'method') return 'method'
    if (t.v === 'property') {
      let j = i + 1
      while (this.at(j).k === 'kw' && ACCESS.has(this.at(j).v)) j++
      return this.isName(this.at(j)) && this.op(':', this.at(j + 1)) ? 'property' : null
    }
    if (t.v === 'action') {
      const b = this.at(i + 2)
      return this.isName(this.at(i + 1)) && !(b.k === 'op' && NOT_A_NAME.has(b.v)) ? 'action' : null
    }
    return null
  }

  skipType() {
    for (;;) {
      if (this.kw('array')) {
        this.p++
        if (this.op('[')) this.skipBrackets('[', ']')
        if (this.kw('of')) this.p++
      } else if (this.kw('pointer') || this.kw('reference')) {
        this.p++
        if (this.kw('to')) this.p++
      } else break
    }
    this.skipQualified()
    if (this.op('(')) this.skipBrackets('(', ')')
  }
  skipBrackets(open: string, close: string) {
    let depth = 0
    // a bracket that is never closed ends at the next block
    while (this.t.k !== 'eof' && !(this.t.k === 'kw' && (VAR_KW.has(this.t.v) || this.t.v.startsWith('end_')))) {
      if (this.op(open)) depth++
      else if (this.op(close) && --depth === 0) { this.p++; return }
      this.p++
    }
  }
  skipQualified() {
    if (this.isRealName(this.t)) this.p++
    while (this.op('.') && this.isRealName(this.at(this.p + 1))) this.p += 2
  }

  /** From the keyword to the end of the header line; gives the name. */
  header(what: string): string {
    const kw = this.t
    this.p++
    while (this.t.k === 'kw' && ACCESS.has(this.t.v) && this.isName(this.at(this.p + 1))) this.p++
    // `FUNCTION_BLOCK` alone on its line: the next word is not its name
    if (!this.isRealName(this.t)) throw new SplitError(`This ${what} has no name`, kw.line)
    const name = this.t.raw
    this.p++
    if (kw.v !== 'action') {
      if (this.op(':')) { this.p++; this.skipType() }
      while (this.kw('extends') || this.kw('implements')) {
        this.p++
        this.skipQualified()
        while (this.op(',')) { this.p++; this.skipQualified() }
      }
      if (this.op(';')) this.p++
    } else if (this.op(':')) this.p++
    return name
  }

  /** VAR … END_VAR blocks, with the attributes between them. */
  varBlocks() {
    for (;;) {
      let i = this.p
      while (this.at(i).k === 'pragma') i++
      const open = this.at(i)
      if (open.k !== 'kw' || !VAR_KW.has(open.v)) return
      let j = i + 1
      while (!this.kw('end_var', this.at(j))) {
        const t = this.at(j)
        if (t.k === 'eof' || (t.k === 'kw' && (VAR_KW.has(t.v) || t.v === 'method' || (t.v.startsWith('end_') && t.v !== 'end_struct')))) {
          throw new SplitError(`This ${open.raw.toUpperCase()} is never closed with END_VAR`, open.line)
        }
        j++
      }
      this.p = j + 1
    }
  }

  /** The end of a declaration whose last word ends at `end`: with the comments that belong to it. */
  declEnd(end: number, limit: number, key: string): number {
    const rest = this.text.slice(end, limit)
    const tail = trimEnd(this.hints.get(key)?.tail ?? '')
    if (tail && rest.startsWith(tail)) return end + tail.length
    if (tail.trim()) {
      // the comments that ended it were edited: it still ends after the last of them that is left
      const comments = rest.slice(0, (this.toks.find(t => t.pos >= end)?.pos ?? limit) - end)
      const last = tail.slice(tail.lastIndexOf('\n') + 1).trim()
      const at = comments.lastIndexOf(last)
      if (at >= 0) return end + at + last.length
    }
    // a comment on the same line as the last word belongs to it
    const same = /^[ \t]*(\/\/[^\n]*|\(\*[^\n]*?\*\)[ \t]*(?=\n|$))/.exec(rest)
    return same ? end + same[0].length : end
  }

  /** Where the declaration of the first member starts, in the text between the body and its keyword. */
  leadStart(from: number, kwPos: number, key: string): number {
    const region = this.text.slice(from, kwPos)
    const lead = this.hints.get(key)?.lead
    if (lead !== undefined) {
      const at = trimEnd(region).length - trimEnd(lead).length
      if (at >= 0 && trimEnd(region).endsWith(trimEnd(lead)) && (at === 0 || /\s/.test(region[at - 1]) || !trimEnd(lead))) return trimEnd(lead) ? from + at : kwPos
    }
    // otherwise: the attributes and comments that stand directly above it, up to an empty line
    const pragma = this.toks.find(t => t.k === 'pragma' && t.pos >= from && t.pos < kwPos)
    const solid = pragma ? pragma.pos : kwPos
    const above = this.text.slice(from, solid)
    const blank = Math.max(above.lastIndexOf('\n\n'), -1)
    const gap = /\n[ \t]*\n(?![\s\S]*\n[ \t]*\n)/.exec(above)
    const cut = gap ? gap.index + gap[0].length : blank >= 0 ? blank + 2 : above.indexOf('\n') + 1
    return from + (gap || blank >= 0 || above.includes('\n') ? cut : above.length)
  }

  /** On to the closing keyword of a body; a member or the end of the object before it means it is missing. */
  bodyTo(close: string, what: string, openLine: number): Token {
    for (;; this.p++) {
      const t = this.t
      if (this.kw(close)) return t
      const other = t.k === 'eof' || (t.k === 'kw' && /^end_(method|property|action|get|set|program|function_block|function|interface)$/.test(t.v)) || this.memberAt(this.p) !== null
      if (other) throw new SplitError(`${what} is never closed with ${close.toUpperCase()}`, openLine)
    }
  }

  piece(start: number, close: string, what: string, key: string, line: number): Piece {
    this.varBlocks()
    const last = Math.max(this.prevEnd(), start)
    const end = this.bodyTo(close, what, line)
    this.p++
    const cut = this.declEnd(last, end.pos, key)
    return { decl: trimEnd(this.text.slice(start, cut)), impl: trimEnd(afterBreak(this.text.slice(cut, end.pos))) }
  }

  member(owner: string, leadFrom: number, isInterface: boolean): Member {
    const which = this.memberAt(this.p)!
    this.skipPragmas()
    const kwTok = this.t
    const word = which.toUpperCase()
    const name = this.header(word)
    const full = `${word} ${name}`
    if (which === 'action') {
      this.nothingIn(leadFrom, kwTok.pos, `A comment stands above ${full}. TwinCAT keeps no text there: move it inside the action`)
      const from = this.prevEnd()
      const end = this.bodyTo('end_action', full, kwTok.line)
      this.p++
      return { kind: 'Action', name, decl: '', impl: trimEnd(afterBreak(this.text.slice(from, end.pos))) }
    }
    const lead = leadFrom + (/^\s*\n/.exec(this.text.slice(leadFrom, kwTok.pos))?.[0].length ?? 0)
    if (which === 'method') {
      if (isInterface) {
        const end = this.bodyTo('end_method', full, kwTok.line)
        this.p++
        return { kind: 'Method', name, decl: trimEnd(this.text.slice(lead, end.pos)), impl: '' }
      }
      return { kind: 'Method', name, ...this.piece(lead, 'end_method', full, `Method:${name.toLowerCase()}`, kwTok.line) }
    }
    const m: Member = { kind: 'Property', name, decl: '', impl: '' }
    let from = -1
    for (;;) {
      this.skipPragmas()
      const acc = this.kw('get') ? 'get' : this.kw('set') ? 'set' : null
      if (from < 0) m.decl = trimEnd(this.text.slice(lead, this.t.pos))
      else this.nothingIn(from, this.t.pos, `This stands between the parts of ${full}. TwinCAT keeps no text there: move it into GET or SET`)
      if (!acc) break
      if (m[acc]) throw new SplitError(`${full} has two ${acc.toUpperCase()} parts`, this.t.line)
      const open = this.t
      this.p++
      const start = open.end + (/^[ \t]*\n/.exec(this.text.slice(open.end))?.[0].length ?? 0)
      const p: Piece = this.piece(start, `end_${acc}`, `${acc.toUpperCase()} of ${full}`, `Property:${name.toLowerCase()}.${acc}`, open.line)
      if (isInterface && p.impl.trim()) throw new SplitError(`There is code in the ${acc.toUpperCase()} of ${full}. An interface only declares; the code goes in the function block that implements it`, open.line)
      m[acc] = p
      from = this.prevEnd()
    }
    if (!this.kw('end_property')) throw new SplitError(`${full} is never closed with END_PROPERTY`, kwTok.line)
    this.p++
    void owner
    return m
  }

  run(): Pieces {
    if (!this.lenient) unclosed(this.text)
    this.skipPragmas()
    const kwTok = this.t
    if (kwTok.k !== 'kw' || !(kwTok.v in UNIT_END)) throw new SplitError('This file has to start with PROGRAM, FUNCTION_BLOCK, FUNCTION or INTERFACE', kwTok.line)
    const isInterface = kwTok.v === 'interface'
    const word = kwTok.raw.toUpperCase()
    const name = this.header(word)
    if (!isInterface) this.varBlocks()
    const declWord = this.prevEnd()
    const close = UNIT_END[kwTok.v]
    const isEnd = () => this.t.k === 'eof' || (this.t.k === 'kw' && Object.values(UNIT_END).includes(this.t.v))
    while (!isEnd() && this.memberAt(this.p) === null) {
      if (this.t.k === 'kw' && ['program', 'function_block', 'function', 'type', 'end_method', 'end_property', 'end_action'].includes(this.t.v)) {
        throw new SplitError(`${this.t.raw.toUpperCase()} does not belong inside ${word} ${name}. A TwinCAT file holds one object: put another one in a file of its own`, this.t.line)
      }
      this.p++
    }
    // the first member's own comments and attributes, then the body before them
    const members: Member[] = []
    let bodyEnd = this.t.pos
    if (!isEnd()) {
      const from = this.prevEnd()
      let i = this.p
      while (this.at(i).k === 'pragma') i++
      const kind = this.memberAt(this.p)!
      const label = kind === 'method' ? 'Method' : kind === 'property' ? 'Property' : 'Action'
      let j = i + 1
      while (this.at(j).k === 'kw' && ACCESS.has(this.at(j).v) && this.isName(this.at(j + 1))) j++
      bodyEnd = kind === 'action' ? this.at(i).pos : this.leadStart(from, this.at(i).pos, `${label}:${this.at(j).raw.toLowerCase()}`)
    }
    const cut = isInterface ? bodyEnd : Math.min(this.declEnd(declWord, bodyEnd, ''), bodyEnd)
    let from = bodyEnd
    while (!isEnd()) {
      if (this.memberAt(this.p) === null) {
        this.nothingIn(this.t.pos, this.t.end, `This comes after a method, property or action, so it belongs to nothing. The code of ${name} itself stands above its first method`)
        this.p++
        continue
      }
      const m = this.member(name, from, isInterface)
      if (members.some(x => x.name.toLowerCase() === m.name.toLowerCase())) throw new SplitError(`${name} has two members called ${m.name}`, this.at(this.p - 1).line)
      members.push(m)
      from = this.prevEnd()
    }
    if (members.length) this.nothingIn(from, this.t.pos, `This comes after the last method, property or action. TwinCAT keeps no text there: move it into one of them`)
    if (this.t.k !== 'eof') {
      if (this.t.v !== close) throw new SplitError(`${word} ${name} is closed with ${this.t.raw.toUpperCase()}. Use ${close.toUpperCase()}`, this.t.line)
      const end = this.t.end
      this.p++
      this.nothingIn(end, this.text.length, `This comes after ${close.toUpperCase()}. A TwinCAT file holds one object: put another one in a file of its own`)
    }
    return {
      kind: isInterface ? 'itf' : 'pou', name, members,
      decl: trimEnd(this.text.slice(0, cut)), impl: isInterface ? '' : trimEnd(afterBreak(this.text.slice(cut, bodyEnd))),
    }
  }
}

/** Cut the text of a POU or an interface into its declarations and bodies. */
export function splitUnit(text: string, hints: Hints = new Map(), lenient = false): Pieces {
  return new Splitter(text, hints, lenient).run()
}

/** What a declaration says about where comments go: see Hints. `kind` tells how much of it is header. */
export function hintOf(decl: string, kind: 'unit' | 'member' | 'accessor'): { lead: string; tail: string } {
  const s = new Splitter(decl, new Map(), true)
  s.skipPragmas()
  const lead = kind === 'accessor' ? '' : decl.slice(0, s.t.pos)
  try {
    if (kind !== 'accessor' && s.t.k === 'kw') s.header('object')
    else s.p = 0
    s.varBlocks()
  } catch { /* half a declaration: no hint about its end */ }
  return { lead, tail: decl.slice(s.p > 0 ? s.prevEnd() : 0) }
}
