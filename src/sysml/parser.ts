// Reads a part of the SysML v2 textual notation: the part that says something a PLC can do.
// Written from the grammar in the OMG specification (clause 8.2.2 of SysML v2, 8.2.5.8 of KerML for
// expressions). What is outside this part is an error with the line and the name of the construct:
// a model is never translated with something silently left out.

export interface Loc { line: number; col: number }
export interface Problem extends Loc { severity: 'error' | 'note'; msg: string }

export interface Ref extends Loc { path: string[] }
export type Expr = Loc & (
  | { k: 'bool'; v: boolean }
  | { k: 'int'; v: number }
  | { k: 'real'; v: number }
  | { k: 'str'; v: string }
  | { k: 'ref'; path: string[] }
  | { k: 'un'; op: '-' | '+' | 'not'; e: Expr }
  | { k: 'bin'; op: string; l: Expr; r: Expr }
  | { k: 'if'; c: Expr; a: Expr; b: Expr }
  | { k: 'unit'; e: Expr; unit: Ref })

export type Stmt = Loc & (
  | { k: 'assign'; to: Ref; e: Expr }
  | { k: 'if'; c: Expr; a: Stmt[]; b: Stmt[] }
  | { k: 'use'; ref: Ref }
  | { k: 'block'; name: string; doc: string; body: Stmt[] }
  | { k: 'loop'; body: Stmt[] })

export type Trigger = Loc & ({ k: 'signal'; type: Ref; via?: Ref } | { k: 'when'; e: Expr } | { k: 'after'; e: Expr })
export interface Transition extends Loc { name: string; doc: string; from: Ref; trigger?: Trigger; guard?: Expr; effect: Stmt[]; to: Ref }

export type Kind = 'root' | 'package' | 'import' | 'part' | 'attribute' | 'enum' | 'item' | 'port' | 'action' | 'state'
  | 'requirement' | 'subject' | 'constraint' | 'assert' | 'satisfy' | 'bind' | 'connect'

/** One element of a model: a definition or a usage, with what it holds. */
export interface El extends Loc {
  kind: Kind
  def: boolean
  name: string
  short: string
  doc: string
  parent: El | null
  body: El[]
  dir?: 'in' | 'out'
  abstract?: boolean
  types: Ref[]
  conjugated?: boolean
  supers: Ref[]
  redefines: Ref[]
  value?: { op: '=' | ':='; e: Expr }
  /** Import: what is imported, and whether it is a whole package (::*). */
  ref?: Ref
  all?: boolean
  /** Action: what it does. */
  stmts?: Stmt[]
  /** State. */
  entry?: Stmt[]; do?: Stmt[]; exit?: Stmt[]; initial?: Ref; transitions?: Transition[]
  /** Requirement: its assumed and required constraints. */
  constraints?: (Loc & { kind: 'assume' | 'require'; e: Expr })[]
  /** Constraint and assert: the condition. */
  cond?: Expr
  /** bind, connect: the two ends. satisfy: the requirement and the part. */
  a?: Ref; b?: Ref
}

export const RESERVED = new Set(`about abstract accept action actor after alias all allocate allocation analysis and as assert assign assume at attribute
bind binding by calc case comment concern connect connection constant constraint crosses decide def default defined dependency derived do doc else end entry enum
event exhibit exit expose false filter first flow for fork frame from hastype if implies import in include individual inout interface istype
item join language library locale loop merge message meta metadata new nonunique not null objective occurrence of or ordered out package parallel
part perform port private protected public redefines ref references render rendering rep require requirement return satisfy send snapshot specializes
stakeholder standard state subject subsets succession terminate then timeslice to transition true until use variant variation verification verify via
view viewpoint when while xor`.split(/\s+/))

interface Tok extends Loc { k: 'id' | 'name' | 'num' | 'str' | 'op' | 'doc' | 'eof'; v: string; lead: string }

class Stop extends Error { constructor(public at: Loc, msg: string) { super(msg) } }

const OPS = ['!==', '===', ':>>', '::>', ':>', ':=', '::', '==', '!=', '<=', '>=', '=>', '->', '**', '..', '.?', '??', '@@']

/** The text of a comment without its stars. */
const plain = (s: string) => s.split('\n').map(l => l.replace(/^\s*\*? ?/, '').trimEnd()).join('\n').trim()

