// Compiles parsed Structured Text into JavaScript closures and checks types on the way.
// One Compiler instance builds one Image: types, global variable lists, POUs and
// the storage they run on.

import type {
  Arg, Decl, Diagnostic, Expr, GlobalBlock, Init, InterfaceDecl, Loc, MethodDecl, PouDecl, PropertyDecl,
  Stmt, TypeDecl, TypeRef, VarDecl,
} from './ast'
import { parseFile } from './parser'
import { PRELUDE, PRELUDE_NAME, TCUNIT, TCUNIT_NAME } from './prelude'
import { addressOf, elementRef, stepPointer } from './bytes'
import { librariesFor } from './libs'
import { libraryHint } from './libs/catalogue'
import {
  ELEMENTARY, Ref, T, intRange, isIntLike, isNum, isRealLike, roundHalfAway, sameType, strType, typeName, wrapFor,
  wrap64s, wrap64u,
  type ArrayType, type Callable, type EnumType, type FbType, type Field, type Frame, type Getter, type IntType,
  type ItfInfo, type Obj, type PouInfo, type PropInfo, type RealType, type Setter, type StmtFn, type StringType,
  type StructType, type TimeType, type Type, type VarInfo,
  sizeOf, typeClass,
} from './types'
import { compileBuiltin, isBuiltin } from './builtins'

export class PlcFault extends Error {
  constructor(msg: string, public loc: Loc | null, public pou: string) { super(msg) }
}

export interface Runtime {
  /** Where execution is, for error reports. */
  at: Loc | null
  pou: string
  budget: number
  depth: number
  /** PLC clock in milliseconds, constant during one scan. */
  timeMs: number
  /** The wall clock at PLC time 0, in milliseconds since 1970 (UTC). */
  epochMs: number
  /** Local time minus UTC, in minutes. */
  tzMin: number
  log: (level: 'hint' | 'warn' | 'error', msg: string) => void
}

export interface Gvl {
  name: string; raw: string; file: number
  vars: VarInfo[]; byName: Map<string, VarInfo>
  store: Obj; qualifiedOnly: boolean; system: boolean
  /** The library project it comes from, lower case; '' for the project itself and for what is built in. */
  ns: string
}

/** Does FirstScan have its own version of (part of) this Beckhoff library? Then a reference to it needs no project. */
export function isBuiltInLibrary(name: string): boolean { const n = name.toLowerCase(); return LIBS.has(n) || n === 'tcunit' }

/** What Beckhoff's libraries call their own lists of variables and constants. */
const LIB_LISTS = new Set(['gvl', 'global_constants', 'global_variables', 'parameterlist', 'param', 'global_version', 'errors', 'handleconstants'])

export interface SourceFile {
  name: string; text: string
  /** Set for a file of a library project the project refers to: the library's namespace, such as TcoCore. */
  library?: string
}

/** An identifier in program code whose live value can be shown next to it in the editor. */
export interface InlineProbe { file: number; pos: number; end: number; t: Type; get: () => any }

export interface Val {
  r: 'val'
  t: Type
  get: Getter
  set?: Setter
  ref?: (fr: Frame) => Ref
  /** Compile-time constant value. */
  cv?: any
  /** Why this cannot be assigned to. */
  ro?: string
  /** The raw reference cell of a REFERENCE TO or VAR_IN_OUT variable. */
  slot?: { get: (fr: Frame) => Ref | null; set: (fr: Frame, r: Ref | null) => void }
  /** Value is guaranteed to lie in the range of t (a variable read, not an intermediate result). */
  exact?: boolean
  /** A function block instance or program that can be called. */
  callable?: boolean
  name?: string
}
export type Res =
  | Val
  | { r: 'type'; t: Type }
  | { r: 'gvl'; gvl: Gvl }
  | { r: 'func'; fn: Callable }
  | { r: 'builtin'; name: string }
  | { r: 'prog'; pou: PouInfo }
  | { r: 'method'; name: string; raw: string; sig: Callable | null; self: Getter; virt: boolean; fixed?: Callable }
  | { r: 'super'; pou: PouInfo }
  | { r: 'lib'; ns?: string; lib?: string }

export interface Ctx {
  /** The function block or program whose instance is fr.self. */
  pou: PouInfo | null
  /** The callable whose locals live in fr.loc. */
  call: Callable | null
  file: number
  /** Compiling a start value: no instance exists yet for inline probes. */
  noProbe?: boolean
  /** The structure whose instance is fr.self, while the start values of its members are worked out. */
  struct?: StructType
  /** Local CONSTANT declarations that may be used in array bounds of the same POU. */
  consts?: Map<string, VarDecl>
}

const EMPTY: Obj = Object.freeze({}) as Obj
const NOFRAME: Frame = { self: EMPTY, loc: EMPTY }
const LIBS = new Set(['ibaselibrary', 'tc2_standard', 'tc2_system', 'tc2_utilities', 'tc2_math', 'tc3_module', 'tc2_mc2', 'tc2_mc2_drive', 'tc2_ethercat', 'tc3_plctestframework', 'tc3_plcopen_opcua', 'sysfile', 'sysdir', 'systypes', 'cmperrors', 'twincat_systeminfovarlist', 'tc3_jsonxml', 'tc3_iotbase', 'tc2_tcpip', 'tc3_eventlogger', '__system', 'standard', 'tc2_string', 'tcunit'])
const MAX_DEPTH = 256
const NO_LOC: Loc = { file: -1, pos: 0, end: 0, line: 0, col: 0 }

const intTypeFor = (bits: number, signed: boolean, bitstr = false): IntType => {
  if (bitstr && !signed) return bits === 8 ? T.BYTE : bits === 16 ? T.WORD : bits === 32 ? T.DWORD : T.LWORD
  if (signed) return bits === 8 ? T.SINT : bits === 16 ? T.INT : bits === 32 ? T.DINT : T.LINT
  return bits === 8 ? T.USINT : bits === 16 ? T.UINT : bits === 32 ? T.UDINT : T.ULINT
}

/** How an integer expression of type t is evaluated: small types are computed in 32 bits, like a CPU register. */
const evalWrap = (t: IntType): ((v: number) => number) => {
  if (t.bits === 64) return t.signed ? wrap64s : wrap64u
  if (t.bits === 32 && !t.signed) return v => v >>> 0
  return v => v | 0
}

function editDistance(a: string, b: string): number {
  const m = a.length, n = b.length
  if (Math.abs(m - n) > 3) return 9
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[n]
}

/** The generic input types: which variables each of them takes. */
const ANY_KINDS: Record<string, { what: string; takes: (t: Type) => boolean }> = {
  any: { what: 'any variable', takes: () => true },
  any_int: { what: 'a whole number (SINT to ULINT)', takes: t => t.k === 'int' && !t.bitstr },
  any_real: { what: 'REAL or LREAL', takes: t => t.k === 'real' },
  any_num: { what: 'a number', takes: t => t.k === 'real' || (t.k === 'int' && !t.bitstr) },
  any_bit: { what: 'BYTE, WORD, DWORD or LWORD', takes: t => t.k === 'int' && t.bitstr },
  any_date: { what: 'a date or a time of day', takes: t => t.k === 'time' && t.name !== 'TIME' && t.name !== 'LTIME' },
  any_string: { what: 'STRING or WSTRING', takes: t => t.k === 'string' },
}

export class Compiler {
  diags: Diagnostic[] = []
  files: SourceFile[] = []
  types = new Map<string, Type>()
  typeDecls = new Map<string, { decl: TypeDecl; file: number }>()
  pous = new Map<string, PouInfo>()
  funcs = new Map<string, PouInfo>()
  itfs = new Map<string, ItfInfo>()
  gvls: Gvl[] = []
  gvlByName = new Map<string, Gvl>()
  enums: EnumType[] = []
  probes: InlineProbe[] = []
  statics: { store: Obj; vars: VarInfo[] }[] = []
  R: Runtime = { at: null, pou: '', budget: 0, depth: 0, timeMs: 0, epochMs: 0, tzMin: 0, log: () => {} }
  private defaults = new Map<Type, () => any>()
  private copiers = new Map<Type, (dst: any, src: any) => void>()
  private cloners = new Map<Type, (src: any) => any>()
  private building = new Set<Type>()
  /** Number of files that belong to the built-in library (they come first). */
  systemFiles = 0
  /** Names of the built-in library that the project has replaced with its own. */
  replaced: string[] = []

  // Library projects. What a library declares is kept under "library.name", so a library and the
  // project (or two libraries) may use the same name; key() finds the one a piece of code means.
  /** For every file: the library it belongs to (lower case), '' for the project and the built-in files. */
  private fileNs: string[] = []
  /** The libraries, in the order they are searched. */
  private nsOrder: string[] = []
  private nsRaw = new Map<string, string>()
  /** Every key a program, function block, function, type, interface or variable list is kept under. */
  private keys = new Set<string>()
  /** The names among them that the project itself declares. */
  private ownKeys = new Set<string>()
  /** The project's own library name: "MyLib.X" in its own code is X. */
  ownNs = ''
  /** The file every key was declared in. */
  private keyFile = new Map<string, number>()
  /** For every file: the files whose declarations its code uses. */
  private uses: Set<number>[] = []
  /**
   * Files of libraries that the project uses nothing of. Nothing of them is set up or run, as in
   * TwinCAT, where what nothing refers to is left out of the build unless it is marked 'linkalways'.
   */
  private dead = new Set<number>()
  /** Library files marked {attribute 'linkalways'}: they count as used. */
  private always = new Set<number>()
  /**
   * Problems in parts of a library that the project does not use. They do not stop the project:
   * TwinCAT does not build what nothing uses either.
   */
  unused: Diagnostic[] = []

  /** Is this file a part of a library that the project does not use and that could not be compiled? */
  isDead(file: number): boolean { return this.dead.has(file) }

  private use(from: number, to: number | undefined) {
    if (to === undefined || to === from || to < this.systemFiles) return
    (this.uses[from] ??= new Set()).add(to)
  }

  /** The library a file belongs to, as it is written; '' for the project's own files. */
  libraryOf(file: number): string { return this.nsRaw.get(this.fileNs[file] ?? '') ?? '' }

  /**
   * The key of what `name` means in `file`. Its own library comes first, then the project,
   * then the other libraries, then what is built in. `ns` is the library written before the name.
   */
  private key(name: string, file: number, ns?: string): string {
    if (!this.nsOrder.length) return name
    const k = this.findKey(name, file, ns)
    this.use(file, this.keyFile.get(k))
    return k
  }
  private findKey(name: string, file: number, ns?: string): string {
    if (ns !== undefined && this.nsRaw.has(ns)) return ns + '.' + name
    const own = this.fileNs[file]
    if (own && this.keys.has(own + '.' + name)) return own + '.' + name
    if (this.ownKeys.has(name)) return name
    for (const n of this.nsOrder) if (n !== own && this.keys.has(n + '.' + name)) return n + '.' + name
    return name
  }

  /** Once everything is compiled: set aside the problems in parts of libraries that the project does not use. */
  private settleLibraries() {
    if (!this.nsOrder.length) return
    const reached = new Set<number>()
    const todo: number[] = []
    for (let f = this.systemFiles; f < this.files.length; f++) if (!this.fileNs[f] || this.always.has(f)) { reached.add(f); todo.push(f) }
    while (todo.length) for (const t of this.uses[todo.pop()!] ?? []) if (!reached.has(t)) { reached.add(t); todo.push(t) }
    for (let f = this.systemFiles; f < this.files.length; f++) if (!reached.has(f)) this.dead.add(f)
    const kept: Diagnostic[] = []
    for (const d of this.diags) (this.dead.has(d.file) ? this.unused : kept).push(d)
    this.diags = kept
  }
  /** Where a declaration is kept: under its plain name, or under "library.name". */
  private keyFor(name: string, file: number): string { const ns = this.fileNs[file]; return ns ? ns + '.' + name : name }
  private declare(name: string, file: number): string {
    const ns = this.fileNs[file]
    const key = this.keyFor(name, file)
    this.keys.add(key)
    if (!this.keyFile.has(key)) this.keyFile.set(key, file)
    if (!ns && file >= this.systemFiles) this.ownKeys.add(key)
    return key
  }
  /** How near a declaration is to the code in `file`: 0 its own library (or project), 1 the project, 2 another library, 3 built in. */
  private rank(declFile: number, file: number): number {
    if (declFile < this.systemFiles) return 3
    const ns = this.fileNs[declFile], own = this.fileNs[file]
    return ns === own ? 0 : ns ? 2 : 1
  }

  // ───────── diagnostics ─────────
  err(loc: Loc, msg: string) { this.diag('error', loc, msg) }
  warn(loc: Loc, msg: string) { this.diag('warning', loc, msg) }
  private diag(severity: 'error' | 'warning', loc: Loc, msg: string) {
    if (this.diags.some(d => d.file === loc.file && d.pos === loc.pos && d.msg === msg)) return
    this.diags.push({ severity, msg, file: loc.file, pos: loc.pos, end: Math.max(loc.end, loc.pos + 1), line: loc.line, col: loc.col })
  }
  fault(msg: string): never { throw new PlcFault(msg, this.R.at, this.R.pou) }

  // ───────── entry point ─────────
  compile(files: SourceFile[]) {
    const system: SourceFile[] = [{ name: PRELUDE_NAME, text: PRELUDE }]
    // the TcUnit stand-in is only needed by projects that contain test suites
    // (and not by one that brings the TcUnit library itself along as a library project)
    if (files.some(f => /\bfb_testsuite\b/i.test(f.text)) && !files.some(f => f.library?.toLowerCase() === 'tcunit')) system.push({ name: TCUNIT_NAME, text: TCUNIT })
    // and the other libraries by the projects that mention one of their names
    for (const lib of librariesFor(files)) system.push({ name: lib.file, text: lib.text })
    this.files = [...system, ...files]
    this.systemFiles = system.length
    this.fileNs = this.files.map(f => (f.library ?? '').toLowerCase())
    for (const f of this.files) {
      if (!f.library || this.nsRaw.has(f.library.toLowerCase())) continue
      this.nsRaw.set(f.library.toLowerCase(), f.library)
      this.nsOrder.push(f.library.toLowerCase())
    }
    const parsed: { decls: Decl[]; file: number }[] = []
    this.files.forEach((f, i) => {
      const base = f.name.replace(/\.[^.]*$/, '')
      const r = parseFile(f.text, i, /^[A-Za-z_]\w*$/.test(base) ? base : 'MAIN')
      this.diags.push(...r.diags)
      parsed.push({ decls: r.decls, file: i })
    })

    // 1. register every name
    for (const { decls, file } of parsed) {
      const fileBase = this.files[file].name.replace(/\.[^.]*$/, '')
      for (const d of decls) {
        if (this.fileNs[file] && d.attrs.some(a => /linkalways/i.test(a))) this.always.add(file)
        if (d.k === 'pou') this.registerPou(d, file)
        else if (d.k === 'type') this.registerType(d, file)
        else if (d.k === 'interface') this.registerItf(d, file)
        else this.registerGvl(d, file, fileBase)
      }
    }
    // 2. resolve types, variables and signatures
    for (const key of [...this.typeDecls.keys()]) this.finishType(key)
    for (const itf of this.itfs.values()) this.finishItf(itf)
    for (const pou of [...this.pous.values(), ...this.funcs.values()]) this.finishPou(pou)
    for (const g of this.gvls) for (const v of g.vars) this.finishGlobalVar(g, v)
    // 3. start values, then code
    for (const g of this.gvls) {
      const ctx: Ctx = { pou: null, call: null, file: g.file, noProbe: true }
      for (const v of g.vars) v.init = this.varInit(v, ctx)
    }
    for (const pou of [...this.pous.values(), ...this.funcs.values()]) this.compilePou(pou)
    this.checkInterfaces()
    this.settleLibraries()
  }

  get ok() { return !this.diags.some(d => d.severity === 'error') }

  // ───────── registration ─────────
  private taken(name: string, raw: string, loc: Loc): boolean {
    // a project may use a name the built-in library also uses: the project wins
    if (loc.file >= this.systemFiles) {
      const sys = this.pous.get(name) ?? this.funcs.get(name)
      if (sys?.system) { this.pous.delete(name); this.funcs.delete(name); this.types.delete(name); this.replaced.push(raw); return false }
      const td = this.typeDecls.get(name)
      if (td && td.file < this.systemFiles) {
        const t = this.types.get(name)
        if (t?.k === 'enum') this.enums = this.enums.filter(e => e !== t)
        this.typeDecls.delete(name); this.types.delete(name)
        this.replaced.push(raw)
        return false
      }
    }
    const what = this.pous.has(name) ? 'a function block or program' : this.funcs.has(name) ? 'a function'
      : this.typeDecls.has(name) ? 'a type' : this.itfs.has(name) ? 'an interface' : ELEMENTARY[name] ? 'a built-in type' : ''
    if (what) { this.err(loc, `"${raw}" is already used as the name of ${what}. Pick another name`); return true }
    return false
  }

  private registerPou(d: PouDecl, file: number) {
    const key = this.keyFor(d.name, file)
    if (this.taken(key, d.raw, { ...d.loc, file })) return
    this.declare(d.name, file)
    const pou: PouInfo = {
      kind: d.kind, name: key, raw: d.raw, decl: d, file, itfs: [], vars: [], allVars: [], byName: new Map(),
      inputs: [], outputs: [], inouts: [], temps: [], methods: new Map(), props: new Map(), ownMethods: [], ownProps: [],
      body: null, type: null as any, inst: null, abstract: d.abstract, state: 0, system: file < this.systemFiles,
    }
    pou.type = { k: 'fb', name: key, raw: d.raw, pou }
    if (d.kind === 'function') this.funcs.set(key, pou)
    else {
      this.pous.set(key, pou)
      if (d.kind === 'fb') this.types.set(key, pou.type)
    }
  }

  private registerType(d: TypeDecl, file: number) {
    const key = this.keyFor(d.name, file)
    if (this.taken(key, d.raw, { ...d.loc, file })) return
    this.declare(d.name, file)
    this.typeDecls.set(key, { decl: d, file })
    if (d.def.k === 'struct') {
      const packed = d.attrs.map(a => /'pack_mode'\s*:=\s*'(\d+)'/i.exec(a)).find(Boolean)
      // pack_mode 0 and 1 both mean: no gaps
      const pack = packed ? ([2, 4, 8].includes(+packed[1]) ? +packed[1] : 1) : undefined
      this.types.set(key, { k: 'struct', name: key, raw: d.raw, fields: [], byName: new Map(), union: d.def.union, decl: d, file, done: false, pack })
    } else if (d.def.k === 'enum') {
      const e: EnumType = {
        k: 'enum', name: key, raw: d.raw, base: T.INT, members: new Map(), byValue: new Map(), def: 0,
        qualifiedOnly: d.attrs.some(a => /qualified_only/i.test(a)), strict: d.attrs.some(a => /'strict'/i.test(a)), done: false, decl: d, file,
      }
      this.types.set(key, e)
      this.enums.push(e)
    }
  }

