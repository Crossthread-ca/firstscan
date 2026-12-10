// Recursive-descent parser for TwinCAT-flavoured Structured Text.
// It is forgiving on purpose: END_PROGRAM and friends are optional (TwinCAT
// stores declaration and body separately, so pasted code often lacks them),
// and a file that starts with VAR or a statement becomes an implicit PROGRAM.

import { lex, SOFT_KEYWORDS, type Token } from './lexer'
import type {
  Arg, BodyRange, CaseLabel, Decl, Diagnostic, EnumMember, Expr, GlobalBlock, Init, InterfaceDecl, Loc,
  MethodDecl, PouDecl, PropertyDecl, Stmt, TypeDecl, TypeRef, VarDecl, VarSection,
} from './ast'

class ParseError extends Error {}

const VAR_KW = new Set(['var', 'var_input', 'var_output', 'var_in_out', 'var_temp', 'var_stat', 'var_inst',
  'var_global', 'var_external', 'var_config'])
const BODY_END = new Set(['end_program', 'end_function_block', 'end_function', 'end_method', 'end_property',
  'end_get', 'end_set', 'end_action', 'end_interface', 'end_type', 'end_var', 'end_struct',
  'program', 'function_block', 'function', 'type', 'method', ...VAR_KW])
const BLOCK_WORDS = new Set(['end_if', 'elsif', 'else', 'end_case', 'end_for', 'end_while', 'until',
  'end_repeat', 'then', 'do'])
const STMT_START = new Set(['if', 'case', 'for', 'while', 'repeat', 'exit', 'continue', 'return'])
const ACCESS = new Set(['public', 'private', 'protected', 'internal', 'abstract', 'final'])
const ASSIGN_OPS = new Set([':=', 's=', 'r=', 'ref='])

export interface ParseResult { decls: Decl[]; diags: Diagnostic[]; toks: Token[] }

export function parseFile(src: string, file: number, implicitName = 'MAIN'): ParseResult {
  const p = new Parser(src, file)
  const decls = p.parseTop(implicitName)
  return { decls, diags: p.diags, toks: p.toks }
}

/** Parse a single expression, for the watch window's "write value" box. */
export function parseExpression(src: string): { expr?: Expr; error?: string } {
  const p = new Parser(src, -1)
  try {
    const e = p.parseExpr()
    if (p.t.k !== 'eof') return { error: `Unexpected ${p.describe(p.t)}` }
    if (p.diags.length) return { error: p.diags[0].msg }
    return { expr: e }
  } catch (e) {
    return { error: p.diags[0]?.msg ?? String(e) }
  }
}

class Parser {
  toks: Token[]
  p = 0
  diags: Diagnostic[] = []
  spec = 0
  /** Extra statements produced by one source statement (chained assignments). */
  extra: Stmt[] = []

  constructor(public src: string, public file: number) {
    const { toks, errors } = lex(src)
    this.toks = toks
    for (const e of errors) this.diags.push({ severity: 'error', msg: e.msg, file, pos: e.pos, end: e.end, line: e.line, col: e.col })
  }

  // ───────── token helpers ─────────
  get t(): Token { return this.toks[this.p] }
  eof(): boolean { return this.toks[this.p].k === 'eof' }
  peek(n = 1): Token { return this.toks[Math.min(this.p + n, this.toks.length - 1)] }
  prev(): Token { return this.toks[Math.max(0, this.p - 1)] }
  next(): Token { const t = this.toks[this.p]; if (t.k !== 'eof') this.p++; return t }
  isKw(v: string, t: Token = this.t) { return t.k === 'kw' && t.v === v }
  isOp(v: string, t: Token = this.t) { return t.k === 'op' && t.v === v }
  isIdent(t: Token = this.t) { return (t.k === 'id' && t.v[0] !== '%') || (t.k === 'kw' && SOFT_KEYWORDS.has(t.v)) }
  loc(t: Token, endTok?: Token): Loc {
    return { file: this.file, pos: t.pos, end: (endTok ?? t).end, line: t.line, col: t.col }
  }
  span(a: Loc, b?: Loc): Loc { return { ...a, end: b ? b.end : this.prev().end } }

  describe(t: Token): string {
    if (t.k === 'eof') return 'the end of the file'
    if (t.k === 'kw') return t.raw.toUpperCase()
    return `"${t.raw.length > 30 ? t.raw.slice(0, 30) + '…' : t.raw}"`
  }

  error(msg: string, at: Token | Loc, severity: 'error' | 'warning' = 'error') {
    if (this.spec) return
    const l = 'k' in at ? this.loc(at) : at
    // one message per position is enough
    if (this.diags.some(d => d.pos === l.pos && d.severity === severity)) return
    this.diags.push({ severity, msg, file: this.file, pos: l.pos, end: Math.max(l.end, l.pos + 1), line: l.line, col: l.col })
  }
  fail(msg: string, at: Token | Loc = this.t): never {
    this.error(msg, at)
    throw new ParseError(msg)
  }
  expectOp(v: string, what?: string): Token {
    if (this.isOp(v)) return this.next()
    this.fail(what ?? `Expected "${v}" here, found ${this.describe(this.t)}`)
  }
  expectKw(v: string, what?: string): Token {
    if (this.isKw(v)) return this.next()
    this.fail(what ?? `Expected ${v.toUpperCase()} here, found ${this.describe(this.t)}`)
  }
  expectIdent(what: string): Token {
    if (this.isIdent()) return this.next()
    if (this.t.k === 'kw') this.fail(`${this.t.raw.toUpperCase()} is a reserved word and cannot be used as ${what}`)
    this.fail(`Expected ${what} here, found ${this.describe(this.t)}`)
  }
  takeAttrs(): string[] {
    const out: string[] = []
    while (this.t.k === 'pragma') out.push(this.next().v)
    return out
  }
  /** After a failed statement: skip to just past the next ; or to a keyword that starts something new. */
  sync() {
    let moved = 0
    while (!this.eof()) {
      const t = this.t
      if (this.isOp(';')) { this.next(); return }
      if (moved > 0 && t.k === 'kw' && (STMT_START.has(t.v) || BODY_END.has(t.v) || BLOCK_WORDS.has(t.v))) return
      this.next(); moved++
    }
  }