function lex(src: string, problems: Problem[], after: Map<number, string>): Tok[] {
  const out: Tok[] = []
  let i = 0, line = 1, start = 0, notes: string[] = [], noteEnd = 0
  const text = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const skipTo = (n: number) => { for (; i < n; i++) if (text[i] === '\n') { line++; start = i + 1 } }
  const push = (k: Tok['k'], v: string, end: number) => {
    out.push({ k, v, line, col: i - start + 1, lead: noteEnd >= line - 1 ? notes.join('\n') : '' })
    notes = []
    skipTo(end)
  }
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) { skipTo(i + 1); continue }
    if (text.startsWith('//*', i)) { const e = text.indexOf('*/', i); skipTo(e < 0 ? text.length : e + 2); continue }
    if (text.startsWith('//', i)) {
      let e = text.indexOf('\n', i)
      if (e < 0) e = text.length
      // a note on the same line as code belongs to that line, not to what follows
      if (!out.length || out[out.length - 1].line !== line) { if (noteEnd < line - 1) notes = []; notes.push(text.slice(i + 2, e).trim()); noteEnd = line } else after.set(line, text.slice(i + 2, e).trim())
      skipTo(e); continue
    }
    if (text.startsWith('/*', i)) {
      const e = text.indexOf('*/', i)
      if (e < 0) { problems.push({ severity: 'error', line, col: i - start + 1, msg: 'This comment is never closed with */' }); break }
      push('doc', plain(text.slice(i + 2, e)), e + 2); continue
    }
    if (c === "'" || c === '"') {
      let e = i + 1
      while (e < text.length && text[e] !== c && text[e] !== '\n') e += text[e] === '\\' ? 2 : 1
      if (text[e] !== c) { problems.push({ severity: 'error', line, col: i - start + 1, msg: c === "'" ? 'This name is never closed with \'' : 'This text is never closed with "' }); skipTo(e); continue }
      push(c === "'" ? 'name' : 'str', text.slice(i + 1, e).replace(/\\(.)/g, (_, x) => ({ n: '\n', t: '\t' } as Record<string, string>)[x] ?? x), e + 1); continue
    }
    let m = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 60))
    if (m) { push('num', m[0], i + m[0].length); continue }
    m = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(text.slice(i, i + 200))
    if (m) { push('id', m[0], i + m[0].length); continue }
    const op = OPS.find(o => text.startsWith(o, i)) ?? c
    push('op', op, i + op.length)
  }
  out.push({ k: 'eof', v: '', line, col: i - start + 1, lead: '' })
  return out
}

const HINTS: Record<string, string> = {
  send: 'Set an "out attribute" instead of sending a message',
  perform: 'Put the action in the entry, do or exit of a state',
  flow: 'Use "connect a.port to b.port" or "bind a.x = b.y"',
  interface: 'Use "connect a.port to b.port"',
  connection: 'Use "connect a.port to b.port"',
  fork: 'Two things at the same time are two state machines in one part, or two parts',
  join: 'Two things at the same time are two state machines in one part, or two parts',
  decide: 'Use "if condition { ... } else { ... }"',
  while: 'A PLC program must not wait in a loop: use a state, or "loop { ... }" in a do action, which makes one pass per scan',
  for: 'A PLC program must not wait in a loop: use a state, or "loop { ... }" in a do action, which makes one pass per scan',
}

export class Parser {
  toks: Tok[]
  p = 0
  /** Notes that stand behind code, by line. */
  after = new Map<number, string>()
  constructor(src: string, public problems: Problem[]) { this.toks = lex(src, problems, this.after) }

  /** Its doc, else the note behind it on the same line, else the notes above it. */
  describe(e: El, lead: string) {
    if (e.doc) return
    const end = this.toks[this.p - 1]?.line
    e.doc = (end === e.line && this.after.get(end)) || lead
  }

  get t() { return this.toks[this.p] }
  peek(n = 1) { return this.toks[Math.min(this.p + n, this.toks.length - 1)] }
  is(v: string, t = this.t) { return (t.k === 'id' || t.k === 'op') && t.v === v }
  take(v: string) { if (this.is(v)) { this.p++; return true } return false }
  show(t = this.t) { return t.k === 'eof' ? 'the end of the file' : t.k === 'doc' ? 'a comment' : `"${t.v}"` }
  need(v: string, after: string) { if (!this.take(v)) throw new Stop(this.t, `Expected "${v}" ${after}, found ${this.show()}`) }
  isName(t = this.t) { return t.k === 'name' || (t.k === 'id' && !RESERVED.has(t.v)) }

