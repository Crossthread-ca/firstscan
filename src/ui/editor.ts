// The code editor: CodeMirror 6 with a Structured Text mode, compile errors as
// squiggles, and TwinCAT-style inline values next to variables while the PLC runs.

import { Compartment, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state'
import {
  Decoration, EditorView, WidgetType, drawSelection, highlightActiveLine, highlightActiveLineGutter, hoverTooltip, keymap,
  lineNumbers, type DecorationSet,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint'
import {
  autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, snippetCompletion,
  type Completion, type CompletionContext, type CompletionResult,
} from '@codemirror/autocomplete'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import type { Diagnostic } from '../engine/ast'

const KEYWORDS = new Set(('program end_program function end_function function_block end_function_block method end_method ' +
  'property end_property action end_action interface end_interface var var_input var_output var_in_out var_temp var_stat ' +
  'var_inst var_global var_external end_var constant retain persistent at type end_type struct end_struct union end_union ' +
  'array of pointer reference to if then elsif else end_if case end_case for by do end_for while end_while repeat until ' +
  'end_repeat exit continue return and or xor not mod and_then or_else extends implements abstract final public private ' +
  'protected internal this super get set end_get end_set').split(' '))
const TYPES = new Set(('bool bit byte word dword lword sint usint int uint dint udint lint ulint real lreal time ltime date ' +
  'dt tod date_and_time time_of_day string wstring t_maxstring pvoid any').split(' '))
const STD_FB = new Set('ton tof tp lton ltof ltp r_trig f_trig ctu ctd ctud sr rs'.split(' '))
const OPENERS = new Set(['var', 'var_input', 'var_output', 'var_in_out', 'var_temp', 'var_stat', 'var_inst', 'var_global',
  'if', 'case', 'for', 'while', 'repeat', 'struct', 'union'])
const CLOSERS = new Set(['end_var', 'end_if', 'end_case', 'end_for', 'end_while', 'end_repeat', 'end_struct', 'end_union'])

interface StState { depth: number; cstyle: boolean; level: number }

const stLanguage = StreamLanguage.define<StState>({
  name: 'st',
  startState: () => ({ depth: 0, cstyle: false, level: 0 }),
  token(stream, state) {
    if (state.depth > 0) {
      while (!stream.eol()) {
        if (state.cstyle) { if (stream.match('*/')) { state.depth = 0; break } }
        else if (stream.match('*)')) { state.depth--; if (state.depth === 0) break; continue }
        else if (stream.match('(*')) { state.depth++; continue }
        stream.next()
      }
      return 'comment'
    }
    if (stream.eatSpace()) return null
    if (stream.match('//')) { stream.skipToEnd(); return 'comment' }
    if (stream.match('(*')) { state.depth = 1; state.cstyle = false; return 'comment' }
    if (stream.match('/*')) { state.depth = 1; state.cstyle = true; return 'comment' }
    if (stream.match(/^\{[^}]*\}?/)) return 'meta'
    if (stream.match(/^'(?:\$.|[^'$])*'?/) || stream.match(/^"(?:\$.|[^"$])*"?/)) return 'string'
    if (stream.match(/^(?:t|time|ltime|d|date|tod|dt|time_of_day|date_and_time)#[0-9a-z_.:\-]+/i)) return 'number'
    if (stream.match(/^%[iqm][xbwdl]?(?:\*|[\d.]+)/i)) return 'meta'
    if (stream.match(/^\d+#[0-9a-f_]+/i) || stream.match(/^\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?/i)) return 'number'
    const m = stream.match(/^[a-z_]\w*/i) as RegExpMatchArray | null
    if (m) {
      const w = m[0].toLowerCase()
      if (stream.peek() === '#' && TYPES.has(w)) return 'typeName'
      if (w === 'true' || w === 'false') return 'atom'
      if (KEYWORDS.has(w)) {
        if (OPENERS.has(w)) state.level++
        else if (CLOSERS.has(w)) state.level = Math.max(0, state.level - 1)
        return 'keyword'
      }
      if (TYPES.has(w) || STD_FB.has(w)) return 'typeName'
      return 'variableName'
    }
    if (stream.match(':=') || stream.match('=>') || stream.match('<=') || stream.match('>=') || stream.match('<>')) return 'operator'
    stream.next()
    return null
  },
  indent(state, textAfter, cx) {
    const first = /^\s*([a-z_]+)/i.exec(textAfter)?.[1]?.toLowerCase() ?? ''
    let level = state.level
    if (CLOSERS.has(first) || first === 'else' || first === 'elsif' || first === 'until') level--
    return Math.max(0, level) * cx.unit
  },
  languageData: { commentTokens: { line: '//', block: { open: '(*', close: '*)' } }, indentOnInput: /^\s*(?:end_\w+|else|elsif|until)$/i },
})

const SYSML_WORDS = new Set(('package import private public protected part attribute port item def in out inout ref enum state entry do exit then ' +
  'accept when after at via if else first action assign perform send to requirement subject assume require constraint satisfy ' +
  'by assert connect bind interface connection doc comment abstract redefines subsets specializes and or not xor implies loop until while for return').split(' '))
const SYSML_TYPES = new Set('Boolean Integer Natural Positive Real Rational String'.split(' '))
/** SysML v2, for projects made from a model. */
const sysmlLanguage = StreamLanguage.define<{ comment: boolean; level: number }>({
  name: 'sysml',
  startState: () => ({ comment: false, level: 0 }),
  token(stream, state) {
    if (state.comment) {
      while (!stream.eol()) { if (stream.match('*/')) { state.comment = false; break } stream.next() }
      return 'comment'
    }
    if (stream.eatSpace()) return null
    if (stream.match('//')) { stream.skipToEnd(); return 'comment' }
    if (stream.match('/*')) { state.comment = true; return 'comment' }
    if (stream.match(/^"(?:\\.|[^"\\])*"?/)) return 'string'
    if (stream.match(/^'(?:\\.|[^'\\])*'?/)) return 'variableName'
    if (stream.match(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?/i)) return 'number'
    const w = (stream.match(/^[a-z_]\w*/i) as RegExpMatchArray | null)?.[0]
    if (w) return w === 'true' || w === 'false' ? 'atom' : SYSML_WORDS.has(w) ? 'keyword' : SYSML_TYPES.has(w) ? 'typeName' : 'variableName'
    const c = stream.next()
    if (c === '{') state.level++
    else if (c === '}') state.level = Math.max(0, state.level - 1)
    return null
  },
  indent: (state, after, cx) => Math.max(0, state.level - (/^\s*\}/.test(after) ? 1 : 0)) * cx.unit,
  languageData: { commentTokens: { line: '//', block: { open: '/*', close: '*/' } }, indentOnInput: /^\s*\}$/ },
})
const isModel = (fileId: string) => fileId.endsWith('.sysml')

const highlight = HighlightStyle.define([
  { tag: t.keyword, class: 'tk-kw' },
  { tag: t.typeName, class: 'tk-type' },
  { tag: t.atom, class: 'tk-atom' },
  { tag: t.number, class: 'tk-num' },
  { tag: t.string, class: 'tk-str' },
  { tag: t.comment, class: 'tk-com' },
  { tag: t.meta, class: 'tk-meta' },
  { tag: t.operator, class: 'tk-op' },
])

// ───────── inline values ─────────
export interface InlineValue { pos: number; text: string; on?: boolean; off?: boolean }

class ValueWidget extends WidgetType {
  constructor(readonly text: string, readonly cls: string) { super() }
  eq(o: ValueWidget) { return o.text === this.text && o.cls === this.cls }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'iv ' + this.cls
    el.textContent = this.text
    return el
  }
  ignoreEvent() { return true }
}

const setInline = StateEffect.define<InlineValue[] | null>()
const inlineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setInline)) {
        if (!e.value) return Decoration.none
        const len = tr.state.doc.length
        const items = e.value.filter(v => v.pos <= len).sort((a, b) => a.pos - b.pos)
        return Decoration.set(items.map(v => Decoration.widget({ widget: new ValueWidget(v.text, v.on ? 'iv-on' : v.off ? 'iv-off' : ''), side: 1 }).range(v.pos)))
      }
    }
    return tr.docChanged ? Decoration.none : deco
  },
  provide: f => EditorView.decorations.from(f),
})