  private registerItf(d: InterfaceDecl, file: number) {
    const key = this.keyFor(d.name, file)
    if (this.taken(key, d.raw, { ...d.loc, file })) return
    this.declare(d.name, file)
    const info: ItfInfo = { name: key, raw: d.raw, decl: d, file, bases: [], methods: new Map(), props: new Map(), type: null as any, state: 0 }
    info.type = { k: 'itf', name: key, raw: d.raw, info }
    this.itfs.set(key, info)
    this.types.set(key, info.type)
  }

  private registerGvl(d: GlobalBlock, file: number, fileBase: string) {
    const key = this.declare(fileBase.toLowerCase(), file)
    let g = this.gvlByName.get(key)
    if (!g) {
      g = { name: key, raw: fileBase, file, vars: [], byName: new Map(), store: {}, qualifiedOnly: false, system: file < this.systemFiles, ns: this.fileNs[file] }
      this.gvls.push(g)
      this.gvlByName.set(key, g)
    }
    if (d.attrs.some(a => /qualified_only/i.test(a))) g.qualifiedOnly = true
    for (const vd of d.vars) {
      const loc = { ...vd.loc, file }
      if (g.byName.has(vd.name)) { this.err(loc, `"${vd.raw}" is declared twice in ${g.raw}`); continue }
      const v: VarInfo = {
        name: vd.name, raw: vd.raw, type: T.ERROR, section: 'var_global', decl: vd, constant: vd.constant,
        byRef: false, key: vd.name, file, hidden: vd.attrs.some(a => /'hide'/i.test(a)),
      }
      g.vars.push(v)
      g.byName.set(v.name, v)
    }
  }

  // ───────── types ─────────
  resolveType(ref: TypeRef, file: number, consts?: Map<string, VarDecl>): Type {
    const loc = { ...ref.loc, file }
    switch (ref.k) {
      case 'name': {
        if (ref.name === 'string' || ref.name === 'wstring') {
          if (!ref.strLen) return ref.name === 'string' ? T.STRING : T.WSTRING
          const n = this.constInt(ref.strLen, file, 'A string length', undefined, consts)
          if (n === null) return T.STRING
          if (n < 0 || n > 100000) { this.err(loc, `A string length must be between 0 and 100000, not ${n}`); return T.STRING }
          return strType(n, ref.name === 'wstring')
        }
        const el = ELEMENTARY[ref.name]
        if (el) return el
        return this.namedType(this.key(ref.name, file, ref.ns), ref.raw, loc)
      }
      case 'array': {
        const elem = this.resolveType(ref.elem, file, consts)
        if (ref.open) return elem.k === 'error' ? T.ERROR : { k: 'array', dims: Array.from({ length: ref.open }, () => ({ lo: 0, hi: -1 })), elem, size: 0, open: true }
        const dims: { lo: number; hi: number }[] = []
        let size = 1
        for (const d of ref.dims) {
          const lo = this.constInt(d.lo, file, 'An array bound', undefined, consts)
          const hi = this.constInt(d.hi, file, 'An array bound', undefined, consts)
          if (lo === null || hi === null) return T.ERROR
          if (hi < lo) { this.err(loc, `The upper bound ${hi} is below the lower bound ${lo}`); return T.ERROR }
          dims.push({ lo, hi })
          size *= hi - lo + 1
        }
        if (size > 2_000_000) { this.err(loc, `This array has ${size} elements. FirstScan stops at 2 million`); return T.ERROR }
        if (elem.k === 'error') return T.ERROR
        return { k: 'array', dims, elem, size }
      }
      case 'pointer': return { k: 'pointer', to: this.resolveType(ref.to, file, consts) }
      case 'reference': return { k: 'ref', to: this.resolveType(ref.to, file, consts) }
      case 'enum': {
        const e: EnumType = { k: 'enum', name: '', raw: '(enum)', base: T.INT, members: new Map(), byValue: new Map(), def: 0, qualifiedOnly: false, strict: false, done: true, file }
        this.fillEnum(e, ref.members, ref.base, undefined, file)
        this.enums.push(e)
        return e
      }
    }
  }

  private namedType(name: string, raw: string, loc: Loc): Type {
    const t = this.types.get(name)
    if (t) {
      if (t.k === 'struct' || t.k === 'enum') this.finishType(name)
      return t
    }
    if (this.typeDecls.has(name)) return this.finishType(name)
    if (this.pous.has(name)) { this.err(loc, `"${raw}" is a PROGRAM. A program cannot be used as a type; only function blocks can`); return T.ERROR }
    if (this.funcs.has(name)) { this.err(loc, `"${raw}" is a FUNCTION, not a type`); return T.ERROR }
    const all = [...Object.keys(ELEMENTARY), ...this.types.keys(), ...this.typeDecls.keys()]
    const near = all.map(n => [n, editDistance(n, name)] as const).filter(x => x[1] <= 2).sort((a, b) => a[1] - b[1])[0]
    const hint = near ? ` Did you mean ${this.rawTypeName(near[0])}?` : ''
    this.err(loc, `Unknown type "${raw}".${libraryHint(name) || hint}`)
    return T.ERROR
  }
  private rawTypeName(name: string): string {
    const t = this.types.get(name)
    if (t && 'raw' in t) return (t as any).raw
    return this.typeDecls.get(name)?.decl.raw ?? name.toUpperCase()
  }

  private finishing = new Set<string>()
  private finishType(name: string): Type {
    const td = this.typeDecls.get(name)!
    const d = td.decl
    const loc = { ...d.loc, file: td.file }
    const existing = this.types.get(name)
    if (d.def.k === 'alias') {
      if (existing) return existing
      if (this.finishing.has(name)) { this.err(loc, `The type ${d.raw} refers to itself`); return T.ERROR }
      this.finishing.add(name)
      const t = this.resolveType(d.def.type, td.file)
      this.finishing.delete(name)
      this.types.set(name, t)
      return t
    }
    if (d.def.k === 'enum') {
      const e = existing as EnumType
      if (e.done) return e
      e.done = true
      this.fillEnum(e, d.def.members, d.def.base, d.def.def, td.file)
      return e
    }
    const s = existing as StructType
    if (s.done) return s
    s.done = true
    if (d.def.extends) {
      const baseName = this.key(d.def.extends.name, td.file, d.def.extends.ns)
      const base = this.typeDecls.has(baseName) ? this.finishType(baseName) : this.types.get(baseName)
      if (base && base.k === 'struct') {
        if (base === s) this.err(loc, `${d.raw} cannot extend itself`)
        else { s.base = base; for (const f of base.fields) { s.fields.push(f); s.byName.set(f.name, f) } }
      } else this.err({ ...d.def.extends.loc, file: td.file }, `${d.raw} can only extend another STRUCT`)
    }
    for (const fd of d.def.fields) {
      const floc = { ...fd.loc, file: td.file }
      if (s.byName.has(fd.name)) { this.err(floc, `"${fd.raw}" is declared twice in ${d.raw}`); continue }
      const f: Field = { name: fd.name, raw: fd.raw, type: this.resolveType(fd.type, td.file), decl: fd, owner: s }
      s.fields.push(f)
      s.byName.set(f.name, f)
    }
    if (s.union) this.warn(loc, `${d.raw} is a UNION. FirstScan keeps its members separate: writing one member does not change the others`)
    return s
  }

  private fillEnum(e: EnumType, members: { name: string; raw: string; value?: Expr; loc: Loc; comment?: string }[], baseRef: TypeRef | undefined, def: Expr | undefined, file: number) {
    if (baseRef) {
      const b = this.resolveType(baseRef, file)
      if (b.k === 'int') e.base = b
      else this.err({ ...baseRef.loc, file }, 'The base type of an enum must be a whole-number type such as INT or UDINT')
    }
    let next = 0
    for (const m of members) {
      const loc = { ...m.loc, file }
      if (m.value) { const v = this.constInt(m.value, file, 'An enum value', e); if (v !== null) next = v }
      if (e.members.has(m.name)) { this.err(loc, `"${m.raw}" appears twice in this enum`); continue }
      e.members.set(m.name, { raw: m.raw, value: next, comment: m.comment })
      if (!e.byValue.has(next)) e.byValue.set(next, m.name)
      next++
    }
    const first = e.members.values().next().value
    e.def = first ? first.value : 0
    if (def) {
      const v = this.constInt(def, file, 'The default enum value', e)
      if (v !== null) e.def = v
    }
  }

  /** Evaluate an expression that must be known at compile time and be a whole number. */
  constInt(e: Expr, file: number, what: string, inEnum?: EnumType, consts?: Map<string, VarDecl>): number | null {
    // inside an enum, earlier members may be used unqualified
    if (inEnum && e.k === 'name') { const m = inEnum.members.get(e.name); if (m) return m.value }
    const v = this.expr(e, { pou: null, call: null, file, noProbe: true, consts })
    if (v.t.k === 'error') return null
    if (v.cv === undefined || typeof v.cv !== 'number' || !isIntLike(v.t)) {
      this.err({ ...e.loc, file }, `${what} must be a constant whole number. Use a number or a VAR_GLOBAL CONSTANT`)
      return null
    }
    return v.cv
  }

  // ───────── interfaces ─────────
  private finishItf(itf: ItfInfo) {
    if (itf.state) return
    itf.state = 1
    for (const b of itf.decl.extends) {
      const base = this.itfs.get(this.key(b.name, itf.file, b.ns))
      if (!base) { const home = libraryHint(b.name); this.err({ ...b.loc, file: itf.file }, `Unknown interface "${b.name}"${home && '.' + home}`); continue }
      this.finishItf(base)
      itf.bases.push(base)
      for (const [k, m] of base.methods) itf.methods.set(k, m)
      for (const [k, p] of base.props) itf.props.set(k, p)
    }
    for (const m of itf.decl.methods) {
      itf.methods.set(m.name, { name: m.name, raw: m.raw, decl: m, callable: this.makeCallable(m.name, m.raw, 'method', null, m.vars, m.returnType, itf.file, m.loc, 'public', true) })
    }
    for (const p of itf.decl.properties) itf.props.set(p.name, { name: p.name, raw: p.raw, decl: p, type: this.resolveType(p.type, itf.file) })
    itf.state = 2
  }

  private itfExtends(a: ItfInfo, b: ItfInfo): boolean {
    return a === b || a.bases.some(x => this.itfExtends(x, b))
  }
  implementsItf(pou: PouInfo, itf: ItfInfo): boolean {
    for (let p: PouInfo | undefined = pou; p; p = p.base) if (p.itfs.some(i => this.itfExtends(i, itf))) return true
    return false
  }
  isDerived(pou: PouInfo, base: PouInfo): boolean {
    for (let p: PouInfo | undefined = pou; p; p = p.base) if (p === base) return true
    return false
  }

  private checkInterfaces() {
    for (const pou of this.pous.values()) {
      if (pou.abstract) continue
      for (const m of pou.methods.values()) {
        if (m.abstract && m.owner !== pou) this.err({ ...pou.decl.loc, file: pou.file }, `${pou.raw} extends ${m.owner!.raw} but has no code for its ABSTRACT method ${m.raw}. Add METHOD ${m.raw} to ${pou.raw}`)
        else if (m.abstract) this.err(m.loc, `${m.raw} is ABSTRACT, so ${pou.raw} must be declared FUNCTION_BLOCK ABSTRACT ${pou.raw}`)
      }
      for (const itf of pou.itfs) {
        for (const m of itf.methods.values()) {
          if (!pou.methods.has(m.name)) this.err({ ...pou.decl.loc, file: pou.file }, `${pou.raw} implements ${itf.raw} but has no method ${m.raw}`)
        }
        for (const p of itf.props.values()) {
          if (!pou.props.has(p.name)) this.err({ ...pou.decl.loc, file: pou.file }, `${pou.raw} implements ${itf.raw} but has no property ${p.raw}`)
        }
      }
    }
  }

  // ───────── POU set-up ─────────
  private makeVar(vd: VarDecl, file: number, key = vd.name, consts?: Map<string, VarDecl>): VarInfo {
    let type = this.resolveType(vd.type, file, consts)
    let byRef = vd.section === 'var_in_out'
    if (type.k === 'ref') { type = type.to; byRef = true }
    if (type.k === 'array' && type.open && vd.section !== 'var_in_out') {
      this.err({ ...vd.loc, file }, `${vd.raw} is an ARRAY[*], which has no size of its own. Only a VAR_IN_OUT can be one: the array that is handed in decides the size`)
      type = T.ERROR
    }
    return {
      name: vd.name, raw: vd.raw, type, section: vd.section, decl: vd, constant: vd.constant, byRef, key, file,
      hidden: vd.attrs.some(a => /'hide'/i.test(a)),
    }
  }

  private makeCallable(name: string, raw: string, kind: Callable['kind'], owner: PouInfo | null, vds: VarDecl[], ret: TypeRef | undefined, file: number, loc: Loc, access: string, abstract: boolean): Callable {
    const c: Callable = {
      name, raw, kind, owner, vars: [], byName: new Map(), inputs: [], outputs: [], inouts: [], temps: [],
      retType: ret ? this.resolveType(ret, file) : T.VOID, retKey: name, body: null, access, abstract, loc: { ...loc, file }, file,
    }
    if (c.retType.k === 'ref') { c.retType = c.retType.to; c.retByRef = true }
    const consts = this.localConsts(vds, owner?.decl.vars)
    for (const vd of vds) {
      const vloc = { ...vd.loc, file }
      if (c.byName.has(vd.name)) { this.err(vloc, `"${vd.raw}" is declared twice`); continue }
      if (vd.at) this.err(vloc, `"${vd.raw}": an AT address only works in a PROGRAM or a global variable list`)
      if (vd.section === 'var_stat') {
        const v = this.makeVar(vd, file, vd.name, consts)
        if (!c.statics) { c.statics = {}; this.statics.push({ store: c.statics, vars: [] }) }
        this.statics.find(s => s.store === c.statics)!.vars.push(v)
        c.vars.push(v); c.byName.set(v.name, v)
        continue
      }
      if (vd.section === 'var_inst' && owner) {
        const v = this.makeVar(vd, file, `${name}.${vd.name}`, consts)
        v.hidden = false
        owner.vars.push(v)
        c.vars.push(v); c.byName.set(v.name, v)
        continue
      }
      const v = this.makeVar(vd, file, vd.name, consts)
      c.vars.push(v); c.byName.set(v.name, v)
      c.temps.push(v)
      if (vd.section === 'var_input') c.inputs.push(v)
      else if (vd.section === 'var_output') c.outputs.push(v)
      else if (vd.section === 'var_in_out') c.inouts.push(v)
    }
    return c
  }

  /** CONSTANT declarations with a plain value: usable in array bounds of the same POU. */
  private localConsts(vds: VarDecl[], outer?: VarDecl[]): Map<string, VarDecl> | undefined {
    let m: Map<string, VarDecl> | undefined
    for (const list of [outer, vds]) {
      if (!list) continue
      for (const vd of list) if (vd.constant && vd.init?.k === 'expr') (m ??= new Map()).set(vd.name, vd)
    }
    return m
  }

  private finishPou(pou: PouInfo) {
    if (pou.state === 2) return
    const d = pou.decl
    const loc = { ...d.loc, file: pou.file }
    if (pou.state === 1) { this.err(loc, `${pou.raw} extends itself through its base function blocks`); return }
    pou.state = 1

    if (pou.kind === 'function') {
      pou.fn = this.makeCallable(d.name, d.raw, 'function', null, d.vars, d.returnType, pou.file, d.loc, 'public', false)
      pou.state = 2
      return
    }
    if (d.extends) {
      const base = this.pous.get(this.key(d.extends.name, pou.file, d.extends.ns))
      const eloc = { ...d.extends.loc, file: pou.file }
      if (!base || base.kind !== 'fb') { const home = libraryHint(d.extends.name); this.err(eloc, `Unknown function block "${d.extends.name}" after EXTENDS${home && '.' + home}`) }
      else if (pou.kind !== 'fb') this.err(eloc, 'Only a FUNCTION_BLOCK can extend another one')
      else {
        this.finishPou(base)
        if (base.state === 2) {
          pou.base = base
          for (const v of base.allVars) { pou.allVars.push(v); pou.byName.set(v.name, v) }
          for (const [k, m] of base.methods) pou.methods.set(k, m)
          for (const [k, p] of base.props) pou.props.set(k, p)
        }
      }
    }
    for (const i of d.implements) {
      const itf = this.itfs.get(this.key(i.name, pou.file, i.ns))
      if (!itf) { const home = libraryHint(i.name); this.err({ ...i.loc, file: pou.file }, `Unknown interface "${i.name}" after IMPLEMENTS${home && '.' + home}`) }
      else pou.itfs.push(itf)
    }
    const body = this.makeCallable(d.name, d.raw, 'body', pou, [], undefined, pou.file, d.loc, 'public', false)
    pou.bodyCallable = body
    const pouConsts = this.localConsts(d.vars)
    for (const vd of d.vars) {
      const vloc = { ...vd.loc, file: pou.file }
      if (pou.byName.has(vd.name) || body.byName.has(vd.name)) {
        this.err(vloc, pou.base?.byName.has(vd.name) ? `"${vd.raw}" already exists in the base function block ${pou.base.raw}` : `"${vd.raw}" is declared twice in ${pou.raw}`)
        continue
      }
      if (vd.at && pou.kind === 'fb') this.warn(vloc, `"${vd.raw}": FirstScan only links AT addresses in programs and global variable lists to a machine`)
      const v = this.makeVar(vd, pou.file, vd.name, pouConsts)
      if (vd.section === 'var_temp') { body.vars.push(v); body.byName.set(v.name, v); body.temps.push(v); continue }
      pou.vars.push(v)
      pou.byName.set(v.name, v)
    }
    // methods and properties
    for (const m of d.methods) {
      if (m.kind === 'action' && pou.byName.has(m.name)) { this.err({ ...m.loc, file: pou.file }, `"${m.raw}" is both a variable and an action in ${pou.raw}`); continue }
      const c = this.makeCallable(m.name, m.raw, m.kind, pou, m.vars, m.returnType, pou.file, m.loc, m.access, m.abstract)
      if (pou.ownMethods.some(x => x.name === c.name)) { this.err(c.loc, `${pou.raw} has two methods called ${m.raw}`); continue }
      pou.ownMethods.push(c)
      pou.methods.set(c.name, c)
    }
    for (const p of d.properties) {
      const type0 = this.resolveType(p.type, pou.file)
      const type = type0.k === 'ref' ? type0.to : type0
      const info: PropInfo = { name: p.name, raw: p.raw, type, owner: pou, decl: p, access: p.access, byRef: type0.k === 'ref' }
      const inherited = pou.props.get(p.name)
      for (const acc of ['get', 'set'] as const) {
        const part = p[acc]
        if (!part) { if (inherited?.[acc]) info[acc] = inherited[acc]; continue }
        const c = this.makeCallable(p.name, p.raw, acc, pou, part.vars, undefined, pou.file, p.loc, p.access, false)
        c.retType = type
        // a reference property: in GET the name is bound with REF=, in SET it is the reference that was handed in
        if (info.byRef) c.retByRef = true
        info[acc] = c
      }
      pou.ownProps.push(info)
      pou.props.set(info.name, info)
    }
    // VAR_INST variables were appended to pou.vars by makeCallable
    for (const v of pou.vars) {
      if (!pou.allVars.includes(v)) pou.allVars.push(v)
      if (!pou.byName.has(v.name) && v.key === v.name) pou.byName.set(v.name, v)
    }
    for (const v of pou.allVars) {
      if (v.section === 'var_input') pou.inputs.push(v)
      else if (v.section === 'var_output') pou.outputs.push(v)
      else if (v.section === 'var_in_out') pou.inouts.push(v)
    }
    pou.fbInit = pou.methods.get('fb_init')
    pou.state = 2
  }