  name(what: string): string {
    if (this.isName()) return this.toks[this.p++].v
    if (this.t.k === 'id') throw new Stop(this.t, `"${this.t.v}" is a word of the language, so it cannot be the name of ${what} as it is. Write it in quotes: '${this.t.v}'`)
    throw new Stop(this.t, `Expected the name of ${what}, found ${this.show()}`)
  }
  /** A::B.c, with the segments in one list: which separator it was does not matter to what it can mean here. */
  ref(what: string): Ref {
    const { line, col } = this.t
    const path = [this.name(what)]
    while ((this.is('::') || this.is('.')) && this.isName(this.peek())) { this.p++; path.push(this.name(what)) }
    return { path, line, col }
  }

  unsupported(what: string, at: Loc = this.t, hint?: string): never {
    const h = hint ?? HINTS[what.split(' ')[0]]
    throw new Stop(at, `"${what}" is not supported${h ? `. ${h}` : ''}`)
  }

  /** After a problem: on to the end of the element that has it. */
  recover(from: number) {
    if (this.p === from) this.p++
    // braces that were opened before the problem was found
    let depth = 0
    for (let i = from; i < this.p; i++) { if (this.is('{', this.toks[i])) depth++; else if (this.is('}', this.toks[i])) depth-- }
    while (this.t.k !== 'eof') {
      if (this.is('{')) depth++
      else if (this.is('}')) { if (depth <= 0) return; if (--depth === 0) { this.p++; return } }
      else if (this.is(';') && depth <= 0) { this.p++; return }
      this.p++
    }
  }
  /** Run a parse step; a problem in it is noted and the step skipped. */
  guard(step: () => void) {
    const from = this.p
    try { step() } catch (e) {
      if (!(e instanceof Stop)) throw e
      this.problems.push({ severity: 'error', line: e.at.line, col: e.at.col, msg: e.message })
      this.recover(from)
    }
  }

  el(kind: Kind, parent: El | null, at: Loc = this.t): El {
    return { kind, def: false, name: '', short: '', doc: '', parent, body: [], types: [], supers: [], redefines: [], line: at.line, col: at.col }
  }

  model(): El {
    const root = this.el('root', null)
    while (this.t.k !== 'eof') {
      if (this.is('}')) { this.problems.push({ severity: 'error', line: this.t.line, col: this.t.col, msg: 'This } closes nothing' }); this.p++; continue }
      this.guard(() => this.member(root))
    }
    return root
  }

  /** { … } or ; */
  bodyOf(owner: El, item: () => void) {
    if (this.take(';')) return
    const open = this.t
    this.need('{', `or ";" after ${owner.name ? `"${owner.name}"` : `this ${owner.kind}`}`)
    while (!this.is('}')) {
      if (this.t.k === 'eof') throw new Stop(open, 'This { is never closed')
      this.guard(item)
    }
    this.p++
  }

  comment(owner: El): boolean {
    if (this.t.k === 'doc') { owner.doc = [owner.doc, this.t.v].filter(Boolean).join('\n'); this.p++; return true }
    if ((this.is('doc') || this.is('comment')) ) {
      this.p++
      if (this.is('<')) { this.p++; this.name('the comment'); this.need('>', 'after the short name') }
      if (this.isName()) this.p++
      if (this.is('about') || this.is('locale')) this.unsupported(`comment ${this.t.v}`, this.t, 'Put the comment inside the element it is about')
      if (this.peek(0).k !== 'doc') throw new Stop(this.t, `Expected the text of the comment between /* and */, found ${this.show()}`)
      owner.doc = [owner.doc, this.t.v].filter(Boolean).join('\n')
      this.p++
      return true
    }
    return false
  }

  /** <short> name : Type :> Super :>> redefined = value */
  declaration(e: El, what: string) {
    if (this.take('<')) { e.short = this.name(what); this.need('>', 'after the short name') }
    if (this.isName()) e.name = this.name(what)
    else if (this.t.k === 'id' && RESERVED.has(this.t.v) && !['defined', 'specializes', 'subsets', 'redefines', 'references', 'crosses', 'default', 'parallel', 'connect', 'ordered', 'nonunique', 'accept', 'by'].includes(this.t.v)) this.name(what)
    for (;;) {
      const at = this.t
      if (this.take(':') || (this.is('defined') && this.is('by', this.peek()) && (this.p += 2))) {
        do {
          if (this.take('~')) e.conjugated = true
          e.types.push(this.ref('a type'))
        } while (this.take(','))
      } else if (this.take(':>') || this.take('specializes') || this.take('subsets')) { do e.supers.push(this.ref('what it specializes')); while (this.take(',')) }
      else if (this.take(':>>') || this.take('redefines')) { do e.redefines.push(this.ref('what it redefines')); while (this.take(',')) }
      else if (this.is('[')) {
        if (this.peek().k === 'num' && this.peek().v === '1' && this.is(']', this.peek(2))) { this.p += 3; continue }
        this.unsupported('multiplicity [ ]', at, 'Write one element for each: part pump1 : Pump; part pump2 : Pump;')
      } else if (['::>', 'references', '=>', 'crosses', 'ordered', 'nonunique'].some(w => this.is(w))) this.unsupported(at.v, at)
      else break
    }
    if (!e.name && e.redefines.length === 1) e.name = e.redefines[0].path[e.redefines[0].path.length - 1]
    if (this.take('=')) e.value = { op: '=', e: this.expr() }
    else if (this.take(':=')) e.value = { op: ':=', e: this.expr() }
    else if (this.take('default')) { const op = this.take(':=') ? ':=' as const : '=' as const; this.take('='); e.value = { op, e: this.expr() } }
  }