const setFaultLine = StateEffect.define<number | null>()
const faultField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setFaultLine)) {
        if (e.value === null || e.value > tr.state.doc.length) return Decoration.none
        const line = tr.state.doc.lineAt(e.value)
        return Decoration.set([Decoration.line({ class: 'cm-fault-line' }).range(line.from)])
      }
    }
    return tr.docChanged ? Decoration.none : deco
  },
  provide: f => EditorView.decorations.from(f),
})

// ───────── completion ─────────
const SNIPPETS: Completion[] = [
  snippetCompletion('IF ${condition} THEN\n\t${}\nEND_IF', { label: 'IF', detail: 'IF … END_IF', type: 'keyword' }),
  snippetCompletion('IF ${condition} THEN\n\t${}\nELSE\n\t\nEND_IF', { label: 'IFELSE', detail: 'IF … ELSE … END_IF', type: 'keyword' }),
  snippetCompletion('CASE ${nState} OF\n\t0:\n\t\t${}\n\t10:\n\t\t\nELSE\n\t\nEND_CASE', { label: 'CASE', detail: 'CASE … END_CASE', type: 'keyword' }),
  snippetCompletion('FOR ${i} := ${0} TO ${9} DO\n\t${}\nEND_FOR', { label: 'FOR', detail: 'FOR … END_FOR', type: 'keyword' }),
  snippetCompletion('WHILE ${condition} DO\n\t${}\nEND_WHILE', { label: 'WHILE', detail: 'WHILE … END_WHILE', type: 'keyword' }),
  snippetCompletion('REPEAT\n\t${}\nUNTIL ${condition}\nEND_REPEAT', { label: 'REPEAT', detail: 'REPEAT … UNTIL', type: 'keyword' }),
]
const WORDS: Completion[] = [
  ...['TRUE', 'FALSE', 'AND', 'OR', 'XOR', 'NOT', 'MOD', 'AND_THEN', 'OR_ELSE', 'THEN', 'ELSE', 'ELSIF', 'END_IF', 'END_CASE',
    'END_FOR', 'END_WHILE', 'END_VAR', 'VAR', 'VAR_INPUT', 'VAR_OUTPUT', 'VAR_IN_OUT', 'VAR_GLOBAL', 'CONSTANT', 'EXIT',
    'CONTINUE', 'RETURN', 'PROGRAM', 'END_PROGRAM', 'FUNCTION_BLOCK', 'END_FUNCTION_BLOCK', 'FUNCTION', 'END_FUNCTION',
    'METHOD', 'END_METHOD', 'PROPERTY', 'END_PROPERTY', 'TYPE', 'END_TYPE', 'STRUCT', 'END_STRUCT', 'ARRAY', 'OF',
    'POINTER TO', 'REFERENCE TO', 'EXTENDS', 'IMPLEMENTS', 'THIS^', 'SUPER^'].map(label => ({ label, type: 'keyword' })),
  ...['BOOL', 'BYTE', 'WORD', 'DWORD', 'LWORD', 'SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT', 'ULINT', 'REAL', 'LREAL',
    'TIME', 'LTIME', 'STRING', 'WSTRING', 'DATE', 'DT', 'TOD'].map(label => ({ label, type: 'type' })),
]