  private finishGlobalVar(_g: Gvl, v: VarInfo) {
    let type = this.resolveType(v.decl.type, v.file)
    if (type.k === 'ref') { type = type.to; v.byRef = true }
    v.type = type
  }

  /** The value of a CONSTANT, worked out on first use. */
  private constValue(v: VarInfo, ctx: Ctx): any {
    if (v.cvState === 2) return v.cv
    if (v.cvState === 1) { this.err({ ...v.decl.loc, file: v.file }, `The constant ${v.raw} depends on itself`); return undefined }
    v.cvState = 1
    if (v.decl.init?.k === 'expr' && !v.byRef) {
      if (v.type.k === 'error' && v.section === 'var_global') this.finishGlobalVar(null as any, v)
      const val = this.expr(v.decl.init.e, { pou: null, call: null, file: v.file, noProbe: true })
      if (val.cv !== undefined && (v.type.k === 'int' || v.type.k === 'real' || v.type.k === 'bool' || v.type.k === 'time' || v.type.k === 'string' || v.type.k === 'enum')) {
        const g = this.coerce(val, v.type, { ...v.decl.loc, file: v.file }, true)
        v.cv = g(NOFRAME)
      }
    }
    void ctx
    v.cvState = 2
    return v.cv
  }

  // ───────── default and start values ─────────
  defaultOf(t: Type): () => any {
    let f = this.defaults.get(t)
    if (f) return f
    f = this.makeDefault(t)
    this.defaults.set(t, f)
    return f
  }

  private makeDefault(t: Type): () => any {
    switch (t.k) {
      case 'bool': return () => false
      case 'int': case 'real': case 'time': return () => 0
      case 'string': return () => ''
      case 'enum': return () => t.def
      case 'array': {
        const el = this.defaultOf(t.elem)
        const n = t.size
        const prim = t.elem.k === 'bool' || t.elem.k === 'int' || t.elem.k === 'real' || t.elem.k === 'time' || t.elem.k === 'string' || t.elem.k === 'enum'
        if (prim) { const d = el(); return () => new Array(n).fill(d) }
        return () => { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = el(); return a }
      }
      case 'struct': {
        const self = this
        let inits: ((fr: Frame) => any)[] | null = null
        return () => {
          if (!inits) {
            if (self.building.has(t)) { self.err({ ...t.decl.loc, file: t.file }, `${t.raw} contains itself. Use POINTER TO ${t.raw} or REFERENCE TO ${t.raw} for the inner member`); return { $t: t } }
            self.building.add(t)
            // a member's start value may name the members before it and the structure itself (THIS^):
            // fbPart : FB_Part(THIS^);
            inits = t.fields.map(f => {
              const owner = f.owner ?? t
              const ctx: Ctx = { pou: null, call: null, file: owner.file, noProbe: true, struct: owner }
              const byRef = f.type.k === 'ref'
              const v: VarInfo = { name: f.name, raw: f.raw, type: f.type.k === 'ref' ? f.type.to : f.type, section: 'var', decl: f.decl, constant: false, byRef, key: f.name, file: owner.file, hidden: false }
              return self.varInit(v, ctx)
            })
            self.building.delete(t)
          }
          const o: Obj = { $t: t }
          const fr: Frame = { self: o, loc: EMPTY }
          for (let i = 0; i < t.fields.length; i++) o[t.fields[i].name] = inits[i](fr)
          return o
        }
      }
      case 'fb': return () => this.newInstance(t.pou, true)
      default: return () => null
    }
  }

  private depthGuard = 0
  /** Create a function block or program instance with all its variables at their start values. */
  newInstance(pou: PouInfo, runInit: boolean): Obj {
    if (++this.depthGuard > 64) {
      this.depthGuard = 0
      this.err({ ...pou.decl.loc, file: pou.file }, `${pou.raw} contains an instance of itself, which would need endless memory. Use POINTER TO or an interface instead`)
      throw new PlcFault(`${pou.raw} contains itself`, null, pou.raw)
    }
    const o: Obj = { $t: pou }
    const fr: Frame = { self: o, loc: EMPTY }
    // a program is there while its own variables are set up: a block inside it may ask it for something (MAIN.Context)
    if (pou.kind === 'program') {
      pou.inst = o
      // and its plain variables have a value from the start, for whoever reads one before its turn
      for (const v of pou.allVars) if (!v.byRef && !this.isAggregate(v.type)) o[v.key] = this.defaultOf(v.type)()
    }
    for (const v of pou.allVars) o[v.key] = v.init ? v.init(fr) : this.defaultOf(v.type)()
    this.depthGuard--
    if (runInit && pou.fbInit) this.runFbInit(pou, o, null, NOFRAME)
    return o
  }

  /** A program's variables. They are set up when the PLC starts, or sooner when a start value elsewhere reads one of them. */
  programInstance(pou: PouInfo): Obj { return pou.inst ?? this.newInstance(pou, true) }

  private runFbInit(pou: PouInfo, o: Obj, bind: ((fr: Frame, loc: Obj) => void) | null, fr: Frame) {
    const m = pou.fbInit!
    const loc: Obj = { binitretains: true, bincopycode: false }
    if (bind) bind(fr, loc)
    // a block that extends another: the FB_init of the base runs first, with the same values in the same places
    const chain = this.initChain(pou)
    for (const base of chain) {
      if (base === m) break
      const l: Obj = {}
      base.inputs.forEach((p, i) => { const mine = m.inputs[i]; if (mine && mine.key in loc) l[p.key] = loc[mine.key] })
      this.invoke(base, o, l)
    }
    this.invoke(m, o, loc)
  }
  private initChains = new Map<PouInfo, Callable[]>()
  /** Every FB_init from the first base function block that has one down to this block's own. */
  private initChain(pou: PouInfo): Callable[] {
    let c = this.initChains.get(pou)
    if (!c) {
      c = []
      for (let p: PouInfo | undefined = pou, n = 0; p && n < 64; p = p.base, n++) { const own = p.ownMethods.find(x => x.name === 'fb_init'); if (own) c.unshift(own) }
      this.initChains.set(pou, c)
    }
    return c
  }

  /** Builds the function that produces a variable's start value. */
  varInit(v: VarInfo, ctx: Ctx): (fr: Frame) => any {
    const d = v.decl
    const loc = { ...d.loc, file: v.file }
    if (v.byRef) {
      if (d.init && d.refInit && d.init.k === 'expr') {
        const target = this.expr(d.init.e, ctx)
        if (!target.ref) { this.err(loc, `${v.raw} can only refer to a variable`); return () => null }
        const r = target.ref
        return fr => { try { return r(fr) } catch { return null } }
      }
      if (d.init && v.section !== 'var_in_out') this.err(loc, `A REFERENCE is bound with REF=, not :=. Write ${v.raw} : REFERENCE TO … REF= someVariable;`)
      return () => null
    }
    if (v.type.k === 'fb') {
      const pou = v.type.pou
      if (pou.abstract) this.err(loc, `${pou.raw} is ABSTRACT, so no instance of it can be declared. Declare one of the function blocks that extend it`)
      if (d.ctorArgs || d.init) {
        const bind = d.ctorArgs ? this.bindInitArgs(pou, d.ctorArgs, ctx, loc) : null
        const setFields = d.init ? this.initOf(d.init, v.type, ctx, true) : null
        return fr => {
          const o = this.newInstance(pou, false)
          if (setFields) setFields(fr, o)
          if (pou.fbInit) this.runFbInit(pou, o, bind, fr)
          return o
        }
      }
      if (pou.fbInit && pou.fbInit.inputs.length > 2) this.err(loc, `${pou.raw} needs start values for FB_init: ${v.raw} : ${pou.raw}(${pou.fbInit.inputs.slice(2).map(i => i.raw + ' := …').join(', ')});`)
      return this.defaultOf(v.type)
    }
    if (v.type.k === 'array' && v.type.elem.k === 'fb' && d.ctorArgs && !d.init) {
      // a : ARRAY[1..4] OF FB_Valve(nSize := 2); every element is set up with the same values
      const pou = v.type.elem.pou, n = v.type.size
      if (pou.abstract) this.err(loc, `${pou.raw} is ABSTRACT, so no instance of it can be declared. Declare one of the function blocks that extend it`)
      const bind = this.bindInitArgs(pou, d.ctorArgs, ctx, loc)
      return fr => {
        const a = new Array(n)
        for (let i = 0; i < n; i++) { const o = this.newInstance(pou, false); if (pou.fbInit) this.runFbInit(pou, o, bind, fr); a[i] = o }
        return a
      }
    }
    if (d.ctorArgs?.length) this.err(loc, `Only a function block with an FB_init method takes values in brackets`)
    // a BIT takes 0 and 1 as its start value
    if (d.init?.k === 'expr' && v.type.k === 'bool' && d.type.k === 'name' && d.type.name === 'bit' && d.init.e.k === 'lit' && d.init.e.ty === 'anyint' && (Number(d.init.e.value) === 0 || Number(d.init.e.value) === 1)) {
      const on = Number(d.init.e.value) === 1
      return () => on
    }
    if (d.init) return this.initOf(d.init, v.type, ctx)
    // a variable of a subrange type starts at the lower limit: n : UINT(1..10) is 1
    if (d.type.k === 'name' && d.type.lo && v.type.k === 'int') {
      const lo = this.expr(d.type.lo, { ...ctx, noProbe: true })
      if (lo.cv !== undefined && typeof lo.cv === 'number' && lo.cv !== 0) { const start = lo.cv; return () => start }
    }
    // and so does every element of an array of them
    let inner: TypeRef = d.type, innerT: Type = v.type
    while (inner.k === 'array' && innerT.k === 'array') { inner = inner.elem; innerT = innerT.elem }
    if (d.type.k === 'array' && inner.k === 'name' && inner.lo && innerT.k === 'int') {
      const lo = this.expr(inner.lo, { ...ctx, noProbe: true })
      if (lo.cv !== undefined && typeof lo.cv === 'number' && lo.cv !== 0) {
        const start = lo.cv, make = this.defaultOf(v.type)
        const fill = (x: any): any => (Array.isArray(x) ? x.map(fill) : start)
        return () => fill(make())
      }
    }
    return this.defaultOf(v.type)
  }

  private bindInitArgs(pou: PouInfo, args: Arg[], ctx: Ctx, loc: Loc): ((fr: Frame, loc: Obj) => void) | null {
    const m = pou.fbInit
    if (!m) { if (args.length) this.err(loc, `${pou.raw} has no FB_init method, so it takes no values in brackets`); return null }
    const params = m.inputs.slice(2)
    const sets: ((fr: Frame, loc: Obj) => void)[] = []
    args.forEach((a, i) => {
      const p = a.name ? params.find(x => x.name === a.name) : params[i]
      if (!p) { this.err({ ...a.loc, file: ctx.file }, a.name ? `FB_init of ${pou.raw} has no input "${a.name}"` : `FB_init of ${pou.raw} takes ${params.length} value(s)`); return }
      if (!a.value) return
      const key = p.key
      if (p.byRef) {
        // an FB_init input that is a REFERENCE TO: the variable itself is handed over
        const v = this.expr(a.value, ctx)
        if (v.t.k === 'error') return
        if (!v.ref) { this.err({ ...a.loc, file: ctx.file }, `"${p.raw}" of FB_init is a reference. It needs a variable, not a value or an expression`); return }
        if (!this.bindable(v.t, p.type)) this.err({ ...a.loc, file: ctx.file }, `"${p.raw}" of FB_init needs a variable of type ${typeName(p.type)}, but this is ${typeName(v.t)}`)
        const ref = v.ref
        sets.push((fr, l) => { l[key] = ref(fr) })
        return
      }
      const g = this.coerce(this.expr(a.value, ctx), p.type, { ...a.loc, file: ctx.file })
      const clone = this.clonerIfAggregate(p.type)
      sets.push(clone ? (fr, l) => { l[key] = clone(g(fr)) } : (fr, l) => { l[key] = g(fr) })
    })
    return (fr, l) => { for (const s of sets) s(fr, l) }
  }

  /** Start value from an initialiser. With `into`, the result fills an existing instance instead. */
  initOf(init: Init, type: Type, ctx: Ctx): (fr: Frame) => any
  initOf(init: Init, type: Type, ctx: Ctx, into: true): (fr: Frame, target: Obj) => void
  initOf(init: Init, type: Type, ctx: Ctx, into?: boolean): any {
    const loc = { ...init.loc, file: ctx.file }
    if (type.k === 'error') return () => null
    if (init.k === 'array') {
      if (type.k !== 'array') { this.err(loc, `A [ … ] list can only start an ARRAY, and this is ${typeName(type)}`); return this.defaultOf(type) }
      const def = this.defaultOf(type)
      const items: { n: number | Getter; f: (fr: Frame) => any }[] = []
      let fixed = 0
      for (const it of init.items) {
        let n: number | Getter = 1
        if (it.count) {
          const c = this.expr(it.count, ctx)
          if (c.cv !== undefined && typeof c.cv === 'number') n = c.cv
          else { this.err({ ...it.count.loc, file: ctx.file }, 'The repeat count must be a constant whole number'); n = 1 }
        }
        const vals = it.count && it.value.k === 'array' && type.elem.k !== 'array' ? it.value.items.map(x => x.value) : [it.value]
        const fs = vals.map(v => this.initOf(v, type.elem, ctx))
        const reps = typeof n === 'number' ? n : 1
        for (let r = 0; r < reps; r++) for (const f of fs) { items.push({ n: 1, f }); fixed++ }
      }
      if (fixed > type.size) this.err(loc, `This list has ${fixed} values but the array only has room for ${type.size}`)
      const count = Math.min(fixed, type.size)
      return (fr: Frame) => { const a = def(); for (let i = 0; i < count; i++) a[i] = items[i].f(fr); return a }
    }
    if (init.k === 'struct') {
      if (type.k !== 'struct' && type.k !== 'fb') { this.err(loc, `A ( name := value ) list can only start a STRUCT or a function block, and this is ${typeName(type)}`); return this.defaultOf(type) }
      const sets: ((fr: Frame, o: Obj) => void)[] = []
      for (const f of init.fields) {
        const floc = { ...f.loc, file: ctx.file }
        let ft: Type, key: string
        if (type.k === 'struct') {
          const fld = type.byName.get(f.name)
          if (!fld) { this.err(floc, `${type.raw} has no member "${f.name}"`); continue }
          ft = fld.type; key = fld.name
        } else {
          const vv = type.pou.byName.get(f.name)
          if (!vv) {
            // fb : FB_X := (Prop := 1): a property with a SET part gets the value through it
            const prop = type.pou.props.get(f.name)
            if (prop?.set && !prop.byRef) {
              const pg = this.initOf(f.value, prop.type, ctx), name = prop.name, self = this
              sets.push((fr, o) => { const pi: PropInfo | undefined = o.$t.props.get(name); if (pi?.set) self.invoke(pi.set, o, { [name]: pg(fr) }) })
              continue
            }
            this.err(floc, `${type.raw} has no variable "${f.name}"`)
            continue
          }
          if (vv.byRef) { this.err(floc, `"${vv.raw}" is a reference and cannot be given a start value here`); continue }
          ft = vv.type; key = vv.key
        }
        const g = this.initOf(f.value, ft, ctx)
        sets.push((fr, o) => { o[key] = g(fr) })
      }
      if (into) return (fr: Frame, o: Obj) => { for (const s of sets) s(fr, o) }
      const def = type.k === 'fb' ? () => this.newInstance(type.pou, true) : this.defaultOf(type)
      return (fr: Frame) => { const o = def(); for (const s of sets) s(fr, o); return o }
    }
    // plain expression
    const val = this.expr(init.e, ctx)
    const g = this.coerce(val, type, loc)
    if (into) { this.err(loc, 'A function block is started with ( name := value, … )'); return () => {} }
    const clone = this.clonerIfAggregate(type)
    if (clone) return (fr: Frame) => clone(g(fr))
    if (val.cv !== undefined) { const c = g(NOFRAME); return () => c }
    return g
  }

  /** (Re)build all storage: globals, statics and the program instances. */
  initStorage() {
    this.depthGuard = 0
    this.R.depth = 0
    this.R.budget = 50_000_000
    for (const p of this.pous.values()) if (p.kind === 'program') p.inst = null
    for (const g of this.gvls) {
      for (const k of Object.keys(g.store)) delete g.store[k]
      // every variable gets a value first, because the start value of one may use another. Function blocks
      // wait for their own turn below: making one here as well would run its FB_init twice
      for (const v of g.vars) if (!this.dead.has(v.file) && !this.holdsFb(v.type)) g.store[v.key] = this.defaultOf(v.type)()
    }
    for (const pass of [true, false]) {
      for (const g of this.gvls) for (const v of g.vars) if (v.constant === pass && !this.dead.has(v.file)) g.store[v.key] = v.init!(NOFRAME)
    }
    for (const s of this.statics) for (const v of s.vars) if (!this.dead.has(v.file)) s.store[v.key] = v.init ? v.init(NOFRAME) : this.defaultOf(v.type)()
    for (const p of this.pous.values()) if (p.kind === 'program' && !this.dead.has(p.file) && !p.inst) p.inst = this.newInstance(p, true)
  }

  private fbInside = new Map<Type, boolean>()
  /** Is this a function block, or an array or structure with function blocks in it? */
  private holdsFb(t: Type): boolean {
    if (t.k === 'fb') return true
    if (t.k === 'array') return this.holdsFb(t.elem)
    if (t.k !== 'struct') return false
    let known = this.fbInside.get(t)
    if (known === undefined) {
      this.fbInside.set(t, false)
      known = t.fields.some(f => this.holdsFb(f.type))
      this.fbInside.set(t, known)
    }
    return known
  }

  // ───────── typed copy helpers ─────────
  private isAggregate(t: Type) { return t.k === 'struct' || t.k === 'array' || t.k === 'fb' }

  /** In-place copy for a := b on structs, arrays and function block instances. */
  copier(t: Type): (dst: any, src: any) => void {
    let f = this.copiers.get(t)
    if (f) return f
    if (t.k === 'array') {
      if (this.isAggregate(t.elem)) {
        const el = this.copier(t.elem)
        f = (dst, src) => { for (let i = 0; i < dst.length; i++) el(dst[i], src[i]) }
      } else f = (dst, src) => { for (let i = 0; i < dst.length; i++) dst[i] = src[i] }
    } else if (t.k === 'struct' || t.k === 'fb') {
      let plan: { key: string; copy: ((d: any, s: any) => void) | null }[] | null = null
      const self = this
      f = (dst, src) => {
        if (!plan) {
          const members = t.k === 'struct' ? t.fields.map(x => ({ key: x.name, type: x.type, byRef: false })) : t.pou.allVars.map(x => ({ key: x.key, type: x.type, byRef: x.byRef }))
          plan = members.map(m => ({ key: m.key, copy: !m.byRef && self.isAggregate(m.type) ? self.copier(m.type) : null }))
        }
        if (dst === src) return
        for (const p of plan) { if (p.copy) p.copy(dst[p.key], src[p.key]); else dst[p.key] = src[p.key] }
      }
    } else f = () => {}
    this.copiers.set(t, f)
    return f
  }