  /** One member of a package, a definition or a usage. */
  member(owner: El) {
    if (this.comment(owner)) return
    const at = this.t, lead = at.lead
    if (this.is('private') || this.is('public') || this.is('protected')) this.p++
    if (this.is('import')) { this.importMember(owner); return }
    const mk = (kind: Kind) => { const e = this.el(kind, owner, at); e.doc = ''; return e }
    const done = (e: El) => { this.describe(e, lead); owner.body.push(e) }
    let dir: El['dir'], abstract = false
    if (this.is('in') || this.is('out')) dir = this.toks[this.p++].v as 'in' | 'out'
    if (this.take('abstract')) abstract = true
    const w = this.t.v

    if (this.t.k === 'id') switch (w) {
      case 'package': {
        this.p++
        const e = mk('package')
        this.declaration(e, 'the package')
        this.bodyOf(e, () => this.member(e))
        done(e); return
      }
      case 'part': case 'port': case 'item': case 'attribute': case 'enum': {
        this.p++
        const e = mk(w)
        e.def = this.take('def')
        e.dir = dir
        e.abstract = abstract
        this.declaration(e, `the ${w}${e.def ? ' def' : ''}`)
        if (e.def && !e.name) throw new Stop(at, `This ${w} def has no name`)
        if (w === 'enum' && e.def) this.bodyOf(e, () => this.enumMember(e))
        else this.bodyOf(e, () => this.member(e))
        done(e); return
      }
      case 'action': {
        this.p++
        const e = mk('action')
        e.def = this.take('def')
        this.declaration(e, 'the action')
        if (this.is('accept') || this.is('send')) this.unsupported(`${this.t.v} in an action`, this.t, 'Waiting for something is a state with a transition')
        e.stmts = []
        this.actionBody(e, e.stmts)
        done(e); return
      }
      case 'exhibit': case 'state': {
        this.p++
        const e = mk('state')
        if (w === 'exhibit' && !this.take('state')) {
          // exhibit someState;  shows a state that is declared elsewhere
          const r = this.ref('the state')
          e.name = r.path[r.path.length - 1]
          e.supers.push(r)
        } else { e.def = w === 'state' && this.take('def'); this.declaration(e, 'the state') }
        this.stateBody(e)
        done(e); return
      }
      case 'requirement': {
        this.p++
        const e = mk('requirement')
        e.def = this.take('def')
        this.declaration(e, 'the requirement')
        this.requirementBody(e)
        done(e); return
      }
      case 'constraint': case 'assert': case 'satisfy': {
        let how: string = w
        if (w === 'assert') {
          this.p++
          if (this.is('not')) this.unsupported('assert not')
          how = this.t.v
          if (how !== 'constraint' && how !== 'satisfy') this.unsupported('assert of a constraint that is declared elsewhere', at, 'Write the condition here: assert constraint name { ... }')
        }
        this.p++
        if (how === 'satisfy') {
          const e = mk('satisfy')
          if (this.is('requirement')) this.unsupported('satisfy requirement', at, 'Declare the requirement first, then write: satisfy name by part;')
          e.a = this.ref('the requirement')
          if (!this.take('by')) throw new Stop(this.t, `Which part satisfies "${e.a.path.join('.')}"? Write: satisfy ${e.a.path.join('.')} by part;`)
          e.b = this.ref('the part')
          this.bodyOf(e, () => { if (!this.comment(e)) this.unsupported(`${this.t.v} in a satisfy`) })
          done(e); return
        }
        const e = mk(w === 'assert' ? 'assert' : 'constraint')
        if (this.take('def')) this.unsupported('constraint def', at, 'Write the condition where it is needed: require constraint { ... }')
        this.declaration(e, 'the constraint')
        if (e.types.length) this.unsupported('constraint with a type', at, 'Write the condition where it is needed: assert constraint name { ... }')
        e.cond = this.condition(e)
        done(e); return
      }
      case 'bind': case 'binding': {
        this.p++
        const e = mk('bind')
        if (w === 'binding') { if (this.isName()) this.p++; this.need('bind', 'after the name of the binding') }
        e.a = this.ref('what is bound'); this.need('=', 'between the two ends of the binding'); e.b = this.ref('what it is bound to')
        this.bodyOf(e, () => { if (!this.comment(e)) this.unsupported(`${this.t.v} in a binding`) })
        done(e); return
      }
      case 'connect': {
        this.p++
        const e = mk('connect')
        if (this.is('(')) this.unsupported('connect with more than two ends')
        e.a = this.ref('the first end'); this.need('to', 'between the two ends of the connection'); e.b = this.ref('the second end')
        this.bodyOf(e, () => { if (!this.comment(e)) this.unsupported(`${this.t.v} in a connection`) })
        done(e); return
      }
      case 'subject': {
        this.p++
        const e = mk('subject')
        this.declaration(e, 'the subject')
        this.bodyOf(e, () => this.unsupported(`${this.t.v} in a subject`))
        done(e); return
      }
      case 'accept': case 'transition': case 'entry': case 'exit': case 'do': case 'then':
        throw new Stop(at, `"${w}" belongs inside a state`)
      case 'assign':
        throw new Stop(at, '"assign" belongs inside an action, for example: entry action { assign x := 1; }')
      case 'require': case 'assume':
        throw new Stop(at, `"${w}" belongs inside a requirement`)
      case 'redefines': break
      default:
        if (RESERVED.has(w)) this.unsupported(this.is('def', this.peek()) ? `${w} def` : w, at)
    }
    if (this.is('#') || this.is('@')) this.unsupported('metadata (# or @)', at)
    // a feature without a keyword:  in start : Boolean;   or   :>> limit = 5;
    if (this.isName() || this.is(':>>') || this.is('redefines')) {
      const e = mk('attribute')
      e.dir = dir
      this.declaration(e, 'the feature')
      this.bodyOf(e, () => this.member(e))
      done(e); return
    }
    throw new Stop(this.t, `Expected an element of the model, found ${this.show()}`)
  }

