// Where things are declared, found in the text alone: it also works in files that do not compile yet.
// Used for "go to definition", the outline in the explorer, quick open and the note on hovering.

import { lex, type Token } from '../engine/lexer'

export type SymbolKind = 'program' | 'function block' | 'function' | 'interface' | 'method' | 'property' | 'action' | 'type' | 'variable' | 'field' | 'enum value'
export interface SymbolInfo {
  name: string
  kind: SymbolKind
  /** The program, function block, interface or type it belongs to; '' at the top level and for global variables. */
  owner: string
  /** The method, property or action it belongs to. */
  member: string
  pos: number
  end: number
  line: number
  /** For things with an inside: where that ends. */
  scopeEnd: number
}

const UNITS: Record<string, SymbolKind> = { program: 'program', function_block: 'function block', function: 'function', interface: 'interface' }
const VARS = new Set(['var', 'var_input', 'var_output', 'var_in_out', 'var_temp', 'var_stat', 'var_inst', 'var_external', 'var_global', 'var_config'])
const ACCESS = new Set(['public', 'private', 'protected', 'internal', 'abstract', 'final'])
const MODIFIERS = new Set(['constant', 'retain', 'persistent'])

const cache = new Map<string, SymbolInfo[]>()
export function symbolsIn(text: string): SymbolInfo[] {
  const hit = cache.get(text)
  if (hit) return hit
  const out = scan(text)
  if (cache.size > 4000) cache.clear()
  cache.set(text, out)
  return out
}

function scan(text: string): SymbolInfo[] {
  const t = lex(text).toks, out: SymbolInfo[] = []
  let unit: SymbolInfo | null = null, member: SymbolInfo | null = null
  let i = 0
  const kw = (v: string, x = t[i]) => x.k === 'kw' && x.v === v
  const op = (v: string, x = t[i]) => x.k === 'op' && x.v === v
  const named = (x: Token) => x.k === 'id' || x.k === 'kw'
  const add = (x: Token, kind: SymbolKind): SymbolInfo => {
    const s = { name: x.raw, kind, owner: unit?.name ?? '', member: member?.name ?? '', pos: x.pos, end: x.end, line: x.line, scopeEnd: text.length }
    out.push(s)
    return s
  }
  /** Declarations `a, b : T;` up to the closing keyword. */
  const fields = (close: string, kind: SymbolKind) => {
    let fresh = true
    for (; t[i].k !== 'eof' && !kw(close); i++) {
      if (t[i].k === 'pragma') continue
      if (kind === 'variable' && t[i].k === 'kw' && /^(end_var|end_program|end_function_block|end_method|method)$/.test(t[i].v)) return
      if (fresh && named(t[i])) { add(t[i], kind); fresh = op(',', t[i + 1]); if (fresh) i++ }
      else if (op(';')) fresh = true
      else fresh = false
    }
  }
  const types = () => {
    // one TYPE block may hold several types
    while (t[i].k !== 'eof' && !kw('end_type')) {
      if (!named(t[i])) { i++; continue }
      unit = null
      const type = add(t[i++], 'type')
      unit = type
      while (t[i].k !== 'eof' && !op(':') && !kw('end_type')) i++
      if (op(':')) i++
      while (t[i].k === 'pragma') i++
      if (kw('struct') || kw('union')) { const close = 'end_' + t[i].v; i++; fields(close, 'field'); i++; if (op(';')) i++ }
      else if (op('(')) {
        let depth = 0, fresh = true
        for (; t[i].k !== 'eof' && !kw('end_type'); i++) {
          if (op('(')) { if (++depth === 1) { fresh = true; continue } }
          else if (op(')')) { if (--depth === 0) break }
          else if (depth === 1 && op(',')) { fresh = true; continue }
          else if (depth === 1 && fresh && named(t[i])) { add(t[i], 'enum value'); fresh = false }
        }
        while (t[i].k !== 'eof' && !op(';') && !kw('end_type')) i++
      } else while (t[i].k !== 'eof' && !op(';') && !kw('end_type')) i++
      if (op(';')) i++
      type.scopeEnd = t[i].pos
    }
    unit = null
  }

  while (t[i].k !== 'eof') {
    const x = t[i]
    if (x.k !== 'kw') { i++; continue }
    if (x.v in UNITS && !member) {
      i++
      while (t[i].k === 'kw' && ACCESS.has(t[i].v) && named(t[i + 1])) i++
      if (named(t[i])) { unit = null; unit = add(t[i], UNITS[x.v]); i++ }
    } else if (x.v === 'method' || (x.v === 'property' && named(t[i + 1]) && !op(':=', t[i + 1])) || (x.v === 'action' && named(t[i + 1]) && !op(':=', t[i + 2]) && !op('.', t[i + 2]))) {
      i++
      while (t[i].k === 'kw' && ACCESS.has(t[i].v) && named(t[i + 1])) i++
      if (named(t[i])) { member = null; member = add(t[i], x.v as SymbolKind); i++ }
    } else if (VARS.has(x.v)) {
      i++
      while (t[i].k === 'kw' && MODIFIERS.has(t[i].v)) i++
      fields('end_var', 'variable')
    } else if (x.v === 'type') { i++; types() }
    else if (/^end_(method|property|action)$/.test(x.v)) { if (member) member.scopeEnd = x.end; member = null; i++ }
    else if (/^end_(program|function_block|function|interface)$/.test(x.v)) { if (unit) unit.scopeEnd = x.end; unit = null; member = null; i++ }
    else i++
  }
  return out
}