  // ───────── top level ─────────
  parseTop(implicitName: string): Decl[] {
    const decls: Decl[] = []
    let implicit: PouDecl | null = null
    while (!this.eof()) {
      const startP = this.p
      const attrStart = this.t
      const attrs = this.takeAttrs()
      const t = this.t
      if (t.k === 'eof') break
      try {
        if (t.k === 'kw' && (t.v === 'program' || t.v === 'function_block' || t.v === 'function')) {
          decls.push(this.parsePou(attrs, attrStart))
        } else if (this.isKw('type')) {
          decls.push(...this.parseTypeBlock(attrs, attrStart))
        } else if (this.isKw('var_global')) {
          decls.push(this.parseGlobals(attrs, attrStart))
        } else if (this.isKw('interface') && this.isIdent(this.peek())) {
          decls.push(this.parseInterface(attrs, attrStart))
        } else if (this.isKw('method') || (this.isKw('property') && this.isIdent(this.peek()))) {
          this.error(`${t.raw.toUpperCase()} must be inside a FUNCTION_BLOCK, before its END_FUNCTION_BLOCK`, t)
          this.parseMethod([]) // parse and drop it so the rest of the file still makes sense
        } else if (t.k === 'kw' && (t.v.startsWith('end_') || BLOCK_WORDS.has(t.v))) {
          this.error(`${t.raw.toUpperCase()} has nothing to close here`, t)
          this.next()
        } else if (!implicit && decls.some(d => d.k === 'pou')) {
          // code after END_PROGRAM / END_FUNCTION_BLOCK belongs to nothing
          const last = [...decls].reverse().find(d => d.k === 'pou') as PouDecl
          const endWord = last.kind === 'program' ? 'END_PROGRAM' : last.kind === 'fb' ? 'END_FUNCTION_BLOCK' : 'END_FUNCTION'
          this.error(`This line comes after ${endWord}, so it belongs to nothing. Move it above ${endWord} of ${last.raw}`, t)
          const save = this.diags.length
          this.spec++
          try { if (VAR_KW.has(t.v)) this.parseVarSection([]); else this.parseBlock(null) } finally { this.spec-- }
          this.diags.length = save
        } else {
          // A bare VAR block or statements: an implicit program.
          const pou = this.parseImplicit(attrs, implicitName, implicit)
          if (!implicit) { implicit = pou; decls.push(pou) }
        }
      } catch (e) {
        if (!(e instanceof ParseError)) throw e
        while (!this.eof() && !(this.t.k === 'kw' && ['program', 'function_block', 'function', 'type', 'var_global'].includes(this.t.v))) this.next()
      }
      if (this.p === startP) this.next()
    }
    return decls
  }

  parseImplicit(attrs: string[], name: string, into: PouDecl | null): PouDecl {
    const start = this.t
    const pou: PouDecl = into ?? {
      k: 'pou', kind: 'program', name: name.toLowerCase(), raw: name, implements: [], abstract: false,
      vars: [], body: [], methods: [], properties: [], attrs, loc: this.loc(start),
      range: { declStart: start.pos, declEnd: start.pos, implStart: start.pos, implEnd: start.pos }, end: start.pos,
      implicit: true,
    }
    while (this.t.k === 'kw' && VAR_KW.has(this.t.v) && this.t.v !== 'var_global') {
      this.parseVarSection(pou.vars)
      this.takeAttrs()
      if (!into) pou.range.declEnd = pou.range.implStart = this.prev().end
    }
    pou.body.push(...this.parseBlock(null))
    pou.range.implEnd = this.t.pos
    pou.end = this.t.pos
    return pou
  }

  parsePou(attrs: string[], attrStart: Token): PouDecl {
    const kwTok = this.next()
    const kind = kwTok.v === 'program' ? 'program' : kwTok.v === 'function_block' ? 'fb' : 'function'
    let abstract = false
    while (this.t.k === 'kw' && ACCESS.has(this.t.v) && this.isIdentOrAccess(this.peek())) {
      if (this.t.v === 'abstract') abstract = true
      this.next()
    }
    const nameTok = this.expectIdent(`a name for this ${kwTok.raw.toUpperCase()}`)
    const pou: PouDecl = {
      k: 'pou', kind, name: nameTok.v, raw: nameTok.raw, implements: [], abstract, vars: [], body: [],
      methods: [], properties: [], attrs, loc: this.loc(nameTok),
      range: { declStart: attrStart.pos, declEnd: 0, implStart: 0, implEnd: 0 }, end: 0,
    }
    if (this.isOp(':')) {
      this.next()
      pou.returnType = this.parseTypeRef()
      if (kind !== 'function') this.error(`Only a FUNCTION has a return type. Remove ": ${this.src.slice(pou.returnType.loc.pos, pou.returnType.loc.end)}"`, pou.returnType.loc)
    }
    if (this.isKw('extends')) {
      this.next()
      pou.extends = this.qualifiedName('the name of the base function block')
    }
    if (this.isKw('implements')) {
      this.next()
      do { pou.implements.push(this.qualifiedName('an interface name')) } while (this.isOp(',') && this.next())
    }
    if (this.isOp(';')) this.next()
    this.parseVarSections(pou.vars)
    pou.range.declEnd = pou.range.implStart = this.prev().end
    let implEnd = -1
    for (;;) {
      pou.body.push(...this.parseBlock(null))
      if (this.isMemberStart()) {
        if (implEnd < 0) implEnd = this.t.pos
        const mAttrStart = this.t
        const mAttrs = this.takeAttrs()
        void mAttrStart
        if (this.isKw('property')) pou.properties.push(this.parseProperty(mAttrs))
        else pou.methods.push(this.parseMethod(mAttrs))
        if (kind === 'function') this.error('A FUNCTION cannot have methods or properties. Use a FUNCTION_BLOCK', pou.loc)
        continue
      }
      break
    }
    pou.range.implEnd = implEnd < 0 ? this.t.pos : implEnd
    const endName = kind === 'program' ? 'end_program' : kind === 'fb' ? 'end_function_block' : 'end_function'
    if (this.t.k === 'kw' && (this.t.v === 'end_program' || this.t.v === 'end_function_block' || this.t.v === 'end_function')) {
      if (this.t.v !== endName) this.error(`${kwTok.raw.toUpperCase()} ${nameTok.raw} is closed with ${this.t.raw.toUpperCase()}. Use ${endName.toUpperCase()}`, this.t)
      this.next()
    }
    pou.end = this.prev().end
    return pou
  }