  importMember(owner: El) {
    const e = this.el('import', owner)
    this.p++
    if (this.is('all')) this.unsupported('import all')
    e.ref = this.ref('what is imported')
    if (this.take('::')) {
      if (this.is('**')) this.unsupported('import ::**', this.t, 'Import the packages one by one with ::*')
      this.need('*', 'after "::"')
      e.all = true
      if (this.is('::')) this.unsupported('import ::**', this.t, 'Import the packages one by one with ::*')
    }
    if (this.is('[')) this.unsupported('import with a filter')
    this.bodyOf(e, () => { if (!this.comment(e)) this.unsupported(`${this.t.v} in an import`) })
    owner.body.push(e)
  }

  enumMember(owner: El) {
    if (this.comment(owner)) return
    const e = this.el('attribute', owner), lead = this.t.lead
    this.take('enum')
    e.name = this.name('the enum value')
    if (this.is('=') || this.is(':') || this.is(':>') || this.is('{')) {
      if (!this.is('{')) this.unsupported('enum value with a value of its own', this.t, 'Write only the name')
    }
    this.bodyOf(e, () => { if (!this.comment(e)) this.unsupported('enum value with attributes', this.t, 'Write only the name') })
    this.describe(e, lead)
    owner.body.push(e)
  }

  // ───────── actions ─────────
  /** { … } or ; of an action. */
  actionBody(owner: El, out: Stmt[]) {
    if (this.take(';')) return
    this.block(owner, out)
  }
  block(owner: El, out: Stmt[]) {
    const open = this.t
    this.need('{', 'or ";" after the action')
    while (!this.is('}')) {
      if (this.t.k === 'eof') throw new Stop(open, 'This { is never closed')
      this.guard(() => this.stmt(owner, out))
    }
    this.p++
  }
  stmt(owner: El, out: Stmt[]) {
    if (this.comment(owner)) return
    this.take('then')
    const at = this.t, loc = { line: at.line, col: at.col }
    if (this.is('first') && this.peek().v === 'start') { this.p += 2; this.need(';', 'after "first start"'); return }
    if (this.t.k === 'id' && this.t.v === 'done') { this.p++; this.need(';', 'after "done"'); return }
    if (this.take('assign')) { out.push(this.assign(loc)); this.need(';', 'after the assignment'); return }
    if (this.take('if')) { out.push(this.ifStmt(owner, loc)); return }
    if (this.take('loop')) {
      if (this.take('action') && this.isName()) this.p++
      const body: Stmt[] = []
      this.block(owner, body)
      if (this.is('until')) this.unsupported('loop with until', this.t, 'Leave the state with a transition instead')
      out.push({ ...loc, k: 'loop', body }); return
    }
    if (this.take('perform')) { if (!this.take('action')) { out.push({ ...loc, k: 'use', ref: this.ref('the action') }); this.need(';', 'after the action'); return } this.p-- }
    if (this.take('action')) {
      const e = this.el('action', owner, at)
      this.declaration(e, 'the action')
      if (this.is('accept') || this.is('send') || this.is('assign')) {
        if (this.take('assign')) { out.push(this.assign(loc)); this.need(';', 'after the assignment'); return }
        this.unsupported(`${this.t.v} in an action`, this.t, 'Waiting for something is a state with a transition')
      }
      if (e.types.length) { this.typedAction(e, at); out.push({ ...loc, k: 'use', ref: e.types[0] }); this.emptyBody(at); return }
      const body: Stmt[] = []
      this.actionBody(e, body)
      out.push({ ...loc, k: 'block', name: e.name, doc: e.doc, body }); return
    }
    if (this.is('in') || this.is('out') || this.is('inout')) this.unsupported('action with parameters', at, 'Let the action read and write the attributes of the part')
    if (this.t.k === 'id' && RESERVED.has(this.t.v)) this.unsupported(this.t.v, at)
    if (this.isName()) throw new Stop(at, `Expected something an action can do, found "${at.v}". Use "assign ${at.v} := value;"`)
    throw new Stop(at, `Expected something an action can do, found ${this.show()}`)
  }
  typedAction(e: El, at: Tok) { if (e.types.length > 1) this.unsupported('action with more than one type', at) }
  emptyBody(at: Tok) {
    if (this.take(';')) return
    if (this.is('{') && this.is('}', this.peek())) { this.p += 2; return }
    this.unsupported('action with parameters', at, 'Let the action read and write the attributes of the part')
  }
  assign(loc: Loc): Stmt {
    const to = this.ref('what gets the value')
    this.need(':=', `after "${to.path.join('.')}"`)
    return { ...loc, k: 'assign', to, e: this.expr() }
  }
  ifStmt(owner: El, loc: Loc): Stmt {
    const c = this.expr(), a: Stmt[] = [], b: Stmt[] = []
    if (this.is('then')) this.unsupported('if ... then', this.t, 'Use "if condition { ... } else { ... }"')
    if (this.take('action') && this.isName()) this.p++
    this.block(owner, a)
    if (this.take('else')) {
      const at = { line: this.t.line, col: this.t.col }
      if (this.take('if')) b.push(this.ifStmt(owner, at))
      else { if (this.take('action') && this.isName()) this.p++; this.block(owner, b) }
    }
    return { ...loc, k: 'if', c, a, b }
  }
  /** What stands after entry, do and exit: an action written here, one declared elsewhere, or one assignment. */
  stateAction(owner: El, effect = false): Stmt[] {
    const out: Stmt[] = [], at = this.t, loc = { line: at.line, col: at.col }
    const end = () => { if (!effect) { if (this.is('{') && this.is('}', this.peek())) this.p += 2; else this.need(';', 'after the action') } }
    if (this.is(';') && !effect) { this.p++; return out }
    if (this.take('assign')) { out.push(this.assign(loc)); end(); return out }
    if (this.is('send') || this.is('accept')) this.unsupported(this.t.v, at)
    if (this.take('action')) {
      const e = this.el('action', owner, at)
      this.declaration(e, 'the action')
      if (this.take('assign')) { out.push(this.assign(loc)); end(); return out }
      if (e.types.length) {
        this.typedAction(e, at)
        out.push({ ...loc, k: 'use', ref: e.types[0] })
        if (!effect || this.is('{')) this.emptyBody(at)
        return out
      }
      const body: Stmt[] = []
      if (this.is('{')) this.block(e, body)
      else if (!effect) this.need(';', 'or { ... } after the action')
      out.push({ ...loc, k: 'block', name: e.name, doc: e.doc, body })
      return out
    }
    out.push({ ...loc, k: 'use', ref: this.ref('the action') })
    if (!effect || this.is('{')) this.emptyBody(at)
    return out
  }

