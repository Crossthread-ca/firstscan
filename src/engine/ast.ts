// Syntax tree for the TwinCAT 3 flavour of Structured Text.

export interface Loc { file: number; pos: number; end: number; line: number; col: number }

// ───────── types as written in source ─────────
export type TypeRef =
  | { k: 'name'; name: string; raw: string; strLen?: Expr; /** What stood before the last dot: TcoCore in TcoCore.TcoTask. */ ns?: string; /** The lower limit of a subrange: 1 in UINT(1..10). */ lo?: Expr; loc: Loc }
  | { k: 'array'; dims: { lo: Expr; hi: Expr }[]; /** ARRAY[*]: how many dimensions, their bounds left open. */ open?: number; elem: TypeRef; loc: Loc }
  | { k: 'pointer'; to: TypeRef; loc: Loc }
  | { k: 'reference'; to: TypeRef; loc: Loc }
  | { k: 'enum'; members: EnumMember[]; base?: TypeRef; loc: Loc }

export interface EnumMember { name: string; raw: string; value?: Expr; loc: Loc; comment?: string }

// ───────── expressions ─────────
export type Expr =
  | { k: 'lit'; ty: string; value: any; loc: Loc }               // ty: anyint|anyreal|bool|int…|time|ltime|string|wstring|date|tod|dt
  | { k: 'name'; name: string; raw: string; loc: Loc }
  | { k: 'member'; obj: Expr; name: string; raw: string; loc: Loc; nameLoc: Loc }
  | { k: 'bit'; obj: Expr; bit: number; loc: Loc }
  | { k: 'index'; obj: Expr; idx: Expr[]; loc: Loc }
  | { k: 'deref'; obj: Expr; loc: Loc }
  | { k: 'call'; fn: Expr; args: Arg[]; loc: Loc }
  | { k: 'un'; op: '-' | 'not' | '+'; e: Expr; loc: Loc }
  | { k: 'bin'; op: string; l: Expr; r: Expr; loc: Loc }
  | { k: 'this'; loc: Loc }
  | { k: 'super'; loc: Loc }

export interface Arg { name?: string; value?: Expr; out?: boolean; loc: Loc }

// Initial values: a plain expression, an array list or a struct / FB list.
export type Init =
  | { k: 'expr'; e: Expr; loc: Loc }
  | { k: 'array'; items: { count?: Expr; value: Init }[]; loc: Loc }
  | { k: 'struct'; fields: { name: string; value: Init; loc: Loc }[]; loc: Loc }

// ───────── statements ─────────
export type Stmt =
  | { k: 'assign'; op: ':=' | 's=' | 'r=' | 'ref='; target: Expr; value: Expr; loc: Loc }
  | { k: 'expr'; e: Expr; loc: Loc }
  | { k: 'if'; branches: { cond: Expr; body: Stmt[] }[]; else?: Stmt[]; loc: Loc }
  | { k: 'case'; sel: Expr; arms: { labels: CaseLabel[]; body: Stmt[] }[]; else?: Stmt[]; loc: Loc }
  | { k: 'for'; v: Expr; from: Expr; to: Expr; by?: Expr; body: Stmt[]; loc: Loc }
  | { k: 'while'; cond: Expr; body: Stmt[]; loc: Loc }
  | { k: 'repeat'; body: Stmt[]; until: Expr; loc: Loc }
  | { k: 'exit'; loc: Loc }
  | { k: 'continue'; loc: Loc }
  | { k: 'return'; loc: Loc }

export type CaseLabel = { lo: Expr; hi?: Expr }

// ───────── declarations ─────────
export type VarSection = 'var' | 'var_input' | 'var_output' | 'var_in_out' | 'var_temp' | 'var_stat' | 'var_inst' | 'var_global'

export interface VarDecl {
  name: string
  raw: string
  type: TypeRef
  init?: Init
  /** Declared with REF= instead of := (a REFERENCE TO bound at start). */
  refInit?: boolean
  /** Constructor arguments: fb : FB_Motor(nId := 3); */
  ctorArgs?: Arg[]
  at?: string
  section: VarSection
  constant: boolean
  retain: boolean
  comment?: string
  attrs: string[]
  loc: Loc
}

export interface BodyRange { declStart: number; declEnd: number; implStart: number; implEnd: number }

export interface MethodDecl {
  kind: 'method' | 'action'
  name: string
  raw: string
  returnType?: TypeRef
  vars: VarDecl[]
  body: Stmt[]
  access: string
  abstract: boolean
  loc: Loc
  range: BodyRange
  attrs: string[]
}

export interface PropertyDecl {
  name: string
  raw: string
  type: TypeRef
  get?: { vars: VarDecl[]; body: Stmt[]; range: BodyRange }
  set?: { vars: VarDecl[]; body: Stmt[]; range: BodyRange }
  access: string
  loc: Loc
  /** Offset of the PROPERTY keyword. */
  start: number
  declEnd: number
  attrs: string[]
}

export interface PouDecl {
  k: 'pou'
  kind: 'program' | 'fb' | 'function'
  name: string
  raw: string
  returnType?: TypeRef
  extends?: { name: string; ns?: string; loc: Loc }
  implements: { name: string; ns?: string; loc: Loc }[]
  abstract: boolean
  vars: VarDecl[]
  body: Stmt[]
  methods: MethodDecl[]
  properties: PropertyDecl[]
  attrs: string[]
  loc: Loc
  range: BodyRange
  /** Offset where the whole POU ends in its file. */
  end: number
  /** Written without a PROGRAM line: just VAR blocks and statements. */
  implicit?: boolean
}

export interface TypeDecl {
  k: 'type'
  name: string
  raw: string
  def:
    | { k: 'struct'; fields: VarDecl[]; extends?: { name: string; ns?: string; loc: Loc }; union: boolean }
    | { k: 'enum'; members: EnumMember[]; base?: TypeRef; def?: Expr }
    | { k: 'alias'; type: TypeRef; init?: Init }
  attrs: string[]
  loc: Loc
  start: number
  end: number
}

export interface GlobalBlock {
  k: 'gvl'
  vars: VarDecl[]
  attrs: string[]
  loc: Loc
  start: number
  end: number
}

export interface InterfaceDecl {
  k: 'interface'
  name: string
  raw: string
  extends: { name: string; ns?: string; loc: Loc }[]
  methods: MethodDecl[]
  properties: PropertyDecl[]
  attrs: string[]
  loc: Loc
  start: number
  end: number
}

export type Decl = PouDecl | TypeDecl | GlobalBlock | InterfaceDecl

export interface Diagnostic {
  severity: 'error' | 'warning'
  msg: string
  file: number
  pos: number
  end: number
  line: number
  col: number
}