  /** A name that may carry a library prefix: TcoCore.TcoObject → tcoobject. */
  qualifiedName(what: string): { name: string; ns?: string; loc: Loc } {
    let n = this.expectIdent(what)
    let ns: string | undefined
    while (this.isOp('.') && this.isIdent(this.peek())) { ns = n.v; this.next(); n = this.next() }
    return { name: n.v, ns, loc: this.loc(n) }
  }

  isIdentOrAccess(t: Token) { return this.isIdent(t) || (t.k === 'kw' && ACCESS.has(t.v)) }

  /** METHOD, PROPERTY Name : Type, ACTION Name. PROPERTY and ACTION are soft keywords, so look ahead. */
  isMemberStart(): boolean {
    let i = this.p
    while (this.toks[i].k === 'pragma') i++
    const t = this.toks[i]
    if (t.k !== 'kw') return false
    if (t.v === 'method') return true
    if (t.v === 'property') {
      let j = i + 1
      while (this.toks[j].k === 'kw' && ACCESS.has(this.toks[j].v) && this.isIdentOrAccess(this.toks[j + 1])) j++
      return this.isIdent(this.toks[j]) && this.isOp(':', this.toks[j + 1])
    }
    if (t.v === 'action') {
      const a = this.toks[i + 1], b = this.toks[i + 2]
      return this.isIdent(a) && !(b.k === 'op' && (ASSIGN_OPS.has(b.v) || b.v === '.' || b.v === '[' || b.v === '(' || b.v === '^'))
    }
    return false
  }

  parseVarSections(into: VarDecl[]) {
    for (;;) {
      const save = this.p
      this.takeAttrs()
      if (this.t.k === 'kw' && VAR_KW.has(this.t.v) && this.t.v !== 'var_global') this.parseVarSection(into)
      else { this.p = save; return }
    }
  }

  parseMethod(attrs: string[]): MethodDecl {
    const kwTok = this.next()
    const isAction = kwTok.v === 'action'
    let access = 'public', abstract = false
    while (this.t.k === 'kw' && ACCESS.has(this.t.v) && this.isIdentOrAccess(this.peek())) {
      if (this.t.v === 'abstract') abstract = true
      else if (this.t.v !== 'final') access = this.t.v
      this.next()
    }
    const nameTok = this.expectIdent(`a name for this ${kwTok.raw.toUpperCase()}`)
    const m: MethodDecl = {
      kind: isAction ? 'action' : 'method', name: nameTok.v, raw: nameTok.raw, vars: [], body: [], access, abstract,
      loc: this.loc(nameTok), range: { declStart: kwTok.pos, declEnd: 0, implStart: 0, implEnd: 0 }, attrs,
    }
    if (this.isOp(':')) {
      this.next()
      if (!isAction) m.returnType = this.parseTypeRef()
    }
    if (this.isOp(';')) this.next()
    if (!isAction) this.parseVarSections(m.vars)
    m.range.declEnd = m.range.implStart = this.prev().end
    m.body = this.parseBlock(null)
    m.range.implEnd = this.t.pos
    if (this.isKw(isAction ? 'end_action' : 'end_method')) this.next()
    return m
  }

  parseProperty(attrs: string[]): PropertyDecl {
    const kwTok = this.next()
    let access = 'public'
    while (this.t.k === 'kw' && ACCESS.has(this.t.v) && this.isIdentOrAccess(this.peek())) {
      if (this.t.v !== 'final' && this.t.v !== 'abstract') access = this.t.v
      this.next()
    }
    const nameTok = this.expectIdent('a name for this PROPERTY')
    this.expectOp(':', `A PROPERTY needs a type: PROPERTY ${nameTok.raw} : INT`)
    const type = this.parseTypeRef()
    if (this.isOp(';')) this.next()
    const prop: PropertyDecl = { name: nameTok.v, raw: nameTok.raw, type, access, loc: this.loc(nameTok), start: kwTok.pos, declEnd: this.prev().end, attrs }
    for (;;) {
      this.takeAttrs()
      if (this.isKw('get') || this.isKw('set')) {
        const which = this.next().v as 'get' | 'set'
        const vars: VarDecl[] = []
        const range: BodyRange = { declStart: this.prev().end, declEnd: 0, implStart: 0, implEnd: 0 }
        this.parseVarSections(vars)
        range.declEnd = range.implStart = this.prev().end
        const body = this.parseBlock(new Set(['get', 'set']))
        range.implEnd = this.t.pos
        if (this.isKw(which === 'get' ? 'end_get' : 'end_set')) this.next()
        if (prop[which]) this.error(`This PROPERTY already has a ${which.toUpperCase()} part`, nameTok)
        prop[which] = { vars, body, range }
      } else break
    }
    if (this.isKw('end_property')) this.next()
    return prop
  }

  parseInterface(attrs: string[], attrStart: Token): InterfaceDecl {
    this.next()
    const nameTok = this.expectIdent('a name for this INTERFACE')
    const itf: InterfaceDecl = { k: 'interface', name: nameTok.v, raw: nameTok.raw, extends: [], methods: [], properties: [], attrs, loc: this.loc(nameTok), start: attrStart.pos, end: 0 }
    if (this.isKw('extends')) {
      this.next()
      do { itf.extends.push(this.qualifiedName('an interface name')) } while (this.isOp(',') && this.next())
    }
    for (;;) {
      if (!this.isMemberStart()) break
      const a = this.takeAttrs()
      if (this.isKw('property')) itf.properties.push(this.parseProperty(a))
      else {
        const m = this.parseMethod(a)
        if (m.body.length) this.error('A method in an INTERFACE has no code. Put the code in the function block that implements it', m.loc)
        itf.methods.push(m)
      }
    }
    if (this.isKw('end_interface')) this.next()
    itf.end = this.prev().end
    return itf
  }

