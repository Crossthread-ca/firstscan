// A project made from a SysML v2 model: the example models, and the Requirements tab.

import pump from '../../examples/sysml/pump.sysml?raw'
import pumpBroken from '../../examples/sysml/pump-broken.sysml?raw'
import conveyor from '../../examples/sysml/conveyor.sysml?raw'
import type { Diagnostic } from '../engine/ast'
import type { Plc } from '../engine/plc'
import { checkModel, describeCheck, type CheckResult, type SysmlResult } from '../sysml'
import { clear, h, icon } from './dom'

/** The model's place among the files. A point cannot be part of a name, so no file is called this. */
export const MODEL_ID = 'Model.sysml'

export interface ModelExample { id: string; title: string; blurb: string; text: string; scope: string[] }
export const MODELS: ModelExample[] = [
  { id: 'sysml-pump', title: 'A pump that must not run dry', blurb: 'States, an interlock and three requirements', text: pump, scope: ['GVL_IO.fLevel', 'GVL_IO.bStart', 'GVL_IO.bRun', 'GVL_IO.bAlarm'] },
  { id: 'sysml-pump-broken', title: 'The same pump, with a mistake', blurb: 'Let the check find how it can run dry', text: pumpBroken, scope: ['GVL_IO.fLevel', 'GVL_IO.bStart', 'GVL_IO.bRun', 'PRG_Requirements.bNoDryRun'] },
  { id: 'sysml-conveyor', title: 'A belt and a gate', blurb: 'Two parts joined by ports, with an emergency stop', text: conveyor, scope: [] },
]
export const modelById = (id: string) => MODELS.find(m => m.id === id)

/** What is wrong with the model, placed in its text. Files of the project count from 0, so the model is -1. */
export function modelDiagnostics(text: string, r: SysmlResult): Diagnostic[] {
  const lines = text.split('\n')
  return r.problems.map(p => {
    const pos = lines.slice(0, p.line - 1).reduce((n, l) => n + l.length + 1, 0) + p.col - 1
    const word = /^\w+/.exec(text.slice(pos))?.[0].length ?? 1
    return { severity: p.severity === 'error' ? 'error' as const : 'warning' as const, msg: p.msg, file: -1, pos, end: pos + word, line: p.line, col: p.col }
  })
}

/** Which requirements are met right now, and whether any sequence of inputs can break them. */
export class Requirements {
  private last: { text: string; check: CheckResult } | null = null
  private marks: { el: HTMLElement; get: () => any; was?: boolean }[] = []
  constructor(private host: HTMLElement, private show: (line: number) => void) {}

  forget() { this.last = null; this.marks = [] }
  /** How many can be broken, as far as is known for this text. */
  broken(text: string) { return this.last?.text === text ? this.last.check.broken.length : 0 }

  render(text: string, model: SysmlResult, plc: Plc | null, busy = false) {
    clear(this.host)
    this.marks = []
    const check = this.last?.text === text ? this.last.check : null
    const words = check && describeCheck(check)
    const n = check?.broken.length ?? 0
    this.host.append(h('div', { class: 'test-head' },
      h('button', { class: 'btn small', id: 'check-model', disabled: busy || !model.ok, onclick: () => this.check(text, model, plc) }, icon('search'), busy ? 'Trying every input…' : 'Try to break them'),
      check && !busy ? h('span', { class: 'test-sum ' + (words!.ok ? 'ok' : 'bad') }, n ? `${n} can be broken` : check.closed ? check.inputs.every(i => i.complete) ? 'None can be broken' : 'None broken by the values tried' : 'None broken so far') : null,
      check && !busy ? h('span', { class: 'note' }, `${check.states.toLocaleString('en-US')} states, ${check.scans.toLocaleString('en-US')} scans tried`) : this.last && !busy ? h('span', { class: 'note' }, 'The model was changed since') : null))
    const list = h('div', { class: 'test-list' })
    this.host.append(list)
    if (!model.requirements.length) list.append(h('div', { class: 'empty' }, 'No part of the model is said to satisfy a requirement. Write one with: satisfy noDryRun by pump;'))
    for (const r of model.requirements) {
      const live = h('span', { class: 'req-live' })
      const sym = plc?.lookup(r.path)
      if (sym) this.marks.push({ el: live, get: sym.get })
      const broken = check?.broken.find(b => b.name === r.name), held = check?.held.find(x => x.name === r.name)
      list.append(h('button', { class: 'req', title: 'Show it in the model', onclick: () => this.show(r.line) },
        h('span', { class: 'req-top' }, h('b', null, r.name), live,
          broken ? h('span', { class: 'req-tag bad' }, 'Can be broken') : held ? h('span', { class: 'req-tag ' + (check!.closed && check!.inputs.every(i => i.complete) ? 'ok' : '') }, !check!.closed ? 'Not broken so far' : check!.inputs.every(i => i.complete) ? 'Holds' : 'Holds for the values tried') : null),
        r.doc ? h('span', { class: 'req-doc' }, r.doc) : null))
      if (broken) list.append(h('div', { class: 'req-trace' },
        h('div', { class: 'note' }, `The shortest way there, ${broken.scans} scan${broken.scans === 1 ? '' : 's'} from a cold start:`),
        ...broken.trace.map(t => h('div', { class: 'req-step' },
          h('span', { class: 't' }, t.from === t.to ? `Scan ${t.from}` : `Scans ${t.from} to ${t.to}`),
          h('span', null, t.inputs.length ? `set ${t.inputs.join(', ')}` : 'no input changes'),
          h('span', { class: 'then' }, t.changes.join(', ') || 'nothing changes')))))
    }
    for (const b of check?.broken.filter(b => !model.requirements.some(r => r.name === b.name)) ?? []) list.append(h('div', { class: 'test-stop' }, `${b.name} after ${b.scans} scans: ${b.doc}`))
    if (words) list.append(h('details', { class: 'req-how' }, h('summary', null, 'What was tried, and what this does not say'), ...words.covered.map(l => h('p', null, l.trim()))))
    else if (model.requirements.length) list.append(h('div', { class: 'empty' }, 'The marks show whether each one is met right now. “Try to break them” runs the program with every combination of its inputs, from every state it can reach.'))
    this.refresh()
  }

  private check(text: string, model: SysmlResult, plc: Plc | null) {
    this.render(text, model, plc, true)
    // let the page show that it is busy first
    setTimeout(() => {
      this.last = { text, check: checkModel(model, { maxMs: 6000 }) }
      this.render(text, model, plc)
      this.onChecked?.()
    }, 40)
  }
  onChecked?: () => void

  refresh() {
    for (const m of this.marks) {
      const now = !!m.get()
      if (now === m.was) continue
      m.was = now
      m.el.className = 'req-live ' + (now ? 'ok' : 'bad')
      m.el.textContent = now ? 'met now' : 'broken now'
    }
  }
}