  /** A fresh copy, for values handed to a function by value. */
  cloner(t: Type): (src: any) => any {
    let f = this.cloners.get(t)
    if (f) return f
    const def = this.defaultOf(t), copy = this.copier(t)
    if (t.k === 'array' && !this.isAggregate(t.elem)) f = src => src.slice()
    else if (t.k === 'fb') f = src => { const o = this.newInstance(t.pou, false); copy(o, src); return o }
    else f = src => { const o = def(); copy(o, src); return o }
    this.cloners.set(t, f)
    return f
  }
  clonerIfAggregate(t: Type) { return this.isAggregate(t) ? this.cloner(t) : null }

  // ───────── compiling code ─────────
  private compilePou(pou: PouInfo) {
    if (pou.kind === 'function') {
      const fn = pou.fn!
      const ctx: Ctx = { pou: null, call: fn, file: pou.file }
      for (const v of fn.vars) v.init = this.varInit(v, { ...ctx, noProbe: true })
      if (fn.retType.k === 'void' && !pou.decl.returnType) { /* a function without a result is allowed */ }
      fn.body = this.block(pou.decl.body, ctx)
      return
    }
    const bodyCtx: Ctx = { pou, call: pou.bodyCallable!, file: pou.file }
    const initCtx: Ctx = { pou, call: null, file: pou.file, noProbe: true }
    for (const v of pou.vars) v.init = this.varInit(v, initCtx)
    for (const v of pou.bodyCallable!.vars) v.init = this.varInit(v, initCtx)
    const body = this.block(pou.decl.body, bodyCtx)
    pou.bodyCallable!.body = body
    pou.body = body
    for (const m of pou.ownMethods) {
      const d = pou.decl.methods.find(x => x.name === m.name)!
      const ctx: Ctx = { pou, call: m, file: pou.file, noProbe: true }
      for (const v of m.vars) if (v.key === v.name) v.init = this.varInit(v, ctx)
      if (m.abstract) continue
      m.body = this.block(d.body, ctx)
    }
    for (const p of pou.ownProps) {
      for (const acc of ['get', 'set'] as const) {
        const c = p[acc]
        const part = p.decl[acc]
        if (!c || !part || c.owner !== pou) continue
        const ctx: Ctx = { pou, call: c, file: pou.file, noProbe: true }
        for (const v of c.vars) v.init = this.varInit(v, ctx)
        c.body = this.block(part.body, ctx)
      }
    }
  }

  /** Run a function, method or property accessor. Inputs are already in loc. */
  invoke(m: Callable, self: Obj, loc: Obj) {
    const R = this.R
    if (!m.body) this.fault(m.abstract ? `${m.raw} is ABSTRACT and has no code to run` : `${m.raw} has no code to run`)
    if (++R.depth > MAX_DEPTH) this.fault(`More than ${MAX_DEPTH} calls are nested inside each other. ${m.raw} probably calls itself without an end`)
    const fr: Frame = { self, loc }
    const temps = m.temps
    for (let i = 0; i < temps.length; i++) { const v = temps[i]; if (!(v.key in loc)) loc[v.key] = v.init!(fr) }
    if (m.retType.k !== 'void' && !(m.retKey in loc)) loc[m.retKey] = m.retByRef ? null : this.defaultOf(m.retType)()
    const savePou = R.pou
    R.pou = m.owner ? `${m.owner.raw}.${m.raw}` : m.raw
    m.body(fr)
    R.pou = savePou
    R.depth--
  }

  block(stmts: Stmt[], ctx: Ctx): StmtFn {
    const fns: StmtFn[] = []
    for (const s of stmts) { const f = this.stmt(s, ctx); if (f) fns.push(f) }
    if (fns.length === 0) return () => 0
    if (fns.length === 1) return fns[0]
    if (fns.length === 2) { const [a, b] = fns; return fr => a(fr) || b(fr) }
    const n = fns.length
    return fr => { for (let i = 0; i < n; i++) { const c = fns[i](fr); if (c) return c } return 0 }
  }

  private cond(e: Expr, ctx: Ctx, what: string): Getter {
    const v = this.expr(e, ctx)
    if (v.t.k === 'error') return () => false
    if (v.t.k !== 'bool') {
      this.err({ ...e.loc, file: ctx.file }, `${what} needs a BOOL condition, but this is ${typeName(v.t)}. Compare it with something, for example "<> 0"`)
      return () => false
    }
    return v.get
  }

  stmt(s: Stmt, ctx: Ctx): StmtFn | null {
    const R = this.R
    const loc = { ...s.loc, file: ctx.file }
    switch (s.k) {
      case 'assign': return this.assign(s, ctx, loc)
      case 'expr': {
        const r = this.resolve(s.e, ctx)
        let g: Getter
        if (r.r === 'method') g = this.callMethod(r, [], ctx, loc).get
        else if (r.r === 'val') {
          if (r.t.k === 'error') return null
          const src = this.files[ctx.file]?.text.slice(s.e.loc.pos, s.e.loc.end) ?? 'name'
          if (s.e.k !== 'call' && r.name !== 'property') {
            // a property read on its own line is allowed, a plain variable is not
            if (r.callable) { this.err(loc, `To call this function block add brackets: ${src}();`); return null }
            this.warn(loc, `"${src}" on its own does nothing`)
            return null
          }
          g = r.get
        } else if (r.r === 'prog') { this.err(loc, `To call the program ${r.pou.raw} add brackets: ${r.pou.raw}();`); return null }
        else { this.err(loc, 'This line does nothing'); return null }
        return fr => { R.at = loc; g(fr); return 0 }
      }
      case 'if': {
        const conds = s.branches.map(b => this.cond(b.cond, ctx, 'IF'))
        const bodies = s.branches.map(b => this.block(b.body, ctx))
        const els = s.else ? this.block(s.else, ctx) : null
        if (conds.length === 1) {
          const c = conds[0], b = bodies[0]
          if (els) return fr => { R.at = loc; return c(fr) ? b(fr) : els(fr) }
          return fr => { R.at = loc; return c(fr) ? b(fr) : 0 }
        }
        const n = conds.length
        return fr => {
          R.at = loc
          for (let i = 0; i < n; i++) if (conds[i](fr)) return bodies[i](fr)
          return els ? els(fr) : 0
        }
      }
      case 'case': {
        const sel = this.expr(s.sel, ctx)
        const selT = sel.t
        if (selT.k !== 'error' && !isIntLike(selT) && selT.k !== 'bool') this.err({ ...s.sel.loc, file: ctx.file }, `CASE works on whole numbers and enums, but this is ${typeName(selT)}`)
        const exact = new Map<number, number>()
        const ranges: { lo: number; hi: number; arm: number }[] = []
        const bodies: StmtFn[] = []
        s.arms.forEach((arm, ai) => {
          bodies.push(this.block(arm.body, ctx))
          for (const l of arm.labels) {
            const lloc = { ...l.lo.loc, file: ctx.file }
            const lo = this.caseLabel(l.lo, ctx, selT)
            if (lo === null) continue
            if (l.hi) {
              const hi = this.caseLabel(l.hi, ctx, selT)
              if (hi === null) continue
              if (hi < lo) this.err(lloc, `This range runs backwards: ${lo}..${hi}`)
              ranges.push({ lo, hi, arm: ai })
            } else {
              if (exact.has(lo) || ranges.some(r => lo >= r.lo && lo <= r.hi)) this.err(lloc, `The value ${lo} appears in more than one branch of this CASE`)
              else exact.set(lo, ai)
            }
          }
        })
        const els = s.else ? this.block(s.else, ctx) : null
        const g = sel.get
        const isBool = selT.k === 'bool'
        return fr => {
          R.at = loc
          let v = g(fr)
          if (isBool) v = v ? 1 : 0
          const a = exact.get(v)
          if (a !== undefined) return bodies[a](fr)
          for (let i = 0; i < ranges.length; i++) { const r = ranges[i]; if (v >= r.lo && v <= r.hi) return bodies[r.arm](fr) }
          return els ? els(fr) : 0
        }
      }
      case 'for': {
        const v = this.expr(s.v, ctx)
        const vloc = { ...s.v.loc, file: ctx.file }
        if (v.t.k === 'error') return null
        if (v.t.k !== 'int') { this.err(vloc, `The FOR counter must be a whole-number variable, but this is ${typeName(v.t)}`); return null }
        if (!v.set) { this.err(vloc, `The FOR counter must be a variable that can be written. ${v.ro ?? ''}`); return null }
        const from = this.coerce(this.expr(s.from, ctx), v.t, { ...s.from.loc, file: ctx.file })
        const toV = this.expr(s.to, ctx)
        if (toV.t.k !== 'error' && !isIntLike(toV.t)) this.err({ ...s.to.loc, file: ctx.file }, `The end value after TO must be a whole number, but this is ${typeName(toV.t)}`)
        const to = toV.get
        let by: Getter = () => 1
        if (s.by) {
          const b = this.expr(s.by, ctx)
          if (b.t.k !== 'error' && !isIntLike(b.t)) this.err({ ...s.by.loc, file: ctx.file }, `The step after BY must be a whole number`)
          if (b.cv === 0) this.err({ ...s.by.loc, file: ctx.file }, 'BY 0 would never reach the end value')
          by = b.get
        }
        const body = this.block(s.body, ctx)
        const get = v.get, set = v.set
        const wrap = wrapFor(v.t)
        const name = this.files[ctx.file]?.text.slice(s.v.loc.pos, s.v.loc.end) ?? 'the counter'
        const [, tmax] = intRange(v.t)
        return fr => {
          R.at = loc
          const step = by(fr)
          if (step === 0) this.fault('This FOR loop has a step of 0 (BY 0), so it would never end')
          set(fr, from(fr))
          for (;;) {
            const i = get(fr), end = to(fr)
            if (step > 0 ? i > end : i < end) break
            if (--R.budget < 0) {
              R.at = loc
              this.fault(end >= tmax && step > 0
                ? `This FOR loop never ends: ${name} is ${typeName(v.t)} and cannot go above ${tmax}, so it wraps around to ${wrap(tmax + 1)} and starts over. Use a bigger type for ${name}`
                : 'This FOR loop ran for millions of rounds in one cycle. On a real PLC the watchdog would stop the task')
            }
            const c = body(fr)
            if (c === 1) break
            if (c === 3) return 3
            set(fr, wrap(get(fr) + step))
          }
          return 0
        }
      }
      case 'while': {
        const c = this.cond(s.cond, ctx, 'WHILE')
        const body = this.block(s.body, ctx)
        return fr => {
          R.at = loc
          while (c(fr)) {
            if (--R.budget < 0) { R.at = loc; this.fault('This WHILE loop never ends: its condition stayed TRUE for millions of rounds in one cycle. A PLC must finish every cycle, so wait with IF and a state instead of WHILE') }
            const r = body(fr)
            if (r === 1) break
            if (r === 3) return 3
          }
          return 0
        }
      }
      case 'repeat': {
        const c = this.cond(s.until, ctx, 'UNTIL')
        const body = this.block(s.body, ctx)
        return fr => {
          R.at = loc
          do {
            if (--R.budget < 0) { R.at = loc; this.fault('This REPEAT loop never ends: its UNTIL condition stayed FALSE for millions of rounds in one cycle') }
            const r = body(fr)
            if (r === 1) break
            if (r === 3) return 3
          } while (!c(fr))
          return 0
        }
      }
      case 'exit': return () => 1
      case 'continue': return () => 2
      case 'return': return () => 3
    }
  }

  private caseLabel(e: Expr, ctx: Ctx, selT: Type): number | null {
    const loc = { ...e.loc, file: ctx.file }
    // enum members may be written without their type name when the selector is that enum
    if (selT.k === 'enum' && e.k === 'name') { const m = selT.members.get(e.name); if (m) return m.value }
    const v = this.expr(e, ctx)
    if (v.t.k === 'error') return null
    if (v.cv === undefined) { this.err(loc, 'A CASE value must be a constant: a number, an enum value or a CONSTANT'); return null }
    if (typeof v.cv === 'boolean') return v.cv ? 1 : 0
    if (typeof v.cv !== 'number' || !Number.isInteger(v.cv)) { this.err(loc, 'A CASE value must be a whole number or an enum value'); return null }
    return v.cv
  }

  private assign(s: Extract<Stmt, { k: 'assign' }>, ctx: Ctx, loc: Loc): StmtFn | null {
    const R = this.R
    const target = this.expr(s.target, ctx, true)
    const tloc = { ...s.target.loc, file: ctx.file }
    if (target.t.k === 'error') { this.expr(s.value, ctx); return null }
    const src = this.files[ctx.file]?.text.slice(s.target.loc.pos, s.target.loc.end) ?? 'this'

    if (s.op === 'ref=') {
      if (!target.slot) { this.err(tloc, `REF= only works on a REFERENCE TO variable, and ${src} is not one`); this.expr(s.value, ctx); return null }
      const v = this.expr(s.value, ctx)
      if (v.t.k === 'error') return null
      if (v.cv === 0) { const set0 = target.slot.set; return fr => { R.at = loc; set0(fr, null); return 0 } }
      if (!v.ref) { this.err({ ...s.value.loc, file: ctx.file }, 'The right side of REF= must be a variable'); return null }
      if (!this.bindable(v.t, target.t)) this.err(loc, `${src} refers to ${typeName(target.t)}, but the right side is ${typeName(v.t)}`)
      // the right side is a reference itself: what it is bound to is handed on, also when that is nothing
      const set = target.slot.set, ref = v.slot ? v.slot.get : v.ref
      return fr => { R.at = loc; set(fr, ref(fr)); return 0 }
    }
    if (!target.set) {
      this.err(tloc, target.ro ?? `${src} cannot be assigned to`)
      this.expr(s.value, ctx)
      return null
    }
    const set = target.set
    if (s.op === 's=' || s.op === 'r=') {
      if (target.t.k !== 'bool') { this.err(tloc, `${s.op.toUpperCase()} only works on a BOOL, and ${src} is ${typeName(target.t)}`); return null }
      const c = this.cond(s.value, ctx, s.op.toUpperCase())
      const to = s.op === 's='
      return fr => { R.at = loc; if (c(fr)) set(fr, to); return 0 }
    }
    const val = this.expr(s.value, ctx)
    const g = this.coerce(val, target.t, { ...s.value.loc, file: ctx.file })
    return fr => { R.at = loc; set(fr, g(fr)); return 0 }
  }

  /** Can a value of type `from` be stored in `to` without conversion functions? */
  assignable(from: Type, to: Type): boolean {
    if (from.k === 'error' || to.k === 'error') return true
    if (sameType(from, to)) return true
    if (to.k === 'itf') return (from.k === 'fb' && this.implementsItf(from.pou, to.info)) || (from.k === 'itf' && this.itfExtends(from.info, to.info))
    if (to.k === 'fb' && from.k === 'fb') return this.isDerived(from.pou, to.pou)
    if (to.k === 'string' && from.k === 'string') return to.wide === from.wide
    if (to.k === 'pointer' && from.k === 'pointer') return true
    return false
  }

  /** May a reference to `to` (a REFERENCE TO or a VAR_IN_OUT) be bound to a variable of type `from`? A structure that extends it may. */
  private bindable(from: Type, to: Type): boolean {
    if (this.assignable(from, to)) return true
    // ARRAY[*] takes any array of the same elements with as many dimensions
    if (to.k === 'array' && to.open) return from.k === 'array' && from.dims.length === to.dims.length && sameType(from.elem, to.elem)
    if (from.k === 'struct' && to.k === 'struct') for (let s = from.base, n = 0; s && n < 64; s = s.base, n++) if (s === to) return true
    return false
  }