  parseGlobals(attrs: string[], attrStart: Token): GlobalBlock {
    const t = this.t
    const vars: VarDecl[] = []
    this.parseVarSection(vars)
    return { k: 'gvl', vars, attrs, loc: this.loc(t), start: attrStart.pos, end: this.prev().end }
  }

  // ───────── variables ─────────
  parseVarSection(into: VarDecl[]) {
    const kwTok = this.next()
    let section = kwTok.v as string
    if (section === 'var_external' || section === 'var_config') section = 'var'
    let constant = false, retain = false
    while (this.t.k === 'kw' && (this.t.v === 'constant' || this.t.v === 'retain' || this.t.v === 'persistent')) {
      if (this.t.v === 'constant') constant = true; else retain = true
      this.next()
    }
    for (;;) {
      const attrs = this.takeAttrs()
      if (this.isOp(';')) { this.next(); continue }
      if (this.isKw('end_var')) { this.next(); return }
      if (this.eof() || (this.t.k === 'kw' && (BODY_END.has(this.t.v) || STMT_START.has(this.t.v)))) {
        this.error(`This ${kwTok.raw.toUpperCase()} block is missing its END_VAR`, kwTok)
        return
      }
      const startP = this.p
      try {
        this.parseVarLine(into, section as VarSection, constant, retain, attrs)
      } catch (e) {
        if (!(e instanceof ParseError)) throw e
        while (!this.eof() && !this.isOp(';') && !this.isKw('end_var') && !(this.t.k === 'kw' && BODY_END.has(this.t.v))) this.next()
        if (this.isOp(';')) this.next()
      }
      if (this.p === startP) this.next()
    }
  }

  parseVarLine(into: VarDecl[], section: VarSection, constant: boolean, retain: boolean, attrs: string[]) {
    const names: Token[] = [this.expectIdent('a variable name')]
    while (this.isOp(',')) { this.next(); names.push(this.expectIdent('a variable name')) }
    let at: string | undefined
    if (this.isKw('at')) {
      this.next()
      if (this.t.k === 'id' && this.t.v[0] === '%') at = this.next().v
      else this.fail('Expected an address after AT, such as %I* for an input or %Q* for an output')
    }
    if (this.isOp(':=')) this.fail(`A declaration needs a type before the value: ${names[0].raw} : INT := …`)
    this.expectOp(':', `Expected ":" and a type after ${names[names.length - 1].raw}, like ${names[names.length - 1].raw} : BOOL;`)
    const type = this.parseTypeRef()
    let ctorArgs: Arg[] | undefined
    if (this.isOp('(')) { this.next(); ctorArgs = this.parseArgs() }
    let init: Init | undefined
    let refInit = false
    if (this.isOp(':=')) { this.next(); init = this.parseInit() }
    else if (this.isOp('ref=')) { this.next(); refInit = true; const e = this.parseExpr(); init = { k: 'expr', e, loc: e.loc } }
    if (this.isOp(';')) this.next()
    else this.error(`Missing ";" after the declaration of ${names[0].raw}`, { ...this.loc(this.prev()), pos: this.prev().end, end: this.prev().end + 1 })
    const comment = this.prev().comment
    for (const n of names) {
      into.push({ name: n.v, raw: n.raw, type, init, refInit, ctorArgs, at, section, constant, retain, comment, attrs, loc: this.loc(n) })
    }
  }

  parseInit(): Init {
    const t = this.t
    if (this.isOp('[')) {
      this.next()
      const items: { count?: Expr; value: Init }[] = []
      while (!this.isOp(']')) {
        const p2 = this.peek(2)
        if ((this.t.k === 'int' || (this.isIdent() && p2.k === 'op' && (p2.v === '(' || p2.v === '['))) && this.isOp('(', this.peek())) {
          const c = this.next()
          this.next()
          const vals: Init[] = []
          while (!this.isOp(')')) {
            vals.push(this.parseInit())
            if (!this.isOp(',')) break
            this.next()
          }
          this.expectOp(')')
          const count: Expr = c.k === 'int' ? { k: 'lit', ty: 'anyint', value: c.v, loc: this.loc(c) } : { k: 'name', name: c.v, raw: c.raw, loc: this.loc(c) }
          if (vals.length === 1) items.push({ count, value: vals[0] })
          else items.push({ count, value: { k: 'array', items: vals.map(v => ({ value: v })), loc: this.loc(c) } })
        } else items.push({ value: this.parseInit() })
        if (!this.isOp(',')) break
        this.next()
      }
      this.expectOp(']', 'This list of values is missing its closing "]"')
      return { k: 'array', items, loc: this.span(this.loc(t)) }
    }
    if (this.isOp('(') && this.isOp(')', this.peek())) {
      this.next(); this.next()
      return { k: 'struct', fields: [], loc: this.span(this.loc(t)) }
    }
    if (this.isOp('(') && this.isIdent(this.peek()) && this.isOp(':=', this.peek(2))) {
      this.next()
      const fields: { name: string; value: Init; loc: Loc }[] = []
      while (!this.isOp(')')) {
        const n = this.expectIdent('a member name')
        this.expectOp(':=')
        fields.push({ name: n.v, value: this.parseInit(), loc: this.loc(n) })
        if (!this.isOp(',')) break
        this.next()
      }
      this.expectOp(')')
      return { k: 'struct', fields, loc: this.span(this.loc(t)) }
    }
    const e = this.parseExpr()
    return { k: 'expr', e, loc: e.loc }
  }