  // ───────── states ─────────
  stateBody(e: El) {
    e.transitions = []
    if (this.is('parallel')) this.unsupported('parallel', this.t, 'Two things at the same time are two state machines in one part, or two parts')
    let last: Ref | null = null, afterEntry = false
    this.bodyOf(e, () => {
      if (this.comment(e)) return
      const at = this.t, w = at.k === 'id' ? at.v : ''
      const wasEntry = afterEntry
      afterEntry = false
      if (w === 'entry' || w === 'do' || w === 'exit') {
        this.p++
        if (e[w]) throw new Stop(at, `This state has two "${w}" actions`)
        e[w] = this.stateAction(e)
        afterEntry = w === 'entry'
        return
      }
      if (w === 'first' && this.peek().v === 'start' && this.is('then', this.peek(2))) {
        this.p += 3
        this.setInitial(e, this.ref('the first state'))
        this.need(';', 'after the first state'); return
      }
      if (w === 'then' && wasEntry) { this.p++; this.setInitial(e, this.ref('the first state')); this.need(';', 'after the first state'); return }
      if (w === 'if' && wasEntry) this.unsupported('if after entry', at, 'Name one first state, and leave it with a transition that has the condition')
      if (w === 'transition') {
        this.p++
        let name = ''
        // transition [name first] source …
        if (this.isName() && this.is('first', this.peek())) { name = this.name('the transition'); this.p++ } else this.take('first')
        this.transition(e, at, name, this.ref('the state it leaves'))
        return
      }
      if (['accept', 'if', 'then', 'do'].includes(w)) {
        if (!last) throw new Stop(at, `"${w}" has to follow the state it leaves, or use: transition first state ${w} ...`)
        this.transition(e, at, '', last)
        return
      }
      if (w === 'state') {
        const n = e.body.length
        this.member(e)
        const s = e.body[n]
        if (s && s.kind === 'state' && !s.def) last = { path: [s.name], line: s.line, col: s.col }
        return
      }
      if (w === 'in' || w === 'out' || w === 'inout') this.unsupported('state with parameters', at, 'Write the state inside the part def, where it can use the attributes of the part')
      if (w === 'attribute' || w === 'part') this.unsupported(`${w} inside a state`, at, 'Declare it in the part')
      this.member(e)
    })
  }
  setInitial(e: El, r: Ref) {
    if (e.initial) throw new Stop(r, `"${e.name}" already has a first state: ${e.initial.path.join('.')}`)
    e.initial = r
  }
  transition(owner: El, at: Tok, name: string, from: Ref) {
    const tr: Transition = { name, doc: at.lead, from, effect: [], to: from, line: at.line, col: at.col }
    if (this.is('accept')) {
      this.p++
      const t = this.t, loc = { line: t.line, col: t.col }
      if (this.take('when')) tr.trigger = { ...loc, k: 'when', e: this.expr() }
      else if (this.take('after')) tr.trigger = { ...loc, k: 'after', e: this.expr() }
      else if (this.is('at')) this.unsupported('accept at', t, 'Use "accept after" with a duration')
      else {
        // [name :] Signal [via port]
        if (this.isName() && this.is(':', this.peek())) this.p += 2
        else if (this.is(':')) this.p++
        const type = this.ref('the signal')
        let via: Ref | undefined
        if (this.take('via')) via = this.ref('the port')
        tr.trigger = { ...loc, k: 'signal', type, via }
      }
    }
    if (this.take('if')) tr.guard = this.expr()
    if (this.take('do')) tr.effect = this.stateAction(owner, true)
    this.need('then', 'and the next state')
    tr.to = this.ref('the next state')
    const holder = this.el('state', owner, at)
    this.bodyOf(holder, () => { if (!this.comment(holder)) this.unsupported(`${this.t.v} in a transition`) })
    if (holder.doc) tr.doc = holder.doc
    owner.transitions!.push(tr)
  }