  /**
   * Convert a value for storing in `to`, reporting what TwinCAT would refuse.
   * `silent` skips the loss-of-data warnings.
   */
  coerce(v: Val, to: Type, loc: Loc, silent = false): Getter {
    const from = v.t
    const g = v.get
    if (from.k === 'error' || to.k === 'error') return g
    // an input of type ANY takes any variable: where it is, what it is and how big it is
    if (to.k === 'struct' && to.file < this.systemFiles && from !== to && ANY_KINDS[to.name]) {
      const t = from.k === 'anyint' ? T.DINT : from.k === 'anyreal' ? T.LREAL : from
      const kind = ANY_KINDS[to.name]
      // an alias or an enumeration counts as what it stands for
      const plainT = t.k === 'enum' ? t.base : t
      if (!kind.takes(plainT)) this.err(loc, `An input of type ${to.raw} takes ${kind.what}, but this is ${typeName(from)}`)
      const cls = typeClass(t), size = sizeOf(t), ref = v.ref
      return fr => ({ pvalue: ref ? ref(fr) : new Ref({ v: g(fr) }, 'v', t), typeclass: cls, disize: size })
    }
    const bad = (extra = ''): Getter => {
      this.err(loc, `Cannot convert ${typeName(from)} to ${typeName(to)}.${extra}`)
      return g
    }
    switch (to.k) {
      case 'bool':
        if (from.k === 'bool') return g
        if (from.k === 'anyint') return bad(' Use TRUE or FALSE')
        if (isNum(from)) return bad(` Compare it instead, for example "<> 0"`)
        return bad()
      case 'int': {
        const wrap = wrapFor(to)
        const [lo, hi] = intRange(to)
        // ADR(x) kept in a ULINT: a number that stands for the place (see addressOf)
        if ((from.k === 'pointer' || from.k === 'itf') && to.bits >= 32) return fr => wrap(addressOf(g(fr)))
        if (from.k === 'anyint') {
          if (v.cv !== undefined && v.cv < 0 && !to.signed && v.cv >= -hi - 1) {
            const stored = wrap(v.cv)
            if (!silent) this.warn(loc, `${v.cv} is stored in ${to.name}, which has no negative numbers: it becomes ${stored}`)
            return () => stored
          }
          if (v.cv !== undefined && to.signed && to.bits < 64 && v.cv > hi && v.cv <= hi * 2 + 1) {
            // 37000 in an INT: TwinCAT takes it as the UINT it fits in and warns about the sign
            const stored = wrap(v.cv)
            if (!silent) this.warn(loc, `${v.cv} is stored in ${to.name}, which goes up to ${hi}: it becomes ${stored}`)
            return () => stored
          }
          if (v.cv !== undefined && (v.cv < lo || v.cv > hi)) this.err(loc, `${v.cv} does not fit in ${to.name}, which holds ${lo} to ${to.bits === 64 ? (to.signed ? '9223372036854775807' : '18446744073709551615') : hi}`)
          return g
        }
        if (from.k === 'int' || from.k === 'enum') {
          const f = from.k === 'enum' ? from.base : from
          const [flo, fhi] = intRange(f)
          const fits = flo >= lo && fhi <= hi
          if (v.cv !== undefined) {
            if (v.cv < lo || v.cv > hi) this.err(loc, `${v.cv} does not fit in ${to.name}, which holds ${lo} to ${hi}`)
            return g
          }
          if (!fits && !silent) {
            if (f.bits > to.bits) this.warn(loc, `${f.name} is stored in ${to.name}: values outside ${lo} to ${hi} wrap around. Use ${f.name}_TO_${to.name} to show it is on purpose`)
            else if (f.signed !== to.signed && !f.bitstr && !to.bitstr) this.warn(loc, `${f.name} is stored in ${to.name}: ${f.signed ? 'negative values turn into large positive ones' : 'large values turn negative'}. Use ${f.name}_TO_${to.name} to show it is on purpose`)
          }
          if (fits && v.exact) return g
          return fr => wrap(g(fr))
        }
        if (from.k === 'time') { if (!silent) this.warn(loc, `${from.name} is stored in ${to.name} as a count of ${from.name === 'LTIME' ? 'nanoseconds' : 'milliseconds'}. Use ${from.name}_TO_${to.name} to show it is on purpose`); return fr => wrap(g(fr)) }
        if (isRealLike(from)) return bad(` Use ${from.k === 'real' ? from.name : 'LREAL'}_TO_${to.name}(…) to round it, or TRUNC(…) to cut off the decimals`)
        if (from.k === 'bool') return bad(` Use BOOL_TO_${to.name}(…)`)
        if (from.k === 'string') return bad(` Use STRING_TO_${to.name}(…)`)
        return bad()
      }
      case 'real': {
        if (from.k === 'anyint' || from.k === 'anyreal' || from.k === 'int' || from.k === 'enum' || from.k === 'real') {
          if (to.bits === 32) {
            if (v.cv !== undefined) { const c = Math.fround(v.cv); return () => c }
            if (from.k === 'real' && from.bits === 32 && v.exact) return g
            return fr => Math.fround(g(fr))
          }
          return g
        }
        if (from.k === 'bool') return bad(` Use BOOL_TO_${to.name}(…)`)
        if (from.k === 'string') return bad(` Use STRING_TO_${to.name}(…)`)
        if (from.k === 'time') return bad(` Use ${from.name}_TO_${to.name}(…)`)
        return bad()
      }
      case 'time': {
        if (from.k === 'time') {
          if (from.name === to.name) return v.exact || v.cv !== undefined ? g : (to.name === 'LTIME' ? fr => wrap64u(g(fr)) : fr => g(fr) >>> 0)
          return bad(` Use ${from.name}_TO_${to.name}(…)`)
        }
        if (from.k === 'anyint') {
          if (v.cv === 0) return g
          return bad(to.name === 'TIME' ? ` Write a time as T#${v.cv ?? 100}ms` : to.name === 'LTIME' ? ` Write a time as LTIME#${v.cv ?? 100}ms` : '')
        }
        if (from.k === 'int') {
          if (!silent) this.warn(loc, `${from.name} is stored in ${to.name} as a count of ${to.name === 'LTIME' ? 'nanoseconds' : to.name === 'TIME' || to.name === 'TOD' ? 'milliseconds' : 'seconds'}. Use ${from.name}_TO_${to.name} to show it is on purpose`)
          const w = wrapFor(to)
          return fr => w(g(fr))
        }
        return bad()
      }
      case 'string': {
        if (from.k === 'string') {
          if (from.wide !== to.wide) return bad(from.wide ? ' Use WSTRING_TO_STRING(…)' : ' Use STRING_TO_WSTRING(…)')
          const len = to.len
          if (v.cv !== undefined) {
            if (v.cv.length > len) this.warn(loc, `This text has ${v.cv.length} characters but the string holds ${len}. The rest is cut off`)
            const c = v.cv.slice(0, len)
            return () => c
          }
          if (from.len <= len && v.exact) return g
          return fr => { const s = g(fr); return s.length > len ? s.slice(0, len) : s }
        }
        if (isNum(from) || from.k === 'bool' || from.k === 'time') return bad(` Use ${from.k === 'int' || from.k === 'real' || from.k === 'time' ? from.name : from.k === 'bool' ? 'BOOL' : from.k === 'anyreal' ? 'LREAL' : 'INT'}_TO_STRING(…)`)
        return bad()
      }
      case 'enum': {
        if (from === to) return g
        if (from.k === 'anyint' || from.k === 'int' || from.k === 'enum') {
          if (to.strict && !(v.cv !== undefined && to.byValue.has(v.cv))) return bad(` ${to.raw} is a strict enum: use one of its values, like ${to.raw}.${[...to.members.values()][0]?.raw ?? '…'}`)
          if (v.cv !== undefined && !to.byValue.has(v.cv)) this.warn(loc, `${v.cv} is not one of the values of ${to.raw}`)
          return g
        }
        return bad()
      }
      case 'pointer':
        if (from.k === 'pointer') return g
        if (from.k === 'anyint' && v.cv === 0) return () => null
        if (from.k === 'int' || from.k === 'anyint') return bad(' FirstScan keeps pointers and numbers apart: a pointer can only be 0 or come from ADR(…)')
        return bad(from.k === 'fb' || from.k === 'struct' ? ' Use ADR(…) to take its address' : '')
      case 'itf':
        if (from.k === 'anyint' && v.cv === 0) return () => null
        if (this.assignable(from, to)) return g
        if (from.k === 'fb') return bad(` ${from.raw} does not implement ${to.raw}`)
        return bad()
      case 'struct': case 'fb': case 'array':
        if (this.assignable(from, to)) return g
        if (to.k === 'array' && from.k === 'array') return bad(' The bounds and the element type must match exactly')
        return bad()
      default:
        return bad()
    }
  }

  // ───────── expressions ─────────
  /** Compile an expression that must produce a value. */
  expr(e: Expr, ctx: Ctx, asTarget = false): Val {
    const r = this.resolve(e, ctx, asTarget)
    const loc = { ...e.loc, file: ctx.file }
    switch (r.r) {
      case 'val': return r
      case 'method': return this.callMethod(r, [], ctx, loc)
      case 'type': this.err(loc, `${typeName(r.t)} is a type, not a value`); break
      case 'gvl': this.err(loc, `${r.gvl.raw} is a global variable list. Name one of its variables: ${r.gvl.raw}.${r.gvl.vars[0]?.raw ?? '…'}`); break
      case 'func': this.err(loc, `${r.fn.raw} is a function. Call it with brackets: ${r.fn.raw}(…)`); break
      case 'builtin': this.err(loc, `${r.name.toUpperCase()} is a function. Call it with brackets: ${r.name.toUpperCase()}(…)`); break
      case 'prog': this.err(loc, `${r.pou.raw} is a program, not a value. Name one of its variables: ${r.pou.raw}.${r.pou.vars[0]?.raw ?? '…'}`); break
      case 'super': this.err(loc, 'SUPER^ must be followed by a member, or called as SUPER^()'); break
      case 'lib': this.err(loc, 'This is a library name. Add the function or type you want after the dot'); break
    }
    return this.bad()
  }

  bad(): Val { return { r: 'val', t: T.ERROR, get: () => 0 } }

  private suggest(name: string, ctx: Ctx): string {
    const names = new Map<string, string>()
    if (ctx.call) for (const v of ctx.call.vars) names.set(v.name, v.raw)
    if (ctx.pou) { for (const v of ctx.pou.allVars) names.set(v.name, v.raw); for (const m of ctx.pou.methods.values()) names.set(m.name, m.raw) }
    for (const g of this.gvls) { if (!g.qualifiedOnly) for (const v of g.vars) names.set(v.name, v.raw); names.set(g.name, g.raw) }
    for (const p of this.pous.values()) names.set(p.name, p.raw)
    for (const p of this.funcs.values()) names.set(p.name, p.raw)
    let best = '', bestD = 3
    for (const [k, raw] of names) {
      const d = editDistance(k, name)
      if (d < bestD && d < Math.max(1, name.length / 2)) { bestD = d; best = raw }
    }
    return best ? ` Did you mean ${best}?` : ''
  }

  private probe(e: Expr, ctx: Ctx, v: Val) {
    if (ctx.noProbe || !ctx.pou || ctx.pou.kind !== 'program' || ctx.pou.system) return
    if (ctx.call && ctx.call.kind !== 'body') return
    const t = v.t
    if (!(t.k === 'bool' || t.k === 'int' || t.k === 'real' || t.k === 'time' || t.k === 'string' || t.k === 'enum')) return
    if (v.cv !== undefined) return
    const pou = ctx.pou
    const g = v.get
    this.probes.push({ file: ctx.file, pos: e.loc.pos, end: e.loc.end, t, get: () => g({ self: pou.inst!, loc: EMPTY }) })
  }

  /** A variable that lives in an object reached through `base` (fr.self, fr.loc, a global store…). */
  private varVal(v: VarInfo, base: (fr: Frame) => Obj, ctx: Ctx, ro?: string): Val {
    const key = v.key
    const what = v.raw
    if (v.byRef) {
      const self = this
      const need = (fr: Frame): Ref => {
        const r = base(fr)[key]
        if (r === null || r === undefined) self.fault(v.section === 'var_in_out' ? `${what} is a VAR_IN_OUT that was not given a variable in this call` : `The reference ${what} is not bound to a variable yet. Bind it with REF=`)
        return r
      }
      const agg = this.isAggregate(v.type) ? this.copier(v.type) : null
      return {
        r: 'val', t: v.type, exact: true, name: what,
        get: fr => need(fr).v,
        set: v.constant ? undefined : agg ? (fr, x) => agg(need(fr).v, x) : (fr, x) => { need(fr).v = x },
        ro: v.constant ? `${what} is a CONSTANT and cannot be changed` : undefined,
        ref: need,
        slot: { get: fr => base(fr)[key], set: (fr, r) => { base(fr)[key] = r } },
      }
    }
    if (v.constant) {
      const cv = this.constValue(v, ctx)
      const out: Val = { r: 'val', t: v.type, get: fr => base(fr)[key], exact: true, ro: `${what} is a CONSTANT and cannot be changed`, name: what, ref: fr => new Ref(base(fr), key, v.type) }
      if (cv !== undefined) { out.cv = cv; out.get = () => cv }
      return out
    }
    const agg = this.isAggregate(v.type) ? this.copier(v.type) : null
    return {
      r: 'val', t: v.type, exact: true, name: what,
      get: fr => base(fr)[key],
      set: ro ? undefined : agg ? (fr, x) => agg(base(fr)[key], x) : (fr, x) => { base(fr)[key] = x },
      ro,
      ref: fr => new Ref(base(fr), key, v.type),
      callable: v.type.k === 'fb',
    }
  }

  private globalVal(g: Gvl, v: VarInfo, ctx: Ctx): Val {
    const store = g.store
    return this.varVal(v, () => store, ctx)
  }

  resolve(e: Expr, ctx: Ctx, asTarget = false): Res {
    const loc = { ...e.loc, file: ctx.file }
    switch (e.k) {
      case 'lit': return this.literal(e)
      case 'name': {
        const r = this.resolveName(e.name, e.raw, ctx, loc)
        if (r.r === 'val' && !asTarget) this.probe(e, ctx, r)
        return r
      }
      case 'this': {
        if (!ctx.pou && ctx.struct) { const st = ctx.struct; return { r: 'val', t: { k: 'pointer', to: st }, get: fr => new Ref({ s: fr.self }, 's', st), exact: true } }
        if (!ctx.pou) { this.err(loc, 'THIS only exists inside a function block'); return this.bad() }
        return { r: 'val', t: { k: 'pointer', to: ctx.pou.type }, get: fr => new Ref({ s: fr.self }, 's', ctx.pou!.type), exact: true }
      }
      case 'super': {
        if (!ctx.pou?.base) { this.err(loc, 'SUPER only exists inside a function block that EXTENDS another one'); return this.bad() }
        return { r: 'super', pou: ctx.pou.base }
      }
      case 'deref': {
        if (e.obj.k === 'this') {
          if (!ctx.pou && ctx.struct) { const st = ctx.struct; return { r: 'val', t: st, get: fr => fr.self, exact: true, ref: fr => new Ref({ s: fr.self }, 's', st) } }
          if (!ctx.pou) { this.err(loc, 'THIS^ only exists inside a function block'); return this.bad() }
          return { r: 'val', t: ctx.pou.type, get: fr => fr.self, exact: true, ref: fr => new Ref({ s: fr.self }, 's', ctx.pou!.type) }
        }
        if (e.obj.k === 'super') return this.resolve(e.obj, ctx)
        const p = this.expr(e.obj, ctx)
        if (p.t.k === 'error') return p
        if (p.t.k !== 'pointer') {
          this.err(loc, `^ follows a pointer, but this is ${typeName(p.t)}`)
          return this.bad()
        }
        const to = p.t.to, g = p.get, self = this
        const need = (fr: Frame): Ref => {
          const r = g(fr)
          if (r === null || r === undefined) self.fault('A null pointer was followed with ^. Check it against 0 first. Note that AND evaluates both sides: use AND_THEN to guard a pointer')
          return elementRef(r, to, m => self.fault(m))
        }
        const agg = this.isAggregate(to) ? this.copier(to) : null
        return { r: 'val', t: to, get: fr => need(fr).v, set: agg ? (fr, x) => agg(need(fr).v, x) : (fr, x) => { need(fr).v = x }, ref: need, callable: to.k === 'fb' }
      }
      case 'member': {
        const r = this.member(e, ctx, loc)
        if (r.r === 'val' && !asTarget) this.probe(e, ctx, r)
        return r
      }
      case 'bit': return this.bitAccess(e, ctx, loc)
      case 'index': return this.index(e, ctx, loc)
      case 'call': return this.call(e, ctx, loc)
      case 'un': return this.unary(e, ctx, loc)
      case 'bin': return this.binary(e, ctx, loc)
    }
  }

  private literal(e: Extract<Expr, { k: 'lit' }>): Val {
    const v = e.value
    const mk = (t: Type, value: any): Val => ({ r: 'val', t, get: () => value, cv: value, exact: true })
    switch (e.ty) {
      case 'anyint': return mk(T.ANYINT, v)
      case 'anyreal': return mk(T.ANYREAL, v)
      case 'bool': return mk(T.BOOL, !!v)
      case 'time': return mk(T.TIME, v >>> 0)
      case 'ltime': return mk(T.LTIME, v)
      case 'date': return mk(T.DATE, v)
      case 'dt': return mk(T.DT, v)
      case 'tod': return mk(T.TOD, v)
      case 'string': return mk(strType(Math.max(1, v.length)), v)
      case 'wstring': return mk(strType(Math.max(1, v.length), true), v)
      default: {
        const t = ELEMENTARY[e.ty]
        if (t && t.k === 'int') return mk(t, wrapFor(t)(v))
        if (t && t.k === 'real') return mk(t, t.bits === 32 ? Math.fround(v) : v)
        return mk(T.ANYINT, v)
      }
    }
  }

  private constBusy = new Set<VarDecl>()
  private resolveName(name: string, raw: string, ctx: Ctx, loc: Loc, ns?: string): Res {
    // 0. while working out array bounds: CONSTANTs declared in the same POU
    if (ctx.consts) {
      const d = ctx.consts.get(name)
      if (d && d.init?.k === 'expr') {
        if (this.constBusy.has(d)) { this.err(loc, `The constant ${d.raw} depends on itself`); return this.bad() }
        this.constBusy.add(d)
        const v = this.expr(d.init.e, ctx)
        this.constBusy.delete(d)
        return v
      }
    }
    // 1. locals of the function / method
    const call = ctx.call
    if (call) {
      const v = call.byName.get(name)
      if (v) {
        if (v.section === 'var_stat') { const st = call.statics!; return this.varVal(v, () => st, ctx) }
        if (v.key !== v.name) return this.varVal(v, fr => fr.self, ctx) // VAR_INST
        return this.varVal(v, fr => fr.loc, ctx)
      }
      if (name === call.retKey && call.kind !== 'body' && call.kind !== 'action' && call.retType.k !== 'void') {
        const key = call.retKey, t = call.retType
        const agg = this.isAggregate(t) ? this.copier(t) : null
        if (call.retByRef) {
          // the result is a REFERENCE: it is bound with REF= and then read or written through
          const self = this
          const need = (fr: Frame): Ref => { const r = fr.loc[key]; if (!r) self.fault(`${call.raw} returns a reference, but it was used before being bound. Bind it first with ${call.raw} REF= someVariable;`); return r }
          return {
            r: 'val', t, exact: true, get: fr => need(fr).v, ref: need,
            set: agg ? (fr, x) => agg(need(fr).v, x) : (fr, x) => { need(fr).v = x },
            slot: { get: fr => fr.loc[key], set: (fr, r) => { fr.loc[key] = r } },
          }
        }
        return { r: 'val', t, exact: true, get: fr => fr.loc[key], set: agg ? (fr, x) => agg(fr.loc[key], x) : (fr, x) => { fr.loc[key] = x }, ref: fr => new Ref(fr.loc, key, t) }
      }
    }
    // 2. variables, methods and properties of the surrounding function block / program
    const pou = ctx.pou
    if (pou) {
      const v = pou.byName.get(name)
      if (v) return this.varVal(v, fr => fr.self, ctx)
      const p = pou.props.get(name)
      if (p) return this.propVal(p, fr => fr.self, loc, true)
      const m = pou.methods.get(name)
      if (m) return { r: 'method', name, raw: m.raw, sig: m, self: fr => fr.self, virt: true }
    }
    // while the start values of a structure's members are worked out: the members themselves
    if (ctx.struct && ns === undefined) {
      const f = ctx.struct.byName.get(name)
      if (f) return this.fieldVal(f, fr => fr.self)
    }
    // 3. global variables: the nearest list that has one of this name (see rank)
    let at: { g: Gvl; v: VarInfo } | null = null
    let best = 9
    for (const g of this.gvls) {
      if (g.qualifiedOnly || (ns !== undefined && g.ns !== ns)) continue
      const v = g.byName.get(name)
      if (!v) continue
      const rank = this.rank(g.file, ctx.file)
      if (rank > best) continue
      if (rank === best) {
        // two lists of the same project (or library) hold it: say which. Between two libraries the first one counts
        if (rank < 3 && at!.g.ns === g.ns) { this.err(loc, `"${raw}" exists in both ${at!.g.raw} and ${g.raw}. Write ${g.raw}.${raw} to say which one`); break }
        continue
      }
      at = { g, v }
      best = rank
    }
    if (at) { this.use(ctx.file, at.v.file); return this.globalVal(at.g, at.v, ctx) }
    // 4. a library the project refers to: TcoCore.TcoTask
    if (ns === undefined && this.nsRaw.has(name) && !this.ownKeys.has(name)) return { r: 'lib', ns: name }
    // things with a name of their own
    const key = this.key(name, ctx.file, ns)
    const prog = this.pous.get(key)
    if (prog) {
      if (prog.kind === 'program') return { r: 'prog', pou: prog }
      return { r: 'type', t: prog.type }
    }
    const fn = this.funcs.get(key)
    if (fn) { this.finishPou(fn); return { r: 'func', fn: fn.fn! } }
    const gv = this.gvlByName.get(key)
    if (gv) return { r: 'gvl', gvl: gv }
    if (this.types.has(key) || this.typeDecls.has(key)) return { r: 'type', t: this.namedType(key, raw, loc) }
    if (ns === undefined && ELEMENTARY[name]) return { r: 'type', t: ELEMENTARY[name] }
    // 5. enum values without their type name: again the nearest
    let value: { en: EnumType; value: number } | null = null
    best = 9
    for (const en of this.enums) {
      if (en.qualifiedOnly) continue
      const file = en.file ?? ctx.file
      if (ns !== undefined && this.fileNs[file] !== ns) continue
      const rank = this.rank(file, ctx.file)
      if (rank >= best) continue
      if (!en.done && en.decl) this.finishType(en.name)
      const m = en.members.get(name)
      if (m) { value = { en, value: m.value }; best = rank }
    }
    if (value) { const { en, value: n } = value; this.use(ctx.file, en.file); return { r: 'val', t: en, get: () => n, cv: n, exact: true } }
    if (ns !== undefined) { this.err(loc, `The library ${this.nsRaw.get(ns)} has nothing called "${raw}"`); return this.bad() }
    if (isBuiltin(name)) return { r: 'builtin', name }
    if (LIBS.has(name) || name === this.ownNs) return { r: 'lib', lib: name }
    // NULL: no pointer, no interface. The same as 0
    if (name === 'null') return { r: 'val', t: T.ANYINT, get: () => 0, cv: 0, exact: true }
    // a qualified-only global used without its list name gets a pointed message
    for (const g of this.gvls) if (g.byName.has(name)) { this.err(loc, `"${raw}" lives in ${g.raw}, which is marked qualified_only. Write ${g.raw}.${raw}`); return this.bad() }
    for (const en of this.enums) if (en.members.has(name)) { this.err(loc, `"${raw}" is a value of ${en.raw}, which is marked qualified_only. Write ${en.raw}.${raw}`); return this.bad() }
    this.err(loc, `Unknown name "${raw}".${libraryHint(name) || this.suggest(name, ctx)}`)
    return this.bad()
  }