  // ───────── types ─────────
  parseTypeRef(): TypeRef {
    const t = this.t
    if (this.isKw('array')) {
      this.next()
      this.expectOp('[', 'Expected the bounds after ARRAY, like ARRAY[0..9] OF INT')
      const dims: { lo: Expr; hi: Expr }[] = []
      if (this.isOp('*')) {
        // ARRAY[*] or ARRAY[*, *]: the bounds come with the array that is handed in
        let open = 0
        for (;;) {
          if (!this.isOp('*')) this.fail('An array has all its bounds given or all left open: ARRAY[*, *]')
          this.next(); open++
          if (!this.isOp(',')) break
          this.next()
        }
        this.expectOp(']')
        this.expectKw('of', 'Expected OF and the element type, like ARRAY[*] OF INT')
        const elem = this.parseTypeRef()
        return { k: 'array', dims: [], open, elem, loc: this.span(this.loc(t)) }
      }
      for (;;) {
        const lo = this.parseExpr()
        this.expectOp('..', 'Array bounds are written as low..high, like ARRAY[0..9]')
        const hi = this.parseExpr()
        dims.push({ lo, hi })
        if (!this.isOp(',')) break
        this.next()
      }
      this.expectOp(']')
      this.expectKw('of', 'Expected OF and the element type, like ARRAY[0..9] OF INT')
      const elem = this.parseTypeRef()
      return { k: 'array', dims, elem, loc: this.span(this.loc(t)) }
    }
    if (this.isKw('pointer') || this.isKw('reference')) {
      const which = this.next().v
      this.expectKw('to', `Expected TO after ${which.toUpperCase()}`)
      const to = this.parseTypeRef()
      return { k: which === 'pointer' ? 'pointer' : 'reference', to, loc: this.span(this.loc(t)) }
    }
    if (this.isOp('(')) {
      this.next()
      const members = this.parseEnumMembers()
      this.expectOp(')')
      let base: TypeRef | undefined
      if (this.isIdent()) base = this.parseTypeRef()
      return { k: 'enum', members, base, loc: this.span(this.loc(t)) }
    }
    if (!this.isIdent()) {
      if (this.t.k === 'kw') this.fail(`Expected a type here, found ${this.describe(this.t)}`)
      this.fail(`Expected a type such as BOOL, INT or TON here, found ${this.describe(this.t)}`)
    }
    let nameTok = this.next()
    // Library-qualified names: Tc2_Standard.TON is TON, and the compiler is told which library was named
    let ns: string | undefined
    while (this.isOp('.') && this.isIdent(this.peek())) { ns = nameTok.v; this.next(); nameTok = this.next() }
    const ref: TypeRef = { k: 'name', name: nameTok.v, raw: nameTok.raw, ns, loc: this.loc(nameTok) }
    if (nameTok.v === 'string' || nameTok.v === 'wstring') {
      if (this.isOp('(') || this.isOp('[')) {
        const close = this.next().v === '(' ? ')' : ']'
        ref.strLen = this.parseExpr()
        this.expectOp(close)
      }
    } else if (this.isOp('(')) {
      // subrange: INT (0..100). The base type is what matters here; the lower limit is kept, because a
      // variable of the type starts there.
      let depth = 0, i = this.p, isRange = false
      for (; i < this.toks.length; i++) {
        const x = this.toks[i]
        if (x.k === 'op' && x.v === '(') depth++
        else if (x.k === 'op' && x.v === ')') { depth--; if (depth === 0) break }
        else if (x.k === 'op' && x.v === '..' && depth === 1) isRange = true
        else if (x.k === 'eof' || (x.k === 'op' && x.v === ';')) break
      }
      if (isRange) {
        const end = i + 1
        try { this.p++; const lo = this.parseExpr(); if (this.isOp('..')) ref.lo = lo } catch { /* a limit that cannot be read is left out */ }
        this.p = end
      }
    }
    ref.loc = this.span(this.loc(t))
    return ref
  }

  parseEnumMembers(): EnumMember[] {
    const members: EnumMember[] = []
    for (;;) {
      this.takeAttrs()
      if (this.isOp(')')) break
      const n = this.expectIdent('an enum value name')
      const m: EnumMember = { name: n.v, raw: n.raw, loc: this.loc(n) }
      if (this.isOp(':=')) { this.next(); m.value = this.parseExpr() }
      members.push(m)
      if (this.isOp(',')) { m.comment = this.next().comment ?? n.comment } else { m.comment = this.prev().comment; break }
    }
    return members
  }

  parseTypeBlock(attrs: string[], attrStart: Token): TypeDecl[] {
    const typeKw = this.next()
    const out: TypeDecl[] = []
    let first = true
    while (!this.isKw('end_type') && !this.eof()) {
      const startTok = first ? attrStart : this.t
      const a = first ? attrs.concat(this.takeAttrs()) : this.takeAttrs()
      first = false
      if (this.isKw('end_type')) break
      if (this.t.k === 'kw' && !SOFT_KEYWORDS.has(this.t.v) && BODY_END.has(this.t.v)) {
        this.error('This TYPE is missing its END_TYPE', typeKw)
        return out
      }
      while (this.t.k === 'kw' && ACCESS.has(this.t.v) && this.isIdent(this.peek())) this.next()
      const nameTok = this.expectIdent('a name for this type')
      let ext: { name: string; loc: Loc } | undefined
      if (this.isKw('extends')) { this.next(); ext = this.qualifiedName('the name of the base struct') }
      this.expectOp(':', `Expected ":" after the type name, like TYPE ${nameTok.raw} : STRUCT`)
      let def: TypeDecl['def']
      if (this.isKw('struct') || this.isKw('union')) {
        const union = this.next().v === 'union'
        const fields: VarDecl[] = []
        const endKw = union ? 'end_union' : 'end_struct'
        for (;;) {
          const fa = this.takeAttrs()
          if (this.isKw(endKw)) { this.next(); break }
          if (this.eof() || (this.t.k === 'kw' && !SOFT_KEYWORDS.has(this.t.v) && BODY_END.has(this.t.v))) {
            this.error(`This ${union ? 'UNION' : 'STRUCT'} is missing its ${endKw.toUpperCase()}`, nameTok); break
          }
          const sp = this.p
          try { this.parseVarLine(fields, 'var', false, false, fa) } catch (e) {
            if (!(e instanceof ParseError)) throw e
            while (!this.eof() && !this.isOp(';') && !this.isKw(endKw) && !this.isKw('end_type')) this.next()
            if (this.isOp(';')) this.next()
          }
          if (this.p === sp) this.next()
        }
        def = { k: 'struct', fields, extends: ext, union }
      } else if (this.isOp('(')) {
        this.next()
        const members = this.parseEnumMembers()
        this.expectOp(')', 'This list of enum values is missing its closing ")"')
        let base: TypeRef | undefined
        if (this.isIdent()) base = this.parseTypeRef()
        let d: Expr | undefined
        if (this.isOp(':=')) { this.next(); d = this.parseExpr() }
        def = { k: 'enum', members, base, def: d }
      } else {
        const type = this.parseTypeRef()
        let init: Init | undefined
        if (this.isOp(':=')) { this.next(); init = this.parseInit() }
        def = { k: 'alias', type, init }
      }
      if (this.isOp(';')) this.next()
      out.push({ k: 'type', name: nameTok.v, raw: nameTok.raw, def, attrs: a, loc: this.loc(nameTok), start: startTok.pos, end: this.prev().end })
    }
    if (this.isKw('end_type')) { this.next(); if (out.length) out[out.length - 1].end = this.prev().end }
    else this.error('This TYPE is missing its END_TYPE', typeKw)
    return out
  }