  // ───────── requirements ─────────
  /** { condition } with comments around it. */
  condition(e: El): Expr {
    if (this.is(';')) throw new Stop(this.t, 'This constraint has no condition. Write it between { and }')
    this.need('{', 'before the condition')
    while (this.comment(e)) { /* its text goes with the element */ }
    if (this.is('in') || this.is('attribute')) this.unsupported('constraint with parameters', this.t, 'Use the attributes of the part in the condition')
    if (this.is('}')) throw new Stop(this.t, 'This constraint has no condition')
    const c = this.expr()
    while (this.comment(e)) { /* as above */ }
    if (this.is(';')) throw new Stop(this.t, 'The condition of a constraint is an expression: it does not end with ";"')
    this.need('}', 'after the condition')
    return c
  }
  requirementBody(e: El) {
    e.constraints = []
    this.bodyOf(e, () => {
      const at = this.t
      if (this.is('require') || this.is('assume')) {
        const kind = this.toks[this.p++].v as 'require' | 'assume'
        if (!this.take('constraint')) this.unsupported(`${kind} of something declared elsewhere`, at, `Write the condition here: ${kind} constraint { ... }`)
        const c = this.el('constraint', e, at)
        this.declaration(c, 'the constraint')
        if (c.types.length) this.unsupported('constraint with a type', at, `Write the condition here: ${kind} constraint { ... }`)
        const cond = this.condition(c)
        if (c.doc && !e.doc) e.doc = c.doc
        e.constraints!.push({ kind, e: cond, line: at.line, col: at.col })
        return
      }
      this.member(e)
    })
  }