  /** A member of a structure, given how to get at the structure. */
  private fieldVal(f: Field, g: Getter, ro?: string): Val {
    const key = f.name
    if (f.type.k === 'ref') {
      // a REFERENCE TO member: what is read and written is the variable it was bound to with REF=
      const to = f.type.to, self = this, what = f.raw
      const need = (fr: Frame): Ref => { const r = g(fr)[key]; if (!(r instanceof Ref)) self.fault(`The reference ${what} is not bound to a variable yet. Bind it with REF=`); return r }
      const copy = this.isAggregate(to) ? this.copier(to) : null
      return {
        r: 'val', t: to, exact: true, name: what,
        get: fr => need(fr).v,
        set: copy ? (fr, x) => copy(need(fr).v, x) : (fr, x) => { need(fr).v = x },
        ref: need,
        slot: { get: fr => { const r = g(fr)[key]; return r instanceof Ref ? r : null }, set: (fr, r) => { g(fr)[key] = r } },
        callable: to.k === 'fb',
      }
    }
    const agg = this.isAggregate(f.type) ? this.copier(f.type) : null
    return {
      r: 'val', t: f.type, exact: true,
      get: fr => g(fr)[key],
      set: ro ? undefined : agg ? (fr, x) => agg(g(fr)[key], x) : (fr, x) => { g(fr)[key] = x },
      ro,
      ref: fr => new Ref(g(fr), key, f.type),
      callable: f.type.k === 'fb',
    }
  }

  /** FB_Motor.MAX_SPEED: a CONSTANT of a function block, read through the name of the block. */
  private typeConstant(pou: PouInfo, name: string, loc: Loc): Val | null {
    for (let p: PouInfo | undefined = pou, depth = 0; p && depth < 32; depth++) {
      const vd = p.decl.vars.find(v => v.name === name && v.constant)
      if (vd) {
        if (vd.init?.k !== 'expr') { this.err(loc, `${p.raw}.${vd.raw} has no value that can be read here`); return this.bad() }
        if (this.constBusy.has(vd)) { this.err(loc, `The constant ${vd.raw} depends on itself`); return this.bad() }
        this.constBusy.add(vd)
        const val = this.expr(vd.init.e, { pou: null, call: null, file: p.file, noProbe: true, consts: this.localConsts(p.decl.vars) })
        const t = this.resolveType(vd.type, p.file)
        this.constBusy.delete(vd)
        if (val.cv === undefined || t.k === 'error') { if (t.k !== 'error' && val.t.k !== 'error') this.err(loc, `${p.raw}.${vd.raw} is not a value that is known before the program runs`); return this.bad() }
        const cv = this.coerce(val, t, loc, true)(NOFRAME)
        return { r: 'val', t, get: () => cv, cv, exact: true }
      }
      // the base function block, by its declaration: this may be asked before the blocks are worked out
      const ext: { name: string; ns?: string } | undefined = p.decl.extends
      p = ext ? this.pous.get(this.key(ext.name, p.file, ext.ns)) : undefined
    }
    return null
  }

  private propVal(p: PropInfo, self: Getter, loc: Loc, inside: boolean): Val {
    const c = this
    const name = p.name
    const what = p.raw
    void inside
    const get: Getter = fr => {
      const o = self(fr)
      if (!o) c.fault(`The property ${what} was read through an interface that points at nothing (0)`)
      const pi: PropInfo | undefined = o.$t.props.get(name)
      if (!pi?.get) c.fault(`${o.$t.raw} has no GET for the property ${what}`)
      const l: Obj = {}
      c.invoke(pi!.get!, o, l)
      return l[name]
    }
    const agg = this.clonerIfAggregate(p.type)
    if (p.byRef) {
      // PROPERTY x : REFERENCE TO …: the GET part binds it, reads and writes go through
      const need = (fr: Frame): Ref => { const r = get(fr); if (!(r instanceof Ref)) c.fault(`The property ${what} is a reference that its GET part did not bind. Use ${what} REF= someVariable; there`); return r }
      const copy = this.isAggregate(p.type) ? this.copier(p.type) : null
      const slot = {
        get: (fr: Frame) => { const r = get(fr); return r instanceof Ref ? r : null },
        // obj.Prop REF= x hands the reference to the SET part
        set: (fr: Frame, r: Ref | null) => {
          const o = self(fr)
          if (!o) c.fault(`The property ${what} was written through an interface that points at nothing (0)`)
          const pi: PropInfo | undefined = o.$t.props.get(name)
          if (!pi?.set) c.fault(`${o.$t.raw} has no SET for the property ${what}, so it cannot be bound with REF=`)
          c.invoke(pi!.set!, o, { [name]: r })
        },
      }
      return { r: 'val', t: p.type, name: 'property', get: fr => need(fr).v, ref: need, slot, set: copy ? (fr, x) => copy(need(fr).v, x) : (fr, x) => { need(fr).v = x }, callable: p.type.k === 'fb' }
    }
    const out: Val = { r: 'val', t: p.type, get, name: 'property' }
    if (p.set) {
      out.set = (fr, x) => {
        const o = self(fr)
        if (!o) c.fault(`The property ${what} was written through an interface that points at nothing (0)`)
        const pi: PropInfo | undefined = o.$t.props.get(name)
        if (!pi?.set) c.fault(`${o.$t.raw} has no SET for the property ${what}`)
        c.invoke(pi!.set!, o, { [name]: agg ? agg(x) : x })
      }
    } else out.ro = `The property ${what} has no SET part, so it can only be read`
    if (!p.get) { out.get = () => c.fault(`The property ${what} has no GET part`) ; void loc }
    return out
  }

  private member(e: Extract<Expr, { k: 'member' }>, ctx: Ctx, loc: Loc): Res {
    const o = this.resolve(e.obj, ctx)
    const name = e.name, raw = e.raw
    const nloc = { ...e.nameLoc, file: ctx.file }
    switch (o.r) {
      case 'lib': {
        // Tc2_Standard.TON, Tc2_System.ADSLOGSTR …
        if (o.ns === undefined && isBuiltin(name)) return { r: 'builtin', name }
        // Tc3_EventLogger.GVL.nLangId: the lists of a built-in library have no names of their own here
        if (o.ns === undefined && LIB_LISTS.has(name) && !this.gvlByName.has(this.key(name, ctx.file))) return { r: 'lib' }
        // SysFile.SysTypes.RTS_INVALID_HANDLE: a library named through the one that uses it
        if (o.ns === undefined && LIBS.has(name)) return { r: 'lib', lib: name }
        // IBaseLibrary.TYPE_INT: that library's own enumeration of the type classes can be used without its name
        if (o.lib === 'ibaselibrary') {
          const tc = this.enums.find(en => en.name === 'type_class' && en.file < this.systemFiles)
          const m = tc?.members.get(name)
          if (tc && m) return { r: 'val', t: tc, get: () => m.value, cv: m.value, exact: true }
        }
        return this.resolveName(name, raw, { pou: null, call: null, file: ctx.file, noProbe: true }, nloc, o.ns)
      }
      case 'gvl': {
        const v = o.gvl.byName.get(name)
        if (!v && LIB_LISTS.has(o.gvl.name)) {
          // a project with a list called GVL of its own, and code that means the GVL of a built-in library
          for (const g of this.gvls) { const sv = g.system ? g.byName.get(name) : undefined; if (sv) return this.globalVal(g, sv, ctx) }
        }
        if (!v) { this.err(nloc, `${o.gvl.raw} has no variable "${raw}"`); return this.bad() }
        return this.globalVal(o.gvl, v, ctx)
      }
      case 'type': {
        if (o.t.k === 'enum') {
          const m = o.t.members.get(name)
          if (!m) { this.err(nloc, `${o.t.raw} has no value "${raw}". It has: ${[...o.t.members.values()].map(x => x.raw).slice(0, 10).join(', ')}`); return this.bad() }
          return { r: 'val', t: o.t, get: () => m.value, cv: m.value, exact: true }
        }
        if (o.t.k === 'fb') {
          const c = this.typeConstant(o.t.pou, name, nloc)
          if (c) return c
        }
        this.err(loc, `${typeName(o.t)} is a type. Declare a variable of this type and use that`)
        return this.bad()
      }
      case 'prog': {
        const pou = o.pou
        const v = pou.byName.get(name)
        const inst = () => this.programInstance(pou)
        if (v) return this.varVal(v, inst, ctx)
        const p = pou.props.get(name)
        if (p) return this.propVal(p, inst, nloc, false)
        const m = pou.methods.get(name)
        if (m) return { r: 'method', name, raw: m.raw, sig: m, self: inst, virt: false, fixed: m }
        this.err(nloc, `The program ${pou.raw} has no variable or method "${raw}"`)
        return this.bad()
      }
      case 'super': {
        const base = o.pou
        const m = base.methods.get(name)
        if (m) return { r: 'method', name, raw: m.raw, sig: m, self: fr => fr.self, virt: false, fixed: m }
        const p = base.props.get(name)
        if (p) {
          // SUPER^.Prop uses the base implementation
          const c = this
          const out: Val = { r: 'val', t: p.type, get: fr => { const l: Obj = {}; if (!p.get) c.fault(`The property ${p.raw} has no GET part`); c.invoke(p.get!, fr.self, l); return l[p.name] }, name: 'property' }
          if (p.set) out.set = (fr, x) => c.invoke(p.set!, fr.self, { [p.name]: x })
          return out
        }
        const v = base.byName.get(name)
        if (v) return this.varVal(v, fr => fr.self, ctx)
        this.err(nloc, `The base function block ${base.raw} has no member "${raw}"`)
        return this.bad()
      }
      case 'val': {
        const t = o.t
        const g = o.get
        if (t.k === 'error') return o
        if (t.k === 'struct') {
          const f = t.byName.get(name)
          if (!f) {
            const near = t.fields.map(x => [x.raw, editDistance(x.name, name)] as const).sort((a, b) => a[1] - b[1])[0]
            this.err(nloc, `${t.raw} has no member "${raw}".${near && near[1] <= 2 ? ` Did you mean ${near[0]}?` : ''}`)
            return this.bad()
          }
          return this.fieldVal(f, g, o.ro)
        }
        if (t.k === 'fb') {
          const pou = t.pou
          const v = pou.byName.get(name)
          if (v) {
            const inside = !!ctx.pou && (this.isDerived(ctx.pou, pou) || this.isDerived(pou, ctx.pou))
            let ro: string | undefined
            if (!inside) {
              if (v.section === 'var' || v.section === 'var_stat' || v.section === 'var_inst') ro = `"${raw}" is a local variable of ${pou.raw}. From outside it can only be read. Make it a VAR_INPUT to write it`
              if (v.section === 'var_output') ro = `"${raw}" is an output of ${pou.raw}. Outputs can only be read from outside`
            }
            return this.varVal(v, g, ctx, ro)
          }
          const p = pou.props.get(name)
          if (p) return this.propVal(p, g, nloc, false)
          const m = pou.methods.get(name)
          if (m) {
            const inside = !!ctx.pou && this.isDerived(ctx.pou, m.owner!)
            if (m.access === 'private' && ctx.pou !== m.owner) this.err(nloc, `${m.raw} is a PRIVATE method of ${m.owner!.raw}`)
            else if (m.access === 'protected' && !inside) this.err(nloc, `${m.raw} is a PROTECTED method of ${m.owner!.raw}. It can only be called from ${m.owner!.raw} and function blocks that extend it`)
            return { r: 'method', name, raw: m.raw, sig: m, self: g, virt: true }
          }
          const all = [...pou.allVars.filter(x => x.section !== 'var').map(x => [x.raw, x.name] as const), ...[...pou.methods.values()].map(x => [x.raw, x.name] as const), ...[...pou.props.values()].map(x => [x.raw, x.name] as const)]
          const near = all.map(x => [x[0], editDistance(x[1], name)] as const).sort((a, b) => a[1] - b[1])[0]
          this.err(nloc, `${pou.raw} has no input, output, method or property "${raw}".${near && near[1] <= 2 ? ` Did you mean ${near[0]}?` : ''}`)
          return this.bad()
        }
        if (t.k === 'itf') {
          const m = t.info.methods.get(name)
          if (m) return { r: 'method', name, raw: m.raw, sig: m.callable ?? null, self: g, virt: true }
          const p = t.info.props.get(name)
          if (p) {
            const c = this
            const pt = p.type ?? T.ERROR
            const ptype = pt.k === 'ref' ? pt.to : pt
            const need = (fr: Frame) => { const ob = g(fr); if (!ob) c.fault(`The property ${p.raw} was used through an interface that points at nothing (0). Assign a function block to it first`); return ob }
            // PROPERTY x : REFERENCE TO …: what is read and written is the variable its GET part bound
            if (pt.k === 'ref') return this.propVal({ name, raw: p.raw, type: ptype, byRef: true } as PropInfo, need, nloc, false)
            return {
              r: 'val', t: ptype, name: 'property',
              get: fr => { const ob = need(fr); const pi: PropInfo | undefined = ob.$t.props.get(name); if (!pi?.get) c.fault(`${ob.$t.raw} has no GET for ${p.raw}`); const l: Obj = {}; c.invoke(pi!.get!, ob, l); return l[name] },
              set: p.decl.set ? (fr, x) => { const ob = need(fr); const pi: PropInfo | undefined = ob.$t.props.get(name); if (!pi?.set) c.fault(`${ob.$t.raw} has no SET for ${p.raw}`); c.invoke(pi!.set!, ob, { [name]: x }) } : undefined,
              ro: p.decl.set ? undefined : `The property ${p.raw} has no SET part in ${t.raw}`,
            }
          }
          this.err(nloc, `The interface ${t.raw} has no method or property "${raw}"`)
          return this.bad()
        }
        if (t.k === 'pointer') { this.err(nloc, `This is a pointer. Follow it with ^ first: …^.${raw}`); return this.bad() }
        this.err(nloc, `This is ${typeName(t)}, which has no members, so ".${raw}" does not work here`)
        return this.bad()
      }
      default:
        this.err(loc, `".${raw}" does not work here`)
        return this.bad()
    }
  }

  private bitAccess(e: Extract<Expr, { k: 'bit' }>, ctx: Ctx, loc: Loc): Val {
    const o = this.expr(e.obj, ctx)
    if (o.t.k === 'error') return o
    if (o.t.k !== 'int') { this.err(loc, `.${e.bit} picks one bit of a whole number, but this is ${typeName(o.t)}`); return this.bad() }
    const bits = o.t.bits, bit = e.bit
    if (bit >= bits) { this.err(loc, `${o.t.name} has bits 0 to ${bits - 1}. There is no bit ${bit}`); return this.bad() }
    const g = o.get, s = o.set
    const wrap = wrapFor(o.t)
    if (bit < 31) {
      const mask = 1 << bit
      return {
        r: 'val', t: T.BOOL, exact: true,
        get: fr => (g(fr) & mask) !== 0,
        set: s ? (fr, x) => { const v = g(fr); s(fr, wrap(x ? v | mask : v & ~mask)) } : undefined,
        ro: o.ro,
      }
    }
    const p = 2 ** bit
    return {
      r: 'val', t: T.BOOL, exact: true,
      get: fr => Math.floor(Math.abs(g(fr) < 0 ? g(fr) + 2 ** bits : g(fr)) / p) % 2 === 1,
      set: s ? (fr, x) => {
        let v = g(fr)
        if (v < 0) v += 2 ** bits
        const has = Math.floor(v / p) % 2 === 1
        if (x && !has) v += p
        else if (!x && has) v -= p
        s(fr, wrap(bits === 32 ? v | 0 : v))
      } : undefined,
      ro: o.ro,
    }
  }