  // ───────── statements ─────────
  /** Parse statements until one of `stops`, the end of the surrounding POU, or the file. */
  parseBlock(stops: Set<string> | null, caseArm = false): Stmt[] {
    const out: Stmt[] = []
    for (;;) {
      const t = this.t
      if (t.k === 'eof') break
      if (t.k === 'pragma') { this.next(); continue }
      if (t.k === 'kw') {
        if (stops && stops.has(t.v) && !(SOFT_KEYWORDS.has(t.v) && this.softUsedAsName())) break
        if (BODY_END.has(t.v)) break
        if (BLOCK_WORDS.has(t.v)) {
          if (stops) break
          this.error(`${t.raw.toUpperCase()} has nothing to close here`, t)
          this.next()
          continue
        }
        if (this.isMemberStart()) break
      }
      if (caseArm && this.looksLikeCaseLabel()) break
      try {
        const s = this.parseStmt()
        if (s) out.push(s)
        if (this.extra.length) { out.push(...this.extra); this.extra = [] }
      } catch (e) {
        if (!(e instanceof ParseError)) throw e
        this.sync()
      }
    }
    return out
  }

  /** `set := 3;` uses SET as a variable, `SET … END_SET` does not. */
  softUsedAsName(): boolean {
    const n = this.peek()
    return n.k === 'op' && (ASSIGN_OPS.has(n.v) || n.v === '.' || n.v === '[' || n.v === '(')
  }

  endStmt() {
    if (this.isOp(';')) { this.next(); return }
    const p = this.prev()
    this.error('Missing ";" at the end of this statement', { file: this.file, pos: p.end, end: p.end + 1, line: p.line, col: p.col + (p.end - p.pos) })
  }

  parseStmt(): Stmt | null {
    const t = this.t
    if (this.isOp(';')) { this.next(); return null }
    if (t.k === 'kw') {
      switch (t.v) {
        case 'if': return this.parseIf()
        case 'case': return this.parseCase()
        case 'for': return this.parseFor()
        case 'while': {
          this.next()
          const cond = this.parseExpr()
          this.expectKw('do', `Expected DO after the WHILE condition, found ${this.describe(this.t)}`)
          const body = this.parseBlock(new Set(['end_while']))
          this.closeBlock('end_while', t, 'WHILE')
          return { k: 'while', cond, body, loc: this.loc(t) }
        }
        case 'repeat': {
          this.next()
          const body = this.parseBlock(new Set(['until', 'end_repeat']))
          if (!this.isKw('until')) this.fail('This REPEAT is missing its UNTIL condition', t)
          this.next()
          const until = this.parseExpr()
          if (this.isOp(';')) this.next()
          this.closeBlock('end_repeat', t, 'REPEAT')
          return { k: 'repeat', body, until, loc: this.loc(t) }
        }
        case 'exit': this.next(); this.endStmt(); return { k: 'exit', loc: this.loc(t) }
        case 'continue': this.next(); this.endStmt(); return { k: 'continue', loc: this.loc(t) }
        case 'return': this.next(); this.endStmt(); return { k: 'return', loc: this.loc(t) }
      }
    }
    const e = this.parseExpr()
    if (this.t.k === 'op' && ASSIGN_OPS.has(this.t.v)) {
      const op = this.next().v as ':=' | 's=' | 'r=' | 'ref='
      let value = this.parseExpr()
      if (op === ':=' && this.isOp(':=')) {
        // a := b := c  assigns c to b, then b to a
        const targets = [e, value]
        while (this.isOp(':=')) { this.next(); targets.push(this.parseExpr()) }
        value = targets.pop()!
        this.endStmt()
        const stmts: Stmt[] = []
        for (let i = targets.length - 1; i >= 0; i--) {
          stmts.push({ k: 'assign', op: ':=', target: targets[i], value: i === targets.length - 1 ? value : targets[i + 1], loc: this.span(targets[i].loc) })
        }
        this.extra.push(...stmts.slice(1))
        return stmts[0]
      }
      this.endStmt()
      return { k: 'assign', op, target: e, value, loc: this.span(e.loc) }
    }
    if (e.k === 'call' || (e.k === 'member' && this.isOp(';'))) { this.endStmt(); return { k: 'expr', e, loc: e.loc } }
    if (e.k === 'bin' && e.op === '=') this.fail('This compares two values and throws the result away. Use := to assign', e.loc)
    if (this.isOp(':')) this.fail('Unexpected ":". Use := to assign a value', this.t)
    if (e.k === 'name' || e.k === 'member') {
      if (this.isOp(';')) this.fail(`"${this.src.slice(e.loc.pos, e.loc.end)}" on its own does nothing. To call a function block write ${this.src.slice(e.loc.pos, e.loc.end)}();`, e.loc)
      this.fail(`Unexpected ${this.describe(this.t)} after "${this.src.slice(e.loc.pos, e.loc.end)}"`, this.t)
    }
    this.fail('This expression is not a statement. Assign its result to a variable with :=', e.loc)
  }