export interface NameInfo { label: string; type: string; detail?: string; info?: string }

export interface EditorOptions {
  onChange: (fileId: string, text: string) => void
  /** Names visible in the open file: variables, function blocks, functions. */
  names: (fileId: string) => NameInfo[]
  /** Members after "chain." in the open file. */
  members: (fileId: string, chain: string) => NameInfo[]
  /** Go to where the name at a position is declared (F12, or a click with Ctrl or Cmd). */
  definition?: (fileId: string, pos: number) => void
  /** List every place the name at a position is used (Shift+F12). */
  uses?: (fileId: string, pos: number) => void
  /** What to show when the mouse rests on a name: its declaration, and where that is. */
  hover?: (fileId: string, pos: number) => { from: number; to: number; code: string; where: string } | null
}

export interface EditorApi {
  view: EditorView
  open(fileId: string, text: string, readOnly: boolean): void
  /** Replace the text of a file whether or not it is open (import, reset to example). */
  replace(fileId: string, text: string): void
  forget(fileId: string): void
  current(): string
  setDiagnostics(diags: Diagnostic[]): void
  setInline(values: InlineValue[] | null): void
  setFault(pos: number | null): void
  goto(pos: number, end?: number): void
  focus(): void
}

export function createEditor(parent: HTMLElement, opts: EditorOptions): EditorApi {
  const states = new Map<string, EditorState>()
  let currentId = ''
  const readOnly = new Compartment()
  let swapping = false

  const complete = (cx: CompletionContext): CompletionResult | null => {
    if (isModel(currentId)) return null
    const line = cx.state.doc.lineAt(cx.pos)
    const before = line.text.slice(0, cx.pos - line.from)
    if (/\/\/|\(\*/.test(before) && !/\*\)/.test(before.slice(before.lastIndexOf('(*')))) { if (/\/\//.test(before)) return null }
    const mem = /([A-Za-z_][\w]*(?:\s*(?:\.\s*[A-Za-z_]\w*|\[[^\]]*\]|\^))*)\s*\.\s*(\w*)$/.exec(before)
    if (mem) {
      const items = opts.members(currentId, mem[1].replace(/\s+/g, ''))
      if (!items.length) return null
      return { from: cx.pos - mem[2].length, options: items.map(n => ({ label: n.label, type: n.type, detail: n.detail, info: n.info })), validFor: /^\w*$/ }
    }
    const word = cx.matchBefore(/[A-Za-z_]\w*/)
    if (!word || (word.from === word.to && !cx.explicit)) return null
    const names = opts.names(currentId)
    return {
      from: word.from,
      options: [...names.map(n => ({ label: n.label, type: n.type, detail: n.detail, info: n.info, boost: 2 })), ...SNIPPETS, ...WORDS],
      validFor: /^\w*$/,
    }
  }

  const base: Extension[] = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    history(),
    drawSelection(),
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightSelectionMatches(),
    syntaxHighlighting(highlight),
    autocompletion({ override: [complete], icons: false }),
    lintGutter(),
    inlineField,
    faultField,
    keymap.of([
      { key: 'F12', preventDefault: true, run: v => { opts.definition?.(currentId, v.state.selection.main.head); return true } },
      { key: 'Shift-F12', preventDefault: true, run: v => { opts.uses?.(currentId, v.state.selection.main.head); return true } },
    ]),
    EditorView.domEventHandlers({
      mousedown(e, v) {
        if (e.button !== 0 || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !opts.definition) return false
        const pos = v.posAtCoords({ x: e.clientX, y: e.clientY })
        if (pos === null) return false
        e.preventDefault()
        opts.definition(currentId, pos)
        return true
      },
    }),
    hoverTooltip((v, pos) => {
      const r = opts.hover?.(currentId, pos)
      if (!r || v.state.doc.length < r.to) return null
      return { pos: r.from, end: r.to, above: true, create: () => {
        const dom = document.createElement('div'), code = document.createElement('div'), where = document.createElement('div')
        dom.className = 'def-tip'; code.className = 'def-code'; where.className = 'def-where'
        code.textContent = r.code; where.textContent = r.where
        dom.append(code, where)
        return { dom }
      } }
    }, { hoverTime: 450 }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
    EditorView.updateListener.of(u => { if (u.docChanged && !swapping) opts.onChange(currentId, u.state.doc.toString()) }),
    EditorView.contentAttributes.of({ spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
  ]
  const make = (text: string, ro: boolean, id = '') => EditorState.create({ doc: text, extensions: [...base, isModel(id) ? sysmlLanguage : stLanguage,
    EditorView.contentAttributes.of({ 'aria-label': isModel(id) ? 'SysML v2 model' : 'Structured Text code' }), readOnly.of([EditorState.readOnly.of(ro), EditorView.editable.of(!ro)])] })

  const view = new EditorView({ parent, state: make('', false) })

  return {
    view,
    open(fileId, text, ro) {
      if (currentId) states.set(currentId, view.state)
      let st = states.get(fileId)
      if (!st || st.doc.toString() !== text) st = make(text, ro, fileId)
      swapping = true
      view.setState(st)
      view.dispatch({ effects: readOnly.reconfigure([EditorState.readOnly.of(ro), EditorView.editable.of(!ro)]) })
      swapping = false
      currentId = fileId
    },
    replace(fileId, text) {
      states.delete(fileId)
      if (fileId === currentId) {
        swapping = true
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
        swapping = false
      }
    },
    forget(fileId) { states.delete(fileId); if (fileId === currentId) currentId = '' },
    current: () => currentId,
    setDiagnostics(diags) {
      const len = view.state.doc.length
      const out: CmDiagnostic[] = diags.map(d => ({
        from: Math.min(d.pos, len), to: Math.min(Math.max(d.end, d.pos + 1), len), severity: d.severity, message: d.msg,
      }))
      view.dispatch(setDiagnostics(view.state, out))
    },
    setInline(values) { view.dispatch({ effects: setInline.of(values) }) },
    setFault(pos) { view.dispatch({ effects: setFaultLine.of(pos) }) },
    goto(pos, end) {
      const len = view.state.doc.length
      const p = Math.min(pos, len)
      view.dispatch({ selection: { anchor: p, head: Math.min(end ?? p, len) }, effects: EditorView.scrollIntoView(p, { y: 'center' }) })
      view.focus()
    },
    focus() { view.focus() },
  }
}