  private index(e: Extract<Expr, { k: 'index' }>, ctx: Ctx, loc: Loc): Val {
    const o = this.expr(e.obj, ctx)
    if (o.t.k === 'error') { e.idx.forEach(i => this.expr(i, ctx)); return o }
    const src = this.files[ctx.file]?.text.slice(e.obj.loc.pos, e.obj.loc.end) ?? 'This'
    if (o.t.k === 'string') {
      // sText[i] reads one character code (0-based, as in TwinCAT)
      const ig = this.intExpr(e.idx[0], ctx, 'A string index')
      const g = o.get
      const read = (fr: Frame) => { const s = g(fr) as string, i = ig(fr); return i >= 0 && i < s.length ? s.charCodeAt(i) & 0xff : 0 }
      if (!o.set) return { r: 'val', t: T.BYTE, get: read, ro: o.ro ?? 'This string cannot be changed' }
      // sText[i] := x replaces one character. Writing 0 ends the string there, as the zero byte does in memory.
      const put = o.set, max = (o.t as StringType).len, self = this
      return {
        r: 'val', t: T.BYTE, get: read,
        set: (fr, x) => {
          const s = g(fr) as string, i = ig(fr)
          if (i < 0 || i > max) self.fault(`Character ${i} was written, but ${src} has room for ${max} characters and the byte that ends it`)
          if (i > s.length) return                 // behind the end of the text: nothing to see there
          put(fr, x === 0 ? s.slice(0, i) : (s.slice(0, i) + String.fromCharCode(x & 0xff) + s.slice(i + 1)).slice(0, max))
        },
      }
    }
    if (o.t.k === 'pointer') {
      // p[i] is the i-th value after the one p points to. That only exists when p points into an array.
      if (e.idx.length !== 1) { this.err(loc, `${src} is a pointer, so it takes one index`); return this.bad() }
      const ig = this.intExpr(e.idx[0], ctx, 'An index'), pg = o.get, to = o.t.to, self = this
      const size = Math.max(1, sizeOf(to))
      const at = (fr: Frame): Ref => {
        const p = pg(fr)
        if (p === null || p === undefined) self.fault(`${src} is 0. Give it an address before using ${src}[…]`)
        const i = ig(fr)
        const moved = i === 0 ? p : stepPointer(elementRef(p, to, m => self.fault(m)), i * size, m => self.fault(m))!
        return elementRef(moved, to, m => self.fault(m))
      }
      const agg = this.isAggregate(to) ? this.copier(to) : null
      return { r: 'val', t: to, exact: true, get: fr => at(fr).v, set: agg ? (fr, x) => agg(at(fr).v, x) : (fr, x) => { at(fr).v = x }, ref: at }
    }
    if (o.t.k !== 'array') { this.err(loc, `${src} is ${typeName(o.t)}, not an ARRAY, so it cannot be indexed with [ ]`); return this.bad() }
    const at = o.t as ArrayType
    if (at.open && !o.slot) { this.err(loc, `${src} is an ARRAY[*], which can only be used where it was handed in`); return this.bad() }
    if (e.idx.length !== at.dims.length) {
      this.err(loc, `${src} has ${at.dims.length} dimension${at.dims.length > 1 ? 's' : ''}, but ${e.idx.length} ind${e.idx.length > 1 ? 'ices were' : 'ex was'} given`)
      return this.bad()
    }
    const idx = e.idx.map(i => this.intExpr(i, ctx, 'An array index'))
    if (!at.open) e.idx.forEach((ie, d) => {
      const iv = this.expr(ie, { ...ctx, noProbe: true })
      if (iv.cv !== undefined && (iv.cv < at.dims[d].lo || iv.cv > at.dims[d].hi)) this.err({ ...ie.loc, file: ctx.file }, `Index ${iv.cv} is outside ${src}, which goes from ${at.dims[d].lo} to ${at.dims[d].hi}`)
    })
    const g = o.get, self = this
    let off: (fr: Frame) => number
    if (at.open) {
      // the bounds are those of the array that was handed in
      const slot = o.slot!
      off = fr => {
        const dims = self.openDims(slot.get(fr), src)
        let k = 0
        for (let d = 0; d < dims.length; d++) {
          const i = idx[d](fr)
          if (i < dims[d].lo || i > dims[d].hi) self.fault(`Index ${i} is outside ${dims.length > 1 ? `dimension ${d + 1} of ` : ''}${src}: the array that was handed in goes from ${dims[d].lo} to ${dims[d].hi}`)
          k = k * (dims[d].hi - dims[d].lo + 1) + (i - dims[d].lo)
        }
        return k
      }
    } else if (at.dims.length === 1) {
      const { lo, hi } = at.dims[0], i0 = idx[0]
      off = fr => {
        const i = i0(fr)
        if (i < lo || i > hi) self.fault(`Index ${i} is outside ${src}, which goes from ${lo} to ${hi}. A real PLC would silently overwrite other memory here`)
        return i - lo
      }
    } else {
      const dims = at.dims
      off = fr => {
        let k = 0
        for (let d = 0; d < dims.length; d++) {
          const i = idx[d](fr)
          if (i < dims[d].lo || i > dims[d].hi) self.fault(`Index ${i} is outside dimension ${d + 1} of ${src}, which goes from ${dims[d].lo} to ${dims[d].hi}`)
          k = k * (dims[d].hi - dims[d].lo + 1) + (i - dims[d].lo)
        }
        return k
      }
    }
    const el = at.elem
    const agg = this.isAggregate(el) ? this.copier(el) : null
    return {
      r: 'val', t: el, exact: true,
      get: fr => g(fr)[off(fr)],
      set: o.ro ? undefined : agg ? (fr, x) => agg(g(fr)[off(fr)], x) : (fr, x) => { g(fr)[off(fr)] = x },
      ro: o.ro,
      ref: fr => new Ref(g(fr), off(fr), el),
      callable: el.k === 'fb',
    }
  }

  /** The bounds of the array behind an ARRAY[*] parameter. */
  openDims(r: Ref | null | undefined, what: string): { lo: number; hi: number }[] {
    const t = r?.t
    if (!r || !t || t.k !== 'array') return this.fault(`${what} is an ARRAY[*] that was not given an array in this call`)
    return t.dims
  }

  intExpr(e: Expr, ctx: Ctx, what: string): Getter {
    const v = this.expr(e, ctx)
    if (v.t.k !== 'error' && !isIntLike(v.t)) this.err({ ...e.loc, file: ctx.file }, `${what} must be a whole number, but this is ${typeName(v.t)}`)
    return v.get
  }

  // ───────── operators ─────────
  private unary(e: Extract<Expr, { k: 'un' }>, ctx: Ctx, loc: Loc): Val {
    const v = this.expr(e.e, ctx)
    const t = v.t, g = v.get
    if (t.k === 'error') return v
    if (e.op === 'not') {
      if (t.k === 'bool') return this.fold({ r: 'val', t: T.BOOL, get: fr => !g(fr), exact: true }, v.cv !== undefined ? !v.cv : undefined)
      if (t.k === 'int') {
        const w = wrapFor(t)
        if (t.bits === 64) return { r: 'val', t, get: fr => Number(BigInt.asUintN(64, ~BigInt(g(fr)))), exact: true }
        return this.fold({ r: 'val', t, get: fr => w(~g(fr)), exact: true }, v.cv !== undefined ? w(~v.cv) : undefined)
      }
      if (t.k === 'anyint') return this.fold({ r: 'val', t: T.ANYINT, get: fr => ~g(fr) }, v.cv !== undefined ? ~v.cv : undefined)
      this.err(loc, `NOT works on BOOL and on whole numbers, but this is ${typeName(t)}`)
      return this.bad()
    }
    // minus
    if (t.k === 'anyint' || t.k === 'anyreal') return this.fold({ r: 'val', t, get: fr => -g(fr) }, v.cv !== undefined ? -v.cv : undefined)
    if (t.k === 'int') { const w = evalWrap(t); return this.fold({ r: 'val', t, get: fr => w(-g(fr)) }, v.cv !== undefined ? w(-v.cv) : undefined) }
    if (t.k === 'enum') { return { r: 'val', t: t.base, get: fr => -g(fr) } }
    if (t.k === 'real') return this.fold({ r: 'val', t, get: fr => -g(fr), exact: true }, v.cv !== undefined ? -v.cv : undefined)
    if (t.k === 'time') return { r: 'val', t, get: fr => -g(fr) }
    this.err(loc, `A minus sign needs a number, but this is ${typeName(t)}`)
    return this.bad()
  }

  private fold(v: Val, cv: any): Val {
    if (cv !== undefined) { v.cv = cv; v.get = () => cv }
    return v
  }

  /** The type two numbers are brought to before + - * / and comparisons. */
  commonNum(a: Type, b: Type, av?: any, bv?: any): Type | null {
    if (a.k === 'enum') a = a.base
    if (b.k === 'enum') b = b.base
    if (a.k === 'anyint' && b.k === 'anyint') return T.ANYINT
    if ((a.k === 'anyint' || a.k === 'anyreal') && (b.k === 'anyint' || b.k === 'anyreal')) return T.ANYREAL
    if (a.k === 'anyint' && b.k === 'int') return this.fitLiteral(b, av)
    if (b.k === 'anyint' && a.k === 'int') return this.fitLiteral(a, bv)
    if (a.k === 'anyint' && b.k === 'real') return b
    if (b.k === 'anyint' && a.k === 'real') return a
    if (a.k === 'anyreal' && b.k === 'real') return b
    if (b.k === 'anyreal' && a.k === 'real') return a
    if (a.k === 'anyreal' && b.k === 'int') return T.LREAL
    if (b.k === 'anyreal' && a.k === 'int') return T.LREAL
    if (a.k === 'real' && b.k === 'real') return a.bits >= b.bits ? a : b
    if (a.k === 'real' && b.k === 'int') return a.bits === 32 && b.bits <= 16 ? T.REAL : T.LREAL
    if (b.k === 'real' && a.k === 'int') return b.bits === 32 && a.bits <= 16 ? T.REAL : T.LREAL
    if (a.k === 'int' && b.k === 'int') {
      if (a.name === b.name) return a
      if (a.signed === b.signed) {
        const big = a.bits >= b.bits ? a : b
        return intTypeFor(big.bits, big.signed, a.bitstr && b.bitstr)
      }
      const s = a.signed ? a : b, u = a.signed ? b : a
      if (u.bits < s.bits) return intTypeFor(s.bits, true)
      return intTypeFor(Math.min(64, u.bits * 2), true)
    }
    return null
  }
  private fitLiteral(t: IntType, v: any): Type {
    if (typeof v !== 'number') return t
    const [lo, hi] = intRange(t)
    if (v >= lo && v <= hi) return t
    for (const c of [T.DINT, T.UDINT, T.LINT, T.ULINT]) { const [l, h] = intRange(c); if (v >= l && v <= h && c.bits >= t.bits) return c }
    return T.LINT
  }

  /** Bring an operand to the common type for evaluation (no warnings: this is not a store). */
  private toCommon(v: Val, t: Type): Getter {
    if (t.k === 'real' && t.bits === 32 && !(v.t.k === 'real' && v.t.bits === 32)) { const g = v.get; if (v.cv !== undefined) { const c = Math.fround(v.cv); return () => c } return fr => Math.fround(g(fr)) }
    return v.get
  }

  private binary(e: Extract<Expr, { k: 'bin' }>, ctx: Ctx, loc: Loc): Val {
    const op = e.op
    const l = this.expr(e.l, ctx), r = this.expr(e.r, ctx)
    if (l.t.k === 'error' || r.t.k === 'error') return this.bad()
    const lt = l.t, rt = r.t
    const both = l.cv !== undefined && r.cv !== undefined
    const mismatch = (hint = ''): Val => {
      this.err(loc, `${op.toUpperCase()} does not work between ${typeName(lt)} and ${typeName(rt)}.${hint}`)
      return this.bad()
    }
    // a pointer moved by a number of bytes, as in TwinCAT. It has to stay inside an array.
    if ((op === '+' || op === '-') && lt.k === 'pointer' && (rt.k === 'int' || rt.k === 'anyint')) {
      const pg = l.get, ng = r.get, sign = op === '+' ? 1 : -1, self = this
      return { r: 'val', t: lt, exact: true, get: fr => stepPointer(pg(fr), sign * ng(fr), m => self.fault(m)) }
    }
    if (op === '+' && rt.k === 'pointer' && (lt.k === 'int' || lt.k === 'anyint')) {
      const pg = r.get, ng = l.get, self = this
      return { r: 'val', t: rt, exact: true, get: fr => stepPointer(pg(fr), ng(fr), m => self.fault(m)) }
    }

    // ── logic ──
    if (op === 'and' || op === 'or' || op === 'xor' || op === 'and_then' || op === 'or_else') {
      if (lt.k === 'bool' && rt.k === 'bool') {
        const a = l.get, b = r.get
        let get: Getter
        if (op === 'and') get = fr => { const x = a(fr), y = b(fr); return x && y }
        else if (op === 'or') get = fr => { const x = a(fr), y = b(fr); return x || y }
        else if (op === 'xor') get = fr => a(fr) !== b(fr)
        else if (op === 'and_then') get = fr => a(fr) && b(fr)
        else get = fr => a(fr) || b(fr)
        return this.fold({ r: 'val', t: T.BOOL, get, exact: true }, both ? get(NOFRAME) : undefined)
      }
      if (isIntLike(lt) && isIntLike(rt) && (op === 'and' || op === 'or' || op === 'xor')) {
        const ct = this.commonNum(lt, rt, l.cv, r.cv)
        if (!ct || (ct.k !== 'int' && ct.k !== 'anyint')) return mismatch()
        const a = l.get, b = r.get
        let get: Getter
        if (ct.k === 'int' && ct.bits === 64) {
          const f = op === 'and' ? (x: bigint, y: bigint) => x & y : op === 'or' ? (x: bigint, y: bigint) => x | y : (x: bigint, y: bigint) => x ^ y
          const w = ct.signed ? (x: bigint) => Number(BigInt.asIntN(64, x)) : (x: bigint) => Number(BigInt.asUintN(64, x))
          get = fr => w(f(BigInt(a(fr)), BigInt(b(fr))))
        } else {
          const uns = ct.k === 'int' && !ct.signed && ct.bits === 32
          if (op === 'and') get = uns ? fr => (a(fr) & b(fr)) >>> 0 : fr => a(fr) & b(fr)
          else if (op === 'or') get = uns ? fr => (a(fr) | b(fr)) >>> 0 : fr => a(fr) | b(fr)
          else get = uns ? fr => (a(fr) ^ b(fr)) >>> 0 : fr => a(fr) ^ b(fr)
        }
        return this.fold({ r: 'val', t: ct, get }, both ? get(NOFRAME) : undefined)
      }
      if (lt.k === 'bool' || rt.k === 'bool') return mismatch(' Both sides must be BOOL. Compare the number with something first')
      return mismatch()
    }

    // ── comparison ──
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      let a = l.get, b = r.get
      const eq = op === '=' || op === '<>'
      if (isNum(lt) && isNum(rt)) {
        const ct = this.commonNum(lt, rt, l.cv, r.cv)
        if (!ct) return mismatch()
        a = this.toCommon(l, ct); b = this.toCommon(r, ct)
      } else if (lt.k === 'bool' && rt.k === 'bool') { /* fine */ }
      else if (lt.k === 'string' && rt.k === 'string') {
        if (lt.wide !== rt.wide) return mismatch()
      } else if (lt.k === 'time' && rt.k === 'time') {
        if (lt.name !== rt.name) return mismatch(` Convert one side with ${rt.name}_TO_${lt.name}(…)`)
      } else if (lt.k === 'time' && rt.k === 'anyint' && r.cv === 0) { /* t = 0 */ }
      else if (rt.k === 'time' && lt.k === 'anyint' && l.cv === 0) { /* 0 = t */ }
      else if ((lt.k === 'pointer' || lt.k === 'itf') && (rt.k === 'pointer' || rt.k === 'itf' || (rt.k === 'anyint' && r.cv === 0)) && eq) {
        const pa = a, pb = rt.k === 'anyint' ? () => null : b
        const same = (x: any, y: any) => x === y || (x instanceof Ref && y instanceof Ref && x.same(y)) || (!x && !y)
        return { r: 'val', t: T.BOOL, exact: true, get: op === '=' ? fr => same(pa(fr), pb(fr)) : fr => !same(pa(fr), pb(fr)) }
      } else if ((rt.k === 'pointer' || rt.k === 'itf') && lt.k === 'anyint' && l.cv === 0 && eq) {
        const pb = b
        return { r: 'val', t: T.BOOL, exact: true, get: op === '=' ? fr => !pb(fr) : fr => !!pb(fr) }
      } else if (lt.k === 'struct' || rt.k === 'struct' || lt.k === 'array' || rt.k === 'array' || lt.k === 'fb' || rt.k === 'fb') {
        return mismatch(' Structs, arrays and function blocks cannot be compared as a whole. Compare their members')
      } else if (lt.k === 'bool' || rt.k === 'bool') {
        return mismatch(' A BOOL can only be compared with TRUE, FALSE or another BOOL')
      } else return mismatch()
      let get: Getter
      switch (op) {
        case '=': get = fr => a(fr) === b(fr); break
        case '<>': get = fr => a(fr) !== b(fr); break
        case '<': get = fr => a(fr) < b(fr); break
        case '>': get = fr => a(fr) > b(fr); break
        case '<=': get = fr => a(fr) <= b(fr); break
        default: get = fr => a(fr) >= b(fr)
      }
      return this.fold({ r: 'val', t: T.BOOL, get, exact: true }, both ? get(NOFRAME) : undefined)
    }