  closeBlock(endKw: string, open: Token, what: string) {
    if (this.isKw(endKw)) { this.next(); if (this.isOp(';')) this.next(); return }
    this.error(`This ${what} is missing its ${endKw.toUpperCase()}`, open)
  }

  parseIf(): Stmt {
    const ifTok = this.next()
    const branches: { cond: Expr; body: Stmt[] }[] = []
    const stops = new Set(['elsif', 'else', 'end_if'])
    let cond = this.parseExpr()
    this.expectKw('then', `Expected THEN after the IF condition, found ${this.describe(this.t)}`)
    branches.push({ cond, body: this.parseBlock(stops) })
    let els: Stmt[] | undefined
    for (;;) {
      if (this.isKw('elsif')) {
        this.next()
        cond = this.parseExpr()
        this.expectKw('then', `Expected THEN after the ELSIF condition, found ${this.describe(this.t)}`)
        branches.push({ cond, body: this.parseBlock(stops) })
      } else if (this.isKw('else')) {
        this.next()
        els = this.parseBlock(new Set(['end_if']))
        break
      } else break
    }
    this.closeBlock('end_if', ifTok, 'IF')
    return { k: 'if', branches, else: els, loc: this.loc(ifTok) }
  }

  parseCaseLabels(): CaseLabel[] {
    const labels: CaseLabel[] = []
    for (;;) {
      const lo = this.parseExpr()
      let hi: Expr | undefined
      if (this.isOp('..')) { this.next(); hi = this.parseExpr() }
      labels.push({ lo, hi })
      if (!this.isOp(',')) break
      this.next()
    }
    return labels
  }

  looksLikeCaseLabel(): boolean {
    const t = this.t
    if (!(t.k === 'int' || t.k === 'id' || t.k === 'time' || t.k === 'str' || t.k === 'real' || (t.k === 'op' && (t.v === '-' || t.v === '(')) || (t.k === 'kw' && (t.v === 'true' || t.v === 'false' || SOFT_KEYWORDS.has(t.v))))) return false
    const save = this.p
    this.spec++
    let ok = false
    try { this.parseCaseLabels(); ok = this.isOp(':') } catch (e) { if (!(e instanceof ParseError)) throw e }
    this.spec--
    this.p = save
    return ok
  }

  parseCase(): Stmt {
    const caseTok = this.next()
    const sel = this.parseExpr()
    this.expectKw('of', `Expected OF after CASE ${this.src.slice(sel.loc.pos, sel.loc.end)}`)
    const arms: { labels: CaseLabel[]; body: Stmt[] }[] = []
    let els: Stmt[] | undefined
    const stops = new Set(['else', 'end_case'])
    for (;;) {
      while (this.t.k === 'pragma') this.next()
      if (this.isKw('else')) { this.next(); els = this.parseBlock(new Set(['end_case'])); break }
      if (this.eof() || this.isKw('end_case') || (this.t.k === 'kw' && (BODY_END.has(this.t.v) || BLOCK_WORDS.has(this.t.v)))) break
      const startP = this.p
      let labels: CaseLabel[] = []
      try {
        labels = this.parseCaseLabels()
        this.expectOp(':', `Expected ":" after the CASE value, found ${this.describe(this.t)}`)
      } catch (e) {
        if (!(e instanceof ParseError)) throw e
        this.sync()
      }
      const body = this.parseBlock(stops, true)
      if (labels.length) arms.push({ labels, body })
      if (this.p === startP) this.next()
    }
    this.closeBlock('end_case', caseTok, 'CASE')
    return { k: 'case', sel, arms, else: els, loc: this.loc(caseTok) }
  }

  parseFor(): Stmt {
    const forTok = this.next()
    const v = this.parsePostfix()
    this.expectOp(':=', `Expected ":=" after the FOR variable, like FOR i := 0 TO 9 DO`)
    const from = this.parseExpr()
    this.expectKw('to', `Expected TO in the FOR loop, like FOR i := 0 TO 9 DO`)
    const to = this.parseExpr()
    let by: Expr | undefined
    if (this.isKw('by')) { this.next(); by = this.parseExpr() }
    this.expectKw('do', `Expected DO at the end of the FOR line, found ${this.describe(this.t)}`)
    const body = this.parseBlock(new Set(['end_for']))
    this.closeBlock('end_for', forTok, 'FOR')
    return { k: 'for', v, from, to, by, body, loc: this.loc(forTok) }
  }

  // ───────── expressions ─────────
  parseExpr(): Expr { return this.parseOr() }

  bin(op: string, l: Expr, r: Expr): Expr { return { k: 'bin', op, l, r, loc: { ...l.loc, end: r.loc.end } } }