export interface SourceText { id: string; name: string; text: string }
export interface Place { file: string; symbol: SymbolInfo }

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The name at a position and what stands before it: `fbValve.fbTimer` for the Q in fbValve.fbTimer.Q. */
export function nameAt(text: string, pos: number): { name: string; chain: string; from: number; to: number } | null {
  let from = pos, to = pos
  while (from > 0 && /\w/.test(text[from - 1])) from--
  while (to < text.length && /\w/.test(text[to])) to++
  const name = text.slice(from, to)
  if (!/^[A-Za-z_]\w*$/.test(name)) return null
  const line = text.slice(text.lastIndexOf('\n', from - 1) + 1, from)
  const before = /((?:[A-Za-z_]\w*(?:\s*(?:\[[^\]]*\]|\^))*\s*\.\s*)+)$/.exec(line)
  return { name, from, to, chain: before ? before[1].replace(/\s+/g, '').replace(/\.$/, '') : '' }
}

/**
 * Find where the name at a position is declared. `owners` gives the types (most derived first) of what stands
 * before the dot, or, without one, the types whose members are visible at that place through EXTENDS.
 */
export function definitionAt(files: SourceText[], file: string, pos: number, owners: (chain: string) => string[]): Place | null {
  const here = files.find(f => f.id === file)
  const at = here && nameAt(here.text, pos)
  if (!here || !at) return null
  const inFile = (f: SourceText, ok: (s: SymbolInfo) => boolean): Place | null => { const s = symbolsIn(f.text).find(x => eq(x.name, at.name) && ok(x)); return s ? { file: f.id, symbol: s } : null }
  const anywhere = (ok: (s: SymbolInfo) => boolean): Place | null => { for (const f of [here, ...files.filter(f => f !== here)]) { const p = inFile(f, ok); if (p) return p } return null }
  const memberOf = (names: string[]) => { for (const o of names) { const p = anywhere(s => eq(s.owner, o) && !s.member); if (p) return p } return null }

  if (at.chain) {
    const last = at.chain.replace(/\[[^\]]*\]|\^/g, '').split('.').pop()!
    const found = memberOf(owners(at.chain))
    if (found) return found
    // the name of a program, a type or a list of global variables
    const byName = memberOf([last])
    if (byName) return byName
    for (const f of files) if (eq(f.name, last)) { const p = inFile(f, s => !s.owner && s.kind === 'variable'); if (p) return p }
    return anywhere(s => !s.owner && s.kind !== 'variable')
  }
  // from the inside out: the method, the function block, what it extends, everything else
  const around = symbolsIn(here.text).filter(s => s.pos <= pos && pos <= s.scopeEnd && s.scopeEnd > s.end)
  const member = around.filter(s => /^(method|property|action)$/.test(s.kind)).pop()
  const unit = around.filter(s => /^(program|function block|function|interface|type)$/.test(s.kind)).pop()
  if (member) { const p = inFile(here, s => eq(s.member, member.name) && eq(s.owner, member.owner)); if (p) return p }
  if (unit) { const p = inFile(here, s => eq(s.owner, unit.name) && !s.member); if (p) return p }
  return memberOf(owners('')) ?? anywhere(s => !s.owner && s.kind !== 'variable') ?? anywhere(s => !s.owner) ?? anywhere(s => s.kind === 'enum value')
}

export interface Hit { file: string; line: number; pos: number; end: number; text: string }
/** Search all files. Structured Text does not care about case, so neither does this. */
export function searchFiles(files: SourceText[], query: string, wholeWord: boolean, limit = 1000): Hit[] {
  if (!query) return []
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(wholeWord ? `(?<!\\w)${esc}(?!\\w)` : esc, 'gi')
  const out: Hit[] = []
  for (const f of files) {
    let line = 1, counted = 0
    for (const m of f.text.matchAll(re)) {
      for (; counted < m.index; counted++) if (f.text.charCodeAt(counted) === 10) line++
      const from = f.text.lastIndexOf('\n', m.index - 1) + 1, to = f.text.indexOf('\n', m.index)
      out.push({ file: f.id, line, pos: m.index, end: m.index + m[0].length, text: f.text.slice(from, to < 0 ? undefined : to) })
      if (out.length >= limit) return out
    }
  }
  return out
}