    // ── arithmetic ──
    if (lt.k === 'string' || rt.k === 'string') {
      return mismatch(op === '+' ? ' Join strings with CONCAT(a, b)' : '')
    }
    if (lt.k === 'time' || rt.k === 'time') return this.timeArith(op, l, r, loc, mismatch)
    if (lt.k === 'bool' || rt.k === 'bool') return mismatch(' A BOOL is not a number. Use BOOL_TO_INT(…) if you want 0 or 1')
    if (!isNum(lt) || !isNum(rt)) return mismatch()
    let ct = this.commonNum(lt, rt, l.cv, r.cv)
    if (!ct) return mismatch()
    if (op === '**') ct = ct.k === 'real' && ct.bits === 32 ? T.REAL : ct.k === 'anyint' || ct.k === 'anyreal' ? T.ANYREAL : T.LREAL
    const a = this.toCommon(l, ct), b = this.toCommon(r, ct)
    const self = this
    let get: Getter
    if (ct.k === 'real' || ct.k === 'anyreal') {
      const f32 = ct.k === 'real' && ct.bits === 32
      switch (op) {
        case '+': get = f32 ? fr => Math.fround(a(fr) + b(fr)) : fr => a(fr) + b(fr); break
        case '-': get = f32 ? fr => Math.fround(a(fr) - b(fr)) : fr => a(fr) - b(fr); break
        case '*': get = f32 ? fr => Math.fround(a(fr) * b(fr)) : fr => a(fr) * b(fr); break
        case '/': get = f32 ? fr => Math.fround(a(fr) / b(fr)) : fr => a(fr) / b(fr); break
        case '**': get = f32 ? fr => Math.fround(Math.pow(a(fr), b(fr))) : fr => Math.pow(a(fr), b(fr)); break
        case 'mod': return mismatch(' MOD only works on whole numbers')
        default: return mismatch()
      }
      return this.fold({ r: 'val', t: ct, get, exact: true }, both ? get(NOFRAME) : undefined)
    }
    // integers
    const it = ct as IntType | { k: 'anyint' }
    const w: (v: number) => number = it.k === 'int' ? evalWrap(it) : v => v
    const i32 = it.k === 'int' && it.bits < 64
    const u32 = it.k === 'int' && it.bits === 32 && !it.signed
    switch (op) {
      case '+': get = fr => w(a(fr) + b(fr)); break
      case '-': get = fr => w(a(fr) - b(fr)); break
      case '*': get = i32 ? (u32 ? fr => Math.imul(a(fr), b(fr)) >>> 0 : fr => Math.imul(a(fr), b(fr))) : fr => w(a(fr) * b(fr)); break
      case '/':
        get = fr => {
          const d = b(fr)
          if (d === 0) self.fault('Division by zero. On a real PLC this stops the program with an exception. Check the divisor before dividing')
          return w(Math.trunc(a(fr) / d))
        }
        break
      case 'mod':
        get = fr => {
          const d = b(fr)
          if (d === 0) return 0 // IEC: x MOD 0 = 0
          return w(a(fr) % d)
        }
        break
      default: return mismatch()
    }
    if (both) {
      if ((op === '/' ) && r.cv === 0) { this.err(loc, 'Division by zero'); return this.bad() }
      return this.fold({ r: 'val', t: ct, get }, get(NOFRAME))
    }
    return { r: 'val', t: ct, get }
  }

  private timeArith(op: string, l: Val, r: Val, loc: Loc, mismatch: (h?: string) => Val): Val {
    const lt = l.t, rt = r.t
    const a = l.get, b = r.get
    const both = l.cv !== undefined && r.cv !== undefined
    void loc
    if (lt.k === 'time' && rt.k === 'time') {
      const cal = (n: string) => n === 'DT' || n === 'DATE' || n === 'TOD'
      // DT, DATE and TOD move by a TIME; the difference of two of them is a TIME
      if ((op === '+' || op === '-') && cal(lt.name) && rt.name === 'TIME') {
        const sign = op === '+' ? 1 : -1
        const get: Getter = lt.name === 'TOD' ? fr => (a(fr) + sign * b(fr)) >>> 0 : fr => (a(fr) + sign * Math.trunc(b(fr) / 1000)) >>> 0
        return { r: 'val', t: lt, get, exact: true }
      }
      if (op === '+' && lt.name === 'TIME' && cal(rt.name)) {
        const get: Getter = rt.name === 'TOD' ? fr => (a(fr) + b(fr)) >>> 0 : fr => (Math.trunc(a(fr) / 1000) + b(fr)) >>> 0
        return { r: 'val', t: rt, get, exact: true }
      }
      if (op === '-' && lt.name === rt.name && cal(lt.name)) {
        const get: Getter = lt.name === 'TOD' ? fr => (a(fr) - b(fr)) >>> 0 : fr => ((a(fr) - b(fr)) * 1000) >>> 0
        return { r: 'val', t: T.TIME, get, exact: true }
      }
      if (lt.name !== rt.name) return mismatch(` Convert one side with ${rt.name}_TO_${lt.name}(…)`)
      const w = wrapFor(lt)
      if (op === '+') { const get: Getter = fr => w(a(fr) + b(fr)); return this.fold({ r: 'val', t: lt, get, exact: true }, both ? get(NOFRAME) : undefined) }
      if (op === '-') { const get: Getter = fr => w(a(fr) - b(fr)); return this.fold({ r: 'val', t: lt, get, exact: true }, both ? get(NOFRAME) : undefined) }
      if (op === '/') { return { r: 'val', t: T.UDINT, get: fr => { const d = b(fr); if (d === 0) this.fault('Division by zero'); return Math.trunc(a(fr) / d) } } }
      return mismatch(op === '*' ? ' Multiply a time by a number, not by another time' : '')
    }
    const tv = lt.k === 'time' ? l : r, nv = lt.k === 'time' ? r : l
    const tt = tv.t as TimeType
    if (!isNum(nv.t)) return mismatch()
    const w = wrapFor(tt)
    const tg = tv.get, ng = nv.get
    if (op === '*') { const get: Getter = fr => w(Math.round(tg(fr) * ng(fr))); return this.fold({ r: 'val', t: tt, get, exact: true }, both ? get(NOFRAME) : undefined) }
    if (op === '/' && lt.k === 'time') {
      const get: Getter = fr => { const d = ng(fr); if (d === 0) this.fault('Division by zero'); return w(Math.trunc(tg(fr) / d)) }
      return { r: 'val', t: tt, get, exact: true }
    }
    return mismatch(op === '+' || op === '-' ? ` Write the number as a time, for example T#100ms` : '')
  }

  // ───────── calls ─────────
  private call(e: Extract<Expr, { k: 'call' }>, ctx: Ctx, loc: Loc): Res {
    // TIME() and LTIME() read the PLC clock; the same words are also type names
    if (e.fn.k === 'name' && (e.fn.name === 'time' || e.fn.name === 'ltime')) return compileBuiltin(this, e.fn.name, e.args, ctx, loc)
    // Inside F, the name F is the return value; F(…) with brackets is a recursive call
    if (e.fn.k === 'name' && ctx.call && e.fn.name === ctx.call.retKey) {
      if (ctx.call.kind === 'function') return this.callFunction(ctx.call, e.args, ctx, loc)
      if (ctx.call.kind === 'method' && ctx.pou) {
        const m = ctx.pou.methods.get(e.fn.name)
        if (m) return this.callMethod({ r: 'method', name: m.name, raw: m.raw, sig: m, self: fr => fr.self, virt: true }, e.args, ctx, loc)
      }
    }
    const f = this.resolve(e.fn, ctx, true)
    switch (f.r) {
      case 'builtin': return compileBuiltin(this, f.name, e.args, ctx, loc)
      case 'func': return this.callFunction(f.fn, e.args, ctx, loc)
      case 'method': return this.callMethod(f, e.args, ctx, loc)
      case 'prog': {
        const pou = f.pou
        return this.callFb(pou, () => this.programInstance(pou), e.args, ctx, loc)
      }
      case 'super': {
        const base = f.pou
        // SUPER^(bStart := TRUE): the inputs are those of this same instance
        const bound = e.args.length ? this.bindArgs(base.raw, this.params(base.allVars), e.args, ctx, loc, { named: true, fresh: false }) : null
        const before = bound?.before ?? [], after = bound?.after ?? []
        const R = this.R
        return {
          r: 'val', t: T.VOID,
          get: fr => {
            for (const b of before) b(fr, fr.self)
            if (++R.depth > MAX_DEPTH) this.fault('Too many nested calls')
            base.body!(fr)
            R.depth--
            for (const a of after) a(fr, fr.self)
          },
        }
      }
      case 'val': {
        if (f.t.k === 'error') { for (const a of e.args) if (a.value) this.expr(a.value, ctx); return f }
        if (f.t.k === 'fb') return this.callFb(f.t.pou, f.get, e.args, ctx, loc)
        const src = this.files[ctx.file]?.text.slice(e.fn.loc.pos, e.fn.loc.end) ?? 'This'
        if (f.t.k === 'array' && e.args.length) this.err(loc, `${src} is an array. Use square brackets for the index: ${src}[…]`)
        else this.err(loc, `${src} is ${typeName(f.t)}, not a function or function block, so it cannot be called`)
        return this.bad()
      }
      case 'type':
        if (f.t.k === 'fb') this.err(loc, `${f.t.raw} is a function block type. Declare an instance in VAR (for example fb : ${f.t.raw};) and call that`)
        else this.err(loc, `${typeName(f.t)} is a type and cannot be called. To convert use TO_${typeName(f.t)}(…)`)
        return this.bad()
      default:
        this.err(loc, 'This cannot be called')
        return this.bad()
    }
  }

  /**
   * Compile the arguments of a call against a signature.
   * Returns functions that write inputs into `dst` and read outputs back.
   */
  /** Inputs, in-outs and outputs in the order they were declared. */
  params(vars: VarInfo[]): VarInfo[] {
    return vars.filter(v => (v.section === 'var_input' || v.section === 'var_in_out' || v.section === 'var_output') && v.key === v.name)
  }

  private bindArgs(what: string, all: VarInfo[], args: Arg[], ctx: Ctx, loc: Loc, opts: { named: boolean; fresh: boolean }) {
    const before: ((fr: Frame, dst: Obj) => void)[] = []
    const after: ((fr: Frame, dst: Obj) => void)[] = []
    const inputs = all.filter(v => v.section === 'var_input')
    const inouts = all.filter(v => v.section === 'var_in_out')
    // values without a name fill inputs and in-outs in declaration order; outputs always need =>
    const byPosition = all.filter(v => v.section !== 'var_output')
    const positional = all
    const seen = new Set<string>()
    let pos = 0
    for (const a of args) {
      const aloc = { ...a.loc, file: ctx.file }
      let p: VarInfo | undefined
      if (a.name) {
        p = positional.find(x => x.name === a.name)
        if (!p) {
          const near = positional.map(x => [x.raw, editDistance(x.name, a.name!)] as const).sort((x, y) => x[1] - y[1])[0]
          this.err(aloc, `${what} has no input or output "${a.name}".${near && near[1] <= 2 ? ` Did you mean ${near[0]}?` : positional.length ? ` It has: ${positional.map(x => x.raw).slice(0, 8).join(', ')}` : ''}`)
          if (a.value) this.expr(a.value, ctx)
          continue
        }
      } else {
        if (opts.named) {
          this.err(aloc, `Name the inputs when you call a function block: ${what}(${(inputs[pos] ?? inputs[0])?.raw ?? 'IN'} := …)`)
          if (a.value) this.expr(a.value, ctx)
          pos++
          continue
        }
        while (byPosition[pos] && seen.has(byPosition[pos].name)) pos++      // one already given by name is passed over
        p = byPosition[pos++]
        if (!p) { this.err(aloc, `${what} takes ${byPosition.length} value${byPosition.length === 1 ? '' : 's'}, but more were given`); if (a.value) this.expr(a.value, ctx); continue }
      }
      if (seen.has(p.name)) {
        if (a.out && !a.value) continue          // "nErrId => " a second time, with nothing after it, is ignored as in TwinCAT
        this.warn(aloc, `"${p.raw}" is given twice in this call. The last one counts`)
      }
      seen.add(p.name)
      const key = p.key
      if (p.section === 'var_output') {
        if (!a.out && a.name) { this.err(aloc, `"${p.raw}" is an output. Read it with ${p.raw} => yourVariable`); if (a.value) this.expr(a.value, ctx); continue }
        if (!a.value) continue
        const target = this.expr(a.value, ctx, true)
        if (target.t.k === 'error') continue
        if (!target.set) { this.err({ ...a.value.loc, file: ctx.file }, target.ro ?? 'The output must go into a variable that can be written'); continue }
        // type check only: the value itself is converted by storeConv below
        this.coerce({ r: 'val', t: p.type, get: () => 0, exact: true }, target.t, aloc)
        const set = target.set
        const conv = this.storeConv(p.type, target.t)
        after.push((fr, dst) => { set(fr, conv(dst[key])) })
        continue
      }
      if (a.out) { this.err(aloc, `"${p.raw}" is an input. Give it a value with ${p.raw} := …`); if (a.value) this.expr(a.value, ctx); continue }
      if (!a.value) continue
      if (p.byRef) {
        const v = this.expr(a.value, ctx, true)
        if (v.t.k === 'error') continue
        if (!v.ref && p.constant) {
          // a VAR_IN_OUT CONSTANT also takes a value: it gets a place of its own for the call
          if (!this.assignable(v.t, p.type) && !(v.t.k === 'string' && p.type.k === 'string')) this.err({ ...a.value.loc, file: ctx.file }, `"${p.raw}" needs a value of type ${typeName(p.type)}, but this is ${typeName(v.t)}`)
          const get = v.get, t = v.t
          before.push((fr, dst) => { dst[key] = new Ref({ v: get(fr) }, 'v', t) })
          continue
        }
        if (!v.ref) { this.err({ ...a.value.loc, file: ctx.file }, `"${p.raw}" is a VAR_IN_OUT or reference. It needs a variable, not a value or an expression`); continue }
        if (!v.set && v.ro && p.section === 'var_in_out' && !p.constant && !/ is an output of /.test(v.ro)) {
          if (/ is a local variable of /.test(v.ro)) this.warn({ ...a.value.loc, file: ctx.file }, `"${p.raw}" is a VAR_IN_OUT, so what is called can change ${v.ro.replace(/\. From outside.*$/, '')}`)
          else this.err({ ...a.value.loc, file: ctx.file }, `"${p.raw}" is a VAR_IN_OUT, so the variable given to it must be writable. ${v.ro}`)
        }
        if (!this.bindable(v.t, p.type) && !(v.t.k === 'string' && p.type.k === 'string')) {
          // a whole number of the same size but the other sign: the same bytes, read differently. Beckhoff's own samples do it
          if (v.t.k === 'int' && p.type.k === 'int' && v.t.bits === p.type.bits) this.warn({ ...a.value.loc, file: ctx.file }, `"${p.raw}" is ${typeName(p.type)} and is given a variable of type ${typeName(v.t)}. Both have ${v.t.bits} bits, so it works, but a value outside the range they share reads differently on each side`)
          else this.err({ ...a.value.loc, file: ctx.file }, `"${p.raw}" needs a variable of type ${typeName(p.type)}, but this is ${typeName(v.t)}`)
        }
        const ref = v.ref
        before.push((fr, dst) => { dst[key] = ref(fr) })
        continue
      }
      const g = this.coerce(this.expr(a.value, ctx), p.type, { ...a.value.loc, file: ctx.file })
      if (this.isAggregate(p.type)) {
        if (opts.fresh) { const clone = this.cloner(p.type); before.push((fr, dst) => { dst[key] = clone(g(fr)) }) }
        else { const copy = this.copier(p.type); before.push((fr, dst) => { copy(dst[key], g(fr)) }) }
      } else before.push((fr, dst) => { dst[key] = g(fr) })
    }
    for (const p of inouts) {
      if (!seen.has(p.name) && p.section === 'var_in_out') this.err(loc, `${what} needs a variable for its VAR_IN_OUT "${p.raw}"`)
    }
    return { before, after, seen }
  }

  /** Conversion applied when an output value is copied into the caller's variable. */
  private storeConv(from: Type, to: Type): (v: any) => any {
    if (to.k === 'int' && (from.k === 'int' || from.k === 'enum' || from.k === 'time')) return wrapFor(to)
    if (to.k === 'real' && to.bits === 32) return Math.fround
    if (to.k === 'string' && from.k === 'string') { const n = to.len; return v => (v.length > n ? v.slice(0, n) : v) }
    return v => v
  }

  private callFb(pou: PouInfo, inst: Getter, args: Arg[], ctx: Ctx, loc: Loc): Val {
    const R = this.R
    const { before, after } = this.bindArgs(pou.raw, this.params(pou.allVars), args, ctx, loc, { named: true, fresh: false })
    const self = this
    const nb = before.length, na = after.length
    const temps = pou.bodyCallable?.temps ?? []
    const hasTemps = temps.length > 0
    const label = pou.raw
    return {
      r: 'val', t: T.VOID,
      get: fr => {
        const o = inst(fr)
        if (!o) self.fault(`${label} was called through a pointer or interface that points at nothing`)
        for (let i = 0; i < nb; i++) before[i](fr, o)
        if (++R.depth > MAX_DEPTH) self.fault(`More than ${MAX_DEPTH} calls are nested inside each other. ${label} probably calls itself without an end`)
        const body: StmtFn | null = o.$t.body
        const nf: Frame = { self: o, loc: hasTemps ? {} : EMPTY }
        if (hasTemps) for (const v of temps) nf.loc[v.key] = v.init!(nf)
        const savePou = R.pou
        R.pou = o.$t.raw
        if (body) body(nf)
        R.pou = savePou
        R.depth--
        for (let i = 0; i < na; i++) after[i](fr, o)
      },
    }
  }

  private callFunction(fn: Callable, args: Arg[], ctx: Ctx, loc: Loc): Val {
    const { before, after } = this.bindArgs(fn.raw, this.params(fn.vars), args, ctx, loc, { named: false, fresh: true })
    const given = args.filter(a => !a.out).length
    if (given < fn.inputs.length && !args.some(a => a.name)) {
      const missing = fn.inputs.slice(given).filter(i => !i.decl.init)
      if (missing.length) this.err(loc, `${fn.raw} needs ${fn.inputs.length} value${fn.inputs.length === 1 ? '' : 's'} (${fn.inputs.map(i => i.raw).join(', ')}), but ${given} ${given === 1 ? 'was' : 'were'} given`)
    }
    const self = this
    const nb = before.length, na = after.length
    const retKey = fn.retKey
    const run: Getter = fr => {
      const l: Obj = {}
      for (let i = 0; i < nb; i++) before[i](fr, l)
      self.invoke(fn, EMPTY, l)
      for (let i = 0; i < na; i++) after[i](fr, l)
      return l[retKey]
    }
    if (fn.retByRef) return this.refResult(fn.retType, run, fn.raw)
    return { r: 'val', t: fn.retType, exact: true, get: run }
  }

  callMethod(m: Extract<Res, { r: 'method' }>, args: Arg[], ctx: Ctx, loc: Loc): Val {
    const sig = m.sig
    if (!sig) { for (const a of args) if (a.value) this.expr(a.value, ctx); return this.bad() }
    // An action has no parameters of its own: arguments set the inputs of its function block
    const isAction = sig.kind === 'action' && !!sig.owner
    const { before, after } = isAction
      ? this.bindArgs(sig.owner!.raw, this.params(sig.owner!.allVars), args, ctx, loc, { named: true, fresh: false })
      : this.bindArgs(sig.raw, this.params(sig.vars), args, ctx, loc, { named: false, fresh: true })
    const self = this
    const nb = before.length, na = after.length
    const name = m.name, getSelf = m.self, fixed = m.fixed, virt = m.virt
    const retKey = sig.retKey
    const run: Getter = fr => {
      const o = getSelf(fr)
      if (!o) self.fault(`${sig.raw} was called through an interface or pointer that points at nothing (0). Assign a function block to it first`)
      let target: Callable | undefined = fixed
      if (virt || !target) target = o.$t.methods.get(name)
      if (!target) self.fault(`${o.$t.raw} has no method ${sig.raw}`)
      const l: Obj = {}
      if (isAction) { for (let i = 0; i < nb; i++) before[i](fr, o) } else for (let i = 0; i < nb; i++) before[i](fr, l)
      self.invoke(target!, o, l)
      if (isAction) { for (let i = 0; i < na; i++) after[i](fr, o) } else for (let i = 0; i < na; i++) after[i](fr, l)
      return l[retKey]
    }
    if (sig.retByRef && !isAction) return this.refResult(sig.retType, run, sig.raw)
    return { r: 'val', t: isAction ? T.VOID : sig.retType, exact: true, get: run }
  }

  /** The value of a call that returns REFERENCE TO: readable, writable and bindable. */
  private refResult(t: Type, run: Getter, what: string): Val {
    const self = this
    const need = (fr: Frame): Ref => { const r = run(fr); if (!(r instanceof Ref)) self.fault(`${what} returned a reference that is not bound to a variable`); return r }
    const agg = this.isAggregate(t) ? this.copier(t) : null
    // r REF= Find(…) and __ISVALIDREF(Find(…)) take what came back as it is: a call may return no reference
    const slot = { get: (fr: Frame) => { const r = run(fr); return r instanceof Ref ? r : null }, set: () => { self.fault(`${what} gives a reference back. It cannot be bound to something else with REF=`) } }
    return { r: 'val', t, exact: true, get: fr => need(fr).v, ref: need, slot, set: agg ? (fr, x) => agg(need(fr).v, x) : (fr, x) => { need(fr).v = x }, callable: t.k === 'fb' }
  }
}

export type { RealType, StringType, FbType, StructType, EnumType, ArrayType, IntType }