  parseOr(): Expr {
    let l = this.parseXor()
    while (this.isKw('or') || this.isKw('or_else')) { const op = this.next().v; l = this.bin(op, l, this.parseXor()) }
    return l
  }
  parseXor(): Expr {
    let l = this.parseAnd()
    while (this.isKw('xor')) { this.next(); l = this.bin('xor', l, this.parseAnd()) }
    return l
  }
  parseAnd(): Expr {
    let l = this.parseEq()
    while (this.isKw('and') || this.isKw('and_then') || this.isOp('&')) {
      const t = this.next()
      l = this.bin(t.v === '&' ? 'and' : t.v, l, this.parseEq())
    }
    return l
  }
  parseEq(): Expr {
    let l = this.parseRel()
    while (this.isOp('=') || this.isOp('<>')) { const op = this.next().v; l = this.bin(op, l, this.parseRel()) }
    return l
  }
  parseRel(): Expr {
    let l = this.parseAdd()
    while (this.isOp('<') || this.isOp('>') || this.isOp('<=') || this.isOp('>=')) { const op = this.next().v; l = this.bin(op, l, this.parseAdd()) }
    return l
  }
  parseAdd(): Expr {
    let l = this.parseMul()
    while (this.isOp('+') || this.isOp('-')) { const op = this.next().v; l = this.bin(op, l, this.parseMul()) }
    return l
  }
  parseMul(): Expr {
    let l = this.parsePow()
    while (this.isOp('*') || this.isOp('/') || this.isKw('mod')) { const op = this.next().v; l = this.bin(op, l, this.parsePow()) }
    return l
  }
  parsePow(): Expr {
    let l = this.parseUnary()
    while (this.isOp('**')) { this.next(); l = this.bin('**', l, this.parseUnary()) }
    return l
  }
  parseUnary(): Expr {
    const t = this.t
    if (this.isOp('-') || this.isOp('+')) {
      this.next()
      const e = this.parseUnary()
      if (t.v === '+') return e
      if (e.k === 'lit' && (e.ty === 'anyint' || e.ty === 'anyreal') && typeof e.value === 'number') return { ...e, value: -e.value, loc: { ...this.loc(t), end: e.loc.end } }
      return { k: 'un', op: '-', e, loc: { ...this.loc(t), end: e.loc.end } }
    }
    if (this.isKw('not')) {
      this.next()
      const e = this.parseUnary()
      return { k: 'un', op: 'not', e, loc: { ...this.loc(t), end: e.loc.end } }
    }
    return this.parsePostfix()
  }

  parsePostfix(): Expr {
    let e = this.parsePrimary()
    for (;;) {
      if (this.isOp('.')) {
        const n = this.peek()
        if (n.k === 'int' && n.ty === undefined && /^\d+$/.test(n.raw)) {
          this.next(); this.next()
          e = { k: 'bit', obj: e, bit: n.v, loc: { ...e.loc, end: n.end } }
        } else if (this.isIdent(n)) {
          this.next(); this.next()
          e = { k: 'member', obj: e, name: n.v, raw: n.raw, loc: { ...e.loc, end: n.end }, nameLoc: this.loc(n) }
        } else {
          this.next()
          this.fail(`Expected a member name after ".", found ${this.describe(this.t)}`)
        }
      } else if (this.isOp('[')) {
        this.next()
        const idx: Expr[] = [this.parseExpr()]
        while (this.isOp(',')) { this.next(); idx.push(this.parseExpr()) }
        this.expectOp(']', `This index is missing its closing "]"`)
        e = { k: 'index', obj: e, idx, loc: this.span(e.loc) }
      } else if (this.isOp('^')) {
        this.next()
        e = { k: 'deref', obj: e, loc: this.span(e.loc) }
      } else if (this.isOp('(')) {
        this.next()
        const args = this.parseArgs()
        e = { k: 'call', fn: e, args, loc: this.span(e.loc) }
      } else break
    }
    return e
  }

  /** Arguments after an opening "(" up to and including ")". */
  parseArgs(): Arg[] {
    const args: Arg[] = []
    while (!this.isOp(')')) {
      const t = this.t
      if (this.isIdent() && this.isOp(':=', this.peek())) {
        this.next(); this.next()
        // TwinCAT accepts an input with nothing after := and leaves it unchanged
        if (this.isOp(',') || this.isOp(')')) args.push({ name: t.v, loc: this.loc(t) })
        else args.push({ name: t.v, value: this.parseExpr(), loc: this.loc(t) })
      } else if (this.isIdent() && this.isOp('=>', this.peek())) {
        this.next(); this.next()
        const a: Arg = { name: t.v, out: true, loc: this.loc(t) }
        if (!this.isOp(',') && !this.isOp(')')) a.value = this.parseExpr()
        args.push(a)
      } else {
        const v = this.parseExpr()
        args.push({ value: v, loc: v.loc })
      }
      if (!this.isOp(',')) break
      this.next()
    }
    this.expectOp(')', `This call is missing its closing ")". Found ${this.describe(this.t)}`)
    return args
  }

  parsePrimary(): Expr {
    const t = this.t
    switch (t.k) {
      case 'int': this.next(); return { k: 'lit', ty: t.ty ?? 'anyint', value: t.ty === 'bool' ? t.v !== 0 : t.v, loc: this.loc(t) }
      case 'real': this.next(); return { k: 'lit', ty: t.ty ?? 'anyreal', value: t.v, loc: this.loc(t) }
      case 'time': this.next(); return { k: 'lit', ty: t.ty!, value: t.v, loc: this.loc(t) }
      case 'date': this.next(); return { k: 'lit', ty: t.ty!, value: t.v, loc: this.loc(t) }
      case 'str': this.next(); return { k: 'lit', ty: t.ty!, value: t.v, loc: this.loc(t) }
      case 'op':
        if (t.v === '(') {
          this.next()
          const e = this.parseExpr()
          this.expectOp(')', `This bracket is never closed. Expected ")" but found ${this.describe(this.t)}`)
          return e
        }
        break
      case 'kw':
        if (t.v === 'true' || t.v === 'false') { this.next(); return { k: 'lit', ty: 'bool', value: t.v === 'true', loc: this.loc(t) } }
        if (t.v === 'this') { this.next(); return { k: 'this', loc: this.loc(t) } }
        if (t.v === 'super') { this.next(); return { k: 'super', loc: this.loc(t) } }
        if (SOFT_KEYWORDS.has(t.v)) { this.next(); return { k: 'name', name: t.v, raw: t.raw, loc: this.loc(t) } }
        break
      case 'id':
        if (t.v[0] === '%') this.fail('An address like %IX0.0 belongs in a declaration after AT, not in the code. Give the signal a name and use that')
        this.next()
        return { k: 'name', name: t.v, raw: t.raw, loc: this.loc(t) }
    }
    if (t.k === 'op' && t.v === ':=') this.fail('Expected a value before ":="')
    this.fail(`Expected a value here, found ${this.describe(t)}`)
  }
}