  // ───────── expressions ─────────
  // lowest first: if, ??, implies, or |, xor, and &, == !=, < > <= >=, .., + -, * / %, ** ^, unary
  static LEVELS: string[][] = [['implies'], ['or', '|'], ['xor'], ['and', '&'], ['==', '!=', '===', '!=='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%'], ['**', '^']]

  expr(): Expr {
    const at = this.t
    if (this.take('if')) {
      const c = this.expr()
      this.need('?', 'after the condition')
      const a = this.expr()
      this.need('else', 'after the first value')
      return { k: 'if', c, a, b: this.expr(), line: at.line, col: at.col }
    }
    const e = this.binary(0)
    if (this.is('??')) this.unsupported('??')
    return e
  }
  binary(level: number): Expr {
    if (level === Parser.LEVELS.length) return this.unary()
    const ops = Parser.LEVELS[level]
    let l = this.binary(level + 1)
    for (;;) {
      const at = this.t
      if ((at.k !== 'op' && at.k !== 'id') || !ops.includes(at.v)) {
        if (this.is('..') || this.is('istype') || this.is('hastype') || this.is('as') || this.is('meta') || this.is('->') || this.is('.?') || this.is('#')) this.unsupported(`${at.v} in an expression`)
        return l
      }
      this.p++
      // powers group to the right, everything else to the left
      const r = ops[0] === '**' ? this.binary(level) : this.binary(level + 1)
      l = { k: 'bin', op: at.v, l, r, line: at.line, col: at.col }
    }
  }
  unary(): Expr {
    const at = this.t, loc = { line: at.line, col: at.col }
    if (this.is('-') || this.is('+') || this.is('not')) { this.p++; return { k: 'un', op: at.v as '-' | '+' | 'not', e: this.unary(), ...loc } }
    if (this.is('~') || this.is('all') || this.is('@') || this.is('@@')) this.unsupported(`${at.v} in an expression`)
    let e = this.primary()
    if (this.take('[')) { const unit = this.ref('the unit'); this.need(']', 'after the unit'); e = { k: 'unit', e, unit, ...loc } }
    return e
  }
  primary(): Expr {
    const at = this.t, loc = { line: at.line, col: at.col }
    if (at.k === 'num') { this.p++; return /^\d+$/.test(at.v) ? { k: 'int', v: +at.v, ...loc } : { k: 'real', v: +at.v, ...loc } }
    if (at.k === 'str') { this.p++; return { k: 'str', v: at.v, ...loc } }
    if (this.is('true') || this.is('false')) { this.p++; return { k: 'bool', v: at.v === 'true', ...loc } }
    if (this.take('(')) {
      const e = this.expr()
      if (this.is(',')) this.unsupported('list of values ( , )')
      this.need(')', 'after the expression')
      return e
    }
    if (this.is('new') || this.is('null')) this.unsupported(`${at.v} in an expression`)
    if (this.isName()) {
      const r = this.ref('a value')
      if (this.is('(')) this.unsupported(`calling ${r.path.join('::')}( )`, at, 'Write the calculation out')
      return { k: 'ref', path: r.path, ...loc }
    }
    if (at.k === 'id') throw new Stop(at, `Expected a value, found "${at.v}", which is a word of the language`)
    throw new Stop(at, `Expected a value, found ${this.show()}`)
  }
}

/** Read a model. Problems are added to the list; what could be read is returned all the same. */
export function parseSysml(src: string, problems: Problem[]): El { return new Parser(src, problems).model() }
