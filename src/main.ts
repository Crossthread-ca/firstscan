import '@fontsource-variable/manrope'
import '@fontsource-variable/jetbrains-mono'
import './style.css'

import type { Diagnostic } from './engine/ast'
import { builtinNames } from './engine/builtins'
import { LIBRARIES } from './engine/libs'
import { Plc, type Sym } from './engine/plc'
import { readTests } from './engine/tcunit'
import { formatValue, typeName, type PouInfo, type Type } from './engine/types'
import { EXAMPLES, exampleById, exampleFiles, sceneById, type Example, type ProjectFile } from './examples'
import type { SceneDef, SceneIo, SceneModel, SceneView } from './scenes/scene'
import { clear, h, icon } from './ui/dom'
import { createEditor, type InlineValue, type NameInfo } from './ui/editor'
import {
  asPlainText, decodeProject, download, encodeProject, exportTwinCat, importFiles, loadLocal, pref, readDrop, saveLocal,
  zipTwinCat, type Incoming, type SavedProject,
} from './ui/project'
import { Scope } from './ui/scope'
import { Watch } from './ui/watch'

/** Built for a sandboxed frame: no downloads, no shareable address. */
const SANDBOX = import.meta.env.VITE_TARGET === 'artifact'
const DEFAULT_EXAMPLE = 'crossing'

// ───────── state ─────────
let files: ProjectFile[] = []
let active = ''
let exampleId: string | null = null
let scene: SceneDef<any> | null = null
let modified = false
let cycleMs = 10
let speed = 1
let running = false
let plc: Plc | null = null
let diags: Diagnostic[] = []
let compileOk = false
/** The text each file had when the running PLC was compiled: inline values need exact positions. */
let plcTexts = new Map<string, string>()
let model: SceneModel | null = null
let view: SceneView | null = null
let io: SceneIo = { in: () => {}, out: () => false }
let missingIo: string[] = []
let logSeen = 0
let tool: 'watch' | 'scope' | 'messages' = 'watch'
let unseenErrors = 0
interface Msg { t: number; level: 'sys' | 'hint' | 'warn' | 'error'; text: string }
const messages: Msg[] = []

// ───────── skeleton ─────────
const app = document.getElementById('app')!
const el = {
  pickerBtn: h('button', { class: 'btn picker-btn', 'aria-haspopup': 'menu', onclick: () => toggleMenu() }),
  menu: h('div', { class: 'menu', role: 'menu', hidden: true }),
  run: h('button', { class: 'btn primary wide', onclick: () => setRunning(!running) }),
  step: h('button', { class: 'btn icon-only', title: 'Run one cycle', 'aria-label': 'Run one cycle', onclick: () => stepClick() }, icon('step')),
  reset: h('button', { class: 'btn icon-only', title: 'Reset: all variables back to their start values', 'aria-label': 'Reset the PLC', onclick: () => resetPlc(true) }, icon('reset')),
  pill: h('span', { class: 'pill stop' }, 'STOP'),
  count: h('span', { class: 'count' }),
  tabs: h('div', { class: 'tabs', role: 'tablist' }),
  note: h('div', { class: 'editor-note', hidden: true }),
  editorHost: h('div', { class: 'editor-host' }),
  problems: h('div', { class: 'problems' }),
  sceneCard: h('div', { class: 'card scene-card' }),
  toolTabs: h('div', { class: 'tool-tabs', role: 'tablist' }),
  watchPane: h('div', { class: 'tool-pane' }),
  scopePane: h('div', { class: 'tool-pane' }),
  msgPane: h('div', { class: 'tool-pane' }, h('div', { class: 'msg-list', role: 'log' })),
  toolBody: h('div', { class: 'tool-body' }),
  toasts: h('div', { class: 'toast-host', 'aria-live': 'polite' }),
  main: h('div', { class: 'main' }),
  theme: h('button', { class: 'btn ghost icon-only', title: 'Switch between light and dark', 'aria-label': 'Switch between light and dark', onclick: () => toggleTheme() }),
  fileInput: h('input', { type: 'file', id: 'import-files', multiple: true, hidden: true, accept: '.TcPOU,.TcGVL,.TcDUT,.TcIO,.st,.txt,.exp,.plcproj' }),
}

const speedSel = h('select', { id: 'speed', class: 'select', title: 'Simulation speed', 'aria-label': 'Simulation speed', onchange: (e: Event) => { speed = +(e.target as HTMLSelectElement).value } },
  ...[[0.1, '0.1× speed'], [0.25, '0.25× speed'], [1, '1× speed'], [4, '4× speed'], [20, '20× speed']].map(([v, l]) => h('option', { value: v, selected: v === 1 }, String(l))))
const cycleSel = h('select', { id: 'cycle', class: 'select', title: 'Task cycle time', 'aria-label': 'Task cycle time', onchange: (e: Event) => setCycle(+(e.target as HTMLSelectElement).value) },
  ...[1, 2, 5, 10, 20, 50, 100].map(v => h('option', { value: v }, `${v} ms cycle`)))

const brandMark = h('span', { class: 'brand-mark', html: '<svg viewBox="0 0 26 26" width="26" height="26"><path d="M5 17h5.5V9h5.5v8H21" fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' })

app.append(
  h('header', { class: 'topbar' },
    h('div', { class: 'brand' }, brandMark,
      h('span', { class: 'brand-text' }, h('span', { class: 'brand-name' }, 'FirstScan'),
        h('a', { class: 'byline', href: 'https://crossthread.ca', target: '_blank', rel: 'noopener' }, 'by Crossthread'))),
    h('div', { class: 'picker' }, el.pickerBtn, el.menu),
    h('div', { class: 'group' }, el.run, el.step, el.reset),
    h('div', { class: 'status' }, el.pill, el.count),
    h('div', { class: 'spacer' }),
    h('div', { class: 'group' }, cycleSel, speedSel),
    h('div', { class: 'group actions' },
      SANDBOX ? null : h('button', { class: 'btn', title: 'Copy a link to this project', onclick: () => shareProject() }, icon('share'), h('span', { class: 'txt' }, 'Share')),
      h('button', { class: 'btn', title: 'Open TwinCAT files (.TcPOU, .TcGVL, .TcDUT, .TcIO) or .st files', onclick: () => el.fileInput.click() }, icon('upload'), h('span', { class: 'txt' }, 'Open')),
      h('button', { class: 'btn', title: 'Save as TwinCAT files or as text', onclick: () => exportDialog() }, icon('download'), h('span', { class: 'txt' }, 'Export')),
      h('button', { class: 'btn ghost icon-only', title: 'What FirstScan can and cannot do', 'aria-label': 'About FirstScan', onclick: () => aboutDialog() }, icon('info')),
      el.theme)),
  el.main, el.toasts, el.fileInput)

const colLeft = h('div', { class: 'col-left' }, h('div', { class: 'card', style: { flex: '1 1 0' } }, el.tabs, el.note, el.editorHost, el.problems))
const splitter = h('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the editor' })
const toolsCard = h('div', { class: 'card tools-card' }, el.toolTabs, el.toolBody)
const scopeCard = h('div', { class: 'card scene-card scope-card', style: { flex: '0 0 42%' } })
const colRight = h('div', { class: 'col-right' }, el.sceneCard, scopeCard, toolsCard)
el.main.append(colLeft, splitter, colRight)
el.toolBody.append(el.watchPane, el.scopePane, el.msgPane)

// ───────── parts ─────────
const editor = createEditor(el.editorHost, {
  onChange: (id, text) => onEdit(id, text),
  names: id => completionNames(id),
  members: (id, chain) => completionMembers(id, chain),
})
const scope = new Scope(el.scopePane, { onChange: () => { watch.syncScopeButtons(); persist() } })
const watch = new Watch(el.watchPane, {
  isScoped: p => scope.has(p),
  toggleScope: sym => { if (scope.has(sym.path)) scope.remove(sym.path); else { scope.add(sym); if (scene) selectTool('scope') } persist() },
  onWrite: () => { /* values are read back on the next refresh */ },
})

// ───────── small helpers ─────────
function toast(text: string, ms = 2600) {
  const t = h('div', { class: 'toast' }, text)
  el.toasts.append(t)
  setTimeout(() => t.remove(), ms)
}

function say(level: Msg['level'], text: string) {
  messages.push({ t: plc?.timeMs ?? 0, level, text })
  if (messages.length > 400) messages.splice(0, messages.length - 400)
  if ((level === 'error' || level === 'warn') && tool !== 'messages') unseenErrors++
  renderMessages()
  renderToolTabs()
}

function openDialog(build: (close: () => void) => HTMLElement, wide = false) {
  const prev = document.activeElement as HTMLElement | null
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); prev?.focus?.() }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
  const dialog = h('div', { class: 'dialog' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' })
  const overlay = h('div', { class: 'overlay', onmousedown: (e: Event) => { if (e.target === overlay) close() } }, dialog)
  dialog.append(build(close))
  document.body.append(overlay)
  document.addEventListener('keydown', onKey, true)
  const first = dialog.querySelector<HTMLElement>('input, textarea, select, button')
  first?.focus()
  return close
}

function confirmDialog(title: string, body: string, action: string, onYes: () => void) {
  openDialog(close => h('div', null,
    h('h2', null, title), h('p', null, body),
    h('div', { class: 'row end' },
      h('button', { class: 'btn', onclick: close }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: () => { close(); onYes() } }, action))))
}

async function copyText(text: string, okMessage: string) {
  try { await navigator.clipboard.writeText(text); toast(okMessage); return true } catch { return false }
}

const fileIndex = (name: string) => files.findIndex(f => f.name === name)
const activeFile = () => files[fileIndex(active)] ?? files[0]

// ───────── theme ─────────
function effectiveTheme(): 'light' | 'dark' {
  const t = document.documentElement.getAttribute('data-theme')
  if (t === 'light' || t === 'dark') return t
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
function paintThemeButton() {
  clear(el.theme)
  el.theme.append(icon(effectiveTheme() === 'dark' ? 'sun' : 'moon'))
}
function toggleTheme() {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark'
  document.documentElement.setAttribute('data-theme', next)
  pref('theme', next)
  paintThemeButton()
  scope.readColors()
}
{
  const saved = pref('theme')
  if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved)
  paintThemeButton()
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { paintThemeButton(); scope.readColors() })
  // a host page may switch the theme from outside
  new MutationObserver(() => { paintThemeButton(); scope.readColors() }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
}

// ───────── example menu ─────────
function paintPicker() {
  clear(el.pickerBtn)
  const ex = exampleId ? exampleById(exampleId) : null
  el.pickerBtn.append(icon('book'), h('span', { class: 'label' }, ex ? ex.title + (modified ? ' (edited)' : '') : 'My project'), icon('down'))
}
function toggleMenu(show?: boolean) {
  const open = show ?? el.menu.hidden
  el.menu.hidden = !open
  if (!open) return
  clear(el.menu)
  el.menu.append(h('div', { class: 'menu-title' }, 'With a machine to control'))
  for (const ex of EXAMPLES.filter(e => e.scene)) el.menu.append(menuItem(ex))
  el.menu.append(h('div', { class: 'menu-sep' }), h('div', { class: 'menu-title' }, 'Code only'))
  for (const ex of EXAMPLES.filter(e => !e.scene)) el.menu.append(menuItem(ex))
  if (!SANDBOX && import.meta.env.PROD && location.protocol !== 'file:') {
    el.menu.append(h('div', { class: 'menu-sep' }),
      h('a', { class: 'menu-item', role: 'menuitem', href: 'gateway/' }, h('b', null, 'FirstScan Gateway'), h('span', null, 'The control-room side: live tags, trends and alarms')))
  }
  ;(el.menu.querySelector('.current') as HTMLElement | null ?? el.menu.querySelector('button'))?.focus()
}
function menuItem(ex: Example) {
  return h('button', {
    class: 'menu-item' + (ex.id === exampleId ? ' current' : ''), role: 'menuitem',
    onclick: () => {
      toggleMenu(false)
      const go = () => loadExample(ex.id, true)
      if (modified) confirmDialog(`Open “${ex.title}”?`, 'The changes you made to the current project will be replaced. Use Export or Share first if you want to keep them.', 'Open example', go)
      else go()
    },
  }, h('b', null, ex.title), h('span', null, ex.blurb))
}
document.addEventListener('mousedown', e => { if (!el.menu.hidden && !(e.target as Element).closest('.picker')) toggleMenu(false) })
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !el.menu.hidden) { toggleMenu(false); el.pickerBtn.focus() } })

// ───────── project loading ─────────
function setProject(p: { files: ProjectFile[]; example: string | null; scene: SceneDef<any> | null; scope: string[]; active?: string; cycleMs?: number; modified: boolean }, autorun: boolean) {
  for (const f of files) editor.forget(f.name)
  files = p.files.map(f => ({ ...f }))
  exampleId = p.example
  modified = p.modified
  active = p.active && fileIndex(p.active) >= 0 ? p.active : files[0].name
  cycleMs = p.cycleMs ?? 10
  cycleSel.value = String(cycleMs)
  if (![...cycleSel.options].some(o => o.value === String(cycleMs))) { cycleMs = 10; cycleSel.value = '10' }
  plc = null
  messages.length = 0
  unseenErrors = 0
  mountScene(p.scene)
  scope.removeAll()
  scope.clearData()
  openFile(active)
  compile('load')
  if (plc) for (const path of p.scope) { const s = (plc as Plc).lookup(path); if (s) scope.add(s) }
  watch.syncScopeButtons()
  paintPicker()
  renderMessages()
  // a project with unit tests reports its results as messages
  selectTool(plc && readTests(plc) ? 'messages' : 'watch')
  setRunning(autorun && !!plc)
  persist()
}

function loadExample(id: string, autorun: boolean) {
  const ex = exampleById(id) ?? exampleById(DEFAULT_EXAMPLE)!
  setProject({ files: exampleFiles(ex), example: ex.id, scene: ex.scene ?? null, scope: ex.scope, modified: false }, autorun)
  // each example has its own address, so it can be linked to
  try { history.replaceState(null, '', location.pathname + location.search + '#' + ex.id) } catch { /* not allowed in some frames */ }
}

function persist() {
  const p: SavedProject = { v: 1, files, active, example: exampleId, scene: scene?.id ?? null, cycleMs, scope: scope.paths(), modified }
  saveLocal(p)
}
let persistTimer = 0
const persistSoon = () => { clearTimeout(persistTimer); persistTimer = window.setTimeout(persist, 600) }

// ───────── scene ─────────
function mountScene(def: SceneDef<any> | null) {
  view?.destroy()
  view = null
  model = null
  scene = def
  clear(el.sceneCard)
  el.sceneCard.hidden = !def
  scopeCard.hidden = !!def
  // without a machine the scope takes its place at the top
  if (def) el.toolBody.insertBefore(el.scopePane, el.msgPane); else scopeCard.append(el.scopePane)
  el.scopePane.hidden = def ? tool !== 'scope' : false
  if (!def) { if (tool === 'scope') tool = 'watch'; renderToolTabs(); return }
  const m: SceneModel = def.model()
  m.reset()
  model = m
  const stage = h('div', { class: 'scene-stage' })
  const goals = h('div', { class: 'goals', id: 'goals' })
  el.sceneCard.append(
    h('div', { class: 'scene-head' }, h('span', { class: 'scene-title' }, def.title), h('span', { class: 'scene-sub' }, 'Click the buttons and switches. Your code does the rest.')),
    h('div', { class: 'scene-body' }, stage, goals),
    h('div', { class: 'io-missing', id: 'io-missing', hidden: true }))
  const v: SceneView = def.view(stage, m)
  v.render()
  view = v
  renderGoals(true)
  renderToolTabs()
}

let goalsKey = ''
function renderGoals(force = false) {
  if (!model) return
  const host = document.getElementById('goals')
  if (!host) return
  const goals = model.goals()
  const key = goals.map(g => (g.done ? 1 : 0)).join('')
  if (!force && key === goalsKey) return
  const newlyDone = !force && goalsKey.length === key.length && [...key].some((c, i) => c === '1' && goalsKey[i] === '0')
  goalsKey = key
  clear(host)
  host.append(h('h3', null, 'Try this'))
  for (const g of goals) host.append(h('div', { class: 'goal' + (g.done ? ' done' : '') }, h('span', { class: 'box' }, icon('check')), h('span', null, g.text)))
  if (goals.length && goals.every(g => g.done)) host.append(h('div', { class: 'all-done' }, 'All done. Now change the code and see what breaks.'))
  if (newlyDone) {
    const done = goals.filter(g => g.done).length
    toast(done === goals.length ? 'All goals reached' : `Goal reached (${done} of ${goals.length})`)
  }
}

/** Which I/O names the machine uses, found by letting a fresh model take one step. */
function sceneIoNames(def: SceneDef<any>): { ins: string[]; outs: string[] } {
  const ins = new Set<string>(), outs = new Set<string>()
  const m: SceneModel = def.model()
  m.reset()
  const rec: SceneIo = { in: n => { ins.add(n) }, out: n => { outs.add(n); return false } }
  m.step(10, rec)
  return { ins: [...ins], outs: [...outs] }
}

function bindIo() {
  missingIo = []
  if (!plc || !plc.ok) { io = { in: () => {}, out: () => false }; return }
  const byKey = new Map(plc.io.map(p => [p.key, p]))
  // a machine also accepts plain variables with the right name, for projects without AT addresses
  const find = (name: string) => byKey.get(name.toLowerCase())?.sym ?? plc!.lookup(name)
  const cache = new Map<string, Sym | null>()
  const get = (name: string) => { let s = cache.get(name); if (s === undefined) { s = find(name) ?? null; cache.set(name, s) } return s }
  io = {
    in: (name, v) => { const s = get(name); if (s?.set) s.set(v) },
    out: name => { const s = get(name); return s ? s.get() : false },
  }
  if (scene) {
    const names = sceneIoNames(scene)
    missingIo = [...names.ins, ...names.outs].filter(n => !get(n))
  }
  const bar = document.getElementById('io-missing')
  if (bar) {
    bar.hidden = missingIo.length === 0
    bar.textContent = missingIo.length ? `Not connected: ${missingIo.join(', ')}. Declare ${missingIo.length > 1 ? 'them' : 'it'} in a global variable list (for example ${missingIo[0]} AT %${/^b(start|stop|estop|overload|button|run|sensor|pusherhome|pusherout|levelmax)|raw$/i.test(missingIo[0]) ? 'I' : 'Q'}* : BOOL;).` : ''
  }
}

// ───────── compiling ─────────
let compileTimer = 0
function onEdit(id: string, text: string) {
  const f = files[fileIndex(id)]
  if (!f || f.text === text) return
  f.text = text
  if (!modified) { modified = true; paintPicker() }
  clearTimeout(compileTimer)
  compileTimer = window.setTimeout(() => compile('edit'), 320)
  editor.setInline(null)
  persistSoon()
}

function compile(reason: 'load' | 'edit') {
  const next = new Plc(files.map(f => ({ name: f.name + '.st', text: f.text })), { cycleMs })
  diags = next.diags
  compileOk = next.ok
  const hasEntry = next.entry.length > 0
  if (next.ok && !hasEntry) {
    diags = [...diags, { severity: 'warning', msg: 'There is no PROGRAM, so nothing runs. Add a PROGRAM MAIN that calls your function blocks.', file: Math.max(0, fileIndex(active)), pos: 0, end: 1, line: 1, col: 1 }]
  }
  if (next.ok) {
    const old = plc
    const online = reason === 'edit' && !!old && old.ok && old.cycle > 0 && !old.fault
    if (online) {
      const st = next.adopt(old!)
      plc = next
      if (running) toast('Online change: the new code is running and the values were kept')
      say('sys', `Online change. ${st.kept} values kept${st.reinit.length ? `; started fresh: ${st.reinit.slice(0, 6).join(', ')}${st.reinit.length > 6 ? ' …' : ''}` : ''}.`)
    } else {
      const afterFault = reason === 'edit' && !!old?.fault
      plc = next
      model?.reset()
      scope.clearData()
      if (afterFault) say('sys', 'The code was changed after a fault: the PLC starts again from its start values.')
    }
    plcTexts = new Map(files.map(f => [f.name, f.text]))
    logSeen = plc.log.length
    bindIo()
    watch.setPlc(plc)
    scope.rebind(p => plc!.lookup(p))
    editor.setFault(null)
  } else if (!plc) {
    watch.setPlc(null, 'The variables appear here once the code compiles without errors.')
  }
  renderProblems()
  renderTabs()
  paintDiagnostics()
  paintStatus()
}

function paintDiagnostics() {
  const idx = fileIndex(active)
  editor.setDiagnostics(diags.filter(d => d.file === idx))
}

// ───────── running ─────────
function setRunning(on: boolean) {
  if (on && !plc) { toast('Fix the errors first: the code has to compile before it can run'); on = false }
  if (on && plc?.fault) resetPlc(false)
  running = on
  paintStatus()
}

function stepClick() {
  if (!plc) return
  running = false
  if (plc.fault) resetPlc(false)
  stepOnce()
  refreshUi(true)
  paintStatus()
}

function resetPlc(stop: boolean) {
  if (!plc) return
  // start again from the code as it is now
  plc.reset()
  model?.reset()
  scope.clearData()
  logSeen = 0
  editor.setFault(null)
  bindIo()
  watch.setPlc(plc)
  scope.rebind(p => plc!.lookup(p))
  if (stop) running = false
  renderProblems()
  renderGoals(true)
  refreshUi(true)
  paintStatus()
}

function setCycle(ms: number) {
  cycleMs = ms
  if (plc) plc.cycleMs = ms
  persistSoon()
}

function stepOnce() {
  const p = plc!
  model?.step(p.cycleMs, io)
  p.scan()
  scope.sample(p.timeMs)
  if (p.fault) onFault()
}

function onFault() {
  const f = plc!.fault!
  running = false
  const fileName = files[f.file]?.name ?? ''
  say('error', `The PLC stopped${fileName ? ` in ${fileName}, line ${f.line}` : ''}: ${f.msg}`)
  if (f.file >= 0 && files[f.file]) {
    if (active !== files[f.file].name) openFile(files[f.file].name)
    if (plcTexts.get(files[f.file].name) === files[f.file].text) { editor.setFault(f.pos); editor.goto(f.pos) }
  }
  renderProblems()
  paintStatus()
}

function paintStatus() {
  const p = plc
  let cls = 'stop', text = 'STOP'
  if (!p) { cls = 'stop'; text = 'ERROR' }
  else if (p.fault) { cls = 'stop'; text = 'FAULT' }
  else if (running) { cls = 'run'; text = 'RUN' }
  else if (p.cycle > 0) { cls = 'pause'; text = 'PAUSED' }
  el.pill.className = 'pill ' + cls
  el.pill.textContent = text
  clear(el.run)
  el.run.classList.toggle('pause', running)
  el.run.append(icon(running ? 'pause' : 'play'), h('span', { class: 'txt' }, running ? 'Pause' : 'Run'))
  el.run.title = running ? 'Pause the PLC (Ctrl+Enter)' : 'Run the PLC (Ctrl+Enter)'
  paintCount()
}
function paintCount() {
  const p = plc
  const text = p ? `cycle ${p.cycle.toLocaleString('en-US')} · ${(p.timeMs / 1000).toFixed(2)} s` : ''
  if (el.count.textContent !== text) el.count.textContent = text
}

// ───────── tabs and files ─────────
function openFile(name: string) {
  const f = files[fileIndex(name)]
  if (!f) return
  active = f.name
  editor.open(f.name, f.text, !!f.readOnly)
  el.note.hidden = !f.readOnly
  if (f.readOnly) { clear(el.note); el.note.append(icon('lock'), 'This list is wired to the machine, so it cannot be edited. Use its names in your code.') }
  renderTabs()
  paintDiagnostics()
  paintInline(true)
  if (plc?.fault && files[plc.fault.file]?.name === f.name && plcTexts.get(f.name) === f.text) editor.setFault(plc.fault.pos)
}

function renderTabs() {
  clear(el.tabs)
  files.forEach((f, i) => {
    const errs = diags.filter(d => d.file === i)
    const dot = errs.some(d => d.severity === 'error') ? h('span', { class: 'dot', title: 'This file has errors' }) : errs.length ? h('span', { class: 'dot warn', title: 'This file has warnings' }) : null
    const tab = h('button', {
      class: 'tab' + (f.name === active ? ' active' : ''), role: 'tab', 'aria-selected': String(f.name === active),
      title: f.readOnly ? `${f.name} (read-only)` : `${f.name}. Double-click to rename`,
      onclick: () => { if (f.name !== active) openFile(f.name) },
      ondblclick: () => { if (!f.readOnly) renameFile(f, tab) },
    }, f.readOnly ? icon('lock') : null, h('span', null, f.name), dot,
      !f.readOnly && files.filter(x => !x.readOnly).length > 1 && f.name === active
        ? h('span', { class: 'x', role: 'button', tabindex: 0, title: `Delete ${f.name}`, 'aria-label': `Delete ${f.name}`, onclick: (e: Event) => { e.stopPropagation(); deleteFile(f) } }, icon('close')) : null)
    el.tabs.append(tab)
  })
  el.tabs.append(h('button', { class: 'btn ghost icon-only small tab-add', title: 'Add a file', 'aria-label': 'Add a file', onclick: () => newFileDialog() }, icon('plus')))
}

const validName = (name: string, except?: ProjectFile): string | null => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return 'Use letters, digits and _ only, and start with a letter.'
  if (files.some(f => f !== except && f.name.toLowerCase() === name.toLowerCase())) return `There is already a file called ${name}.`
  return null
}

function renameFile(f: ProjectFile, tab: HTMLElement) {
  const input = h('input', { class: 'tab-rename', id: 'tab-rename', value: f.name, 'aria-label': 'New file name', spellcheck: false })
  const finish = (commit: boolean) => {
    const name = input.value.trim()
    if (commit && name !== f.name) {
      const err = validName(name, f)
      if (err) { toast(err); renderTabs(); return }
      editor.forget(f.name)
      const wasActive = active === f.name
      f.name = name
      if (wasActive) { active = name; editor.open(name, f.text, false) }
      modified = true
      paintPicker()
      compile('edit')
      persist()
    }
    renderTabs()
  }
  input.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); e.stopPropagation() })
  input.addEventListener('blur', () => finish(true))
  input.addEventListener('click', e => e.stopPropagation())
  clear(tab)
  tab.append(input)
  input.focus()
  input.select()
}

function deleteFile(f: ProjectFile) {
  confirmDialog(`Delete ${f.name}?`, 'The file and its code are removed from this project.', 'Delete', () => {
    const i = fileIndex(f.name)
    files.splice(i, 1)
    editor.forget(f.name)
    modified = true
    openFile(files[Math.max(0, i - 1)].name)
    paintPicker()
    compile('edit')
    persist()
  })
}

const TEMPLATES: { id: string; title: string; hint: string; name: string; make: (n: string) => string }[] = [
  { id: 'fb', title: 'Function block', hint: 'Has its own memory', name: 'FB_New', make: n => `FUNCTION_BLOCK ${n}\nVAR_INPUT\n    bEnable : BOOL;\nEND_VAR\nVAR_OUTPUT\n    bDone : BOOL;\nEND_VAR\nVAR\nEND_VAR\n\nbDone := bEnable;\nEND_FUNCTION_BLOCK\n` },
  { id: 'fn', title: 'Function', hint: 'Returns one value', name: 'F_New', make: n => `FUNCTION ${n} : REAL\nVAR_INPUT\n    fIn : REAL;\nEND_VAR\n\n${n} := fIn;\nEND_FUNCTION\n` },
  { id: 'prg', title: 'Program', hint: 'Call it from MAIN', name: 'PRG_New', make: n => `PROGRAM ${n}\nVAR\nEND_VAR\n\nEND_PROGRAM\n` },
  { id: 'gvl', title: 'Global variables', hint: 'Seen everywhere', name: 'GVL', make: () => `VAR_GLOBAL\n    nExample : INT;\nEND_VAR\n` },
  { id: 'struct', title: 'Struct', hint: 'A group of values', name: 'ST_New', make: n => `TYPE ${n} :\nSTRUCT\n    fValue : REAL;\n    bValid : BOOL;\nEND_STRUCT\nEND_TYPE\n` },
  { id: 'enum', title: 'Enum', hint: 'Named states', name: 'E_New', make: n => `TYPE ${n} :\n(\n    Idle,\n    Running,\n    Done\n);\nEND_TYPE\n` },
]
function newFileDialog() {
  openDialog(close => {
    let sel = TEMPLATES[0]
    const nameInput = h('input', { class: 'text-input', id: 'new-name', value: sel.name, spellcheck: false })
    const err = h('div', { class: 'form-err' })
    const grid = h('div', { class: 'choice-grid' })
    const paint = () => {
      clear(grid)
      for (const t of TEMPLATES) grid.append(h('button', { class: 'choice' + (t === sel ? ' sel' : ''), onclick: () => { if (TEMPLATES.some(x => x.name === nameInput.value)) nameInput.value = t.name; sel = t; paint() } }, h('b', null, t.title), h('span', null, t.hint)))
    }
    paint()
    const create = () => {
      const name = nameInput.value.trim()
      const e = validName(name)
      if (e) { err.textContent = e; return }
      files.push({ name, text: sel.make(name) })
      modified = true
      close()
      openFile(name)
      paintPicker()
      compile('edit')
      persist()
      editor.focus()
    }
    nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') create() })
    return h('div', null,
      h('h2', null, 'Add a file'),
      h('label', { class: 'block' }, 'What kind?'), grid,
      h('label', { class: 'block', for: 'new-name' }, 'Name'), nameInput, err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', onclick: create }, 'Add file')))
  })
}

// ───────── problems ─────────
function renderProblems() {
  clear(el.problems)
  const errors = diags.filter(d => d.severity === 'error'), warns = diags.filter(d => d.severity === 'warning')
  const fault = plc?.fault
  let cls = 'ok', text = 'No problems'
  if (errors.length) { cls = 'bad'; text = `${errors.length} error${errors.length > 1 ? 's' : ''}` + (warns.length ? `, ${warns.length} warning${warns.length > 1 ? 's' : ''}` : '') }
  else if (warns.length) { cls = 'warn'; text = `${warns.length} warning${warns.length > 1 ? 's' : ''}` }
  else if (fault) { cls = 'bad'; text = 'The code compiles, but it stopped while running' }
  const head = h('div', { class: 'problems-head ' + cls }, icon(errors.length || fault ? 'error' : warns.length ? 'warn' : 'check'), text)
  if (errors.length && plc && plc.cycle > 0 && !plc.fault) head.append(h('span', { class: 'note' }, 'The PLC keeps running the last version that compiled.'))
  el.problems.append(head)
  if (fault) {
    const fileName = files[fault.file]?.name
    el.problems.append(h('div', { class: 'fault', role: 'alert' },
      h('b', null, `PLC STOPPED${fileName ? ` · ${fileName}, line ${fault.line}` : ''}`), fault.msg,
      h('div', { class: 'actions' },
        fileName ? h('button', { class: 'btn small', onclick: () => { openFile(fileName); editor.goto(fault.pos) } }, 'Show the line') : null,
        h('button', { class: 'btn small', onclick: () => { resetPlc(false); setRunning(true) } }, 'Reset and run again'))))
  }
  if (diags.length) {
    const list = h('div', { class: 'problems-list' })
    for (const d of diags.slice(0, 200)) {
      const f = files[d.file]
      list.append(h('button', { class: 'problem ' + d.severity, onclick: () => { if (f) { if (active !== f.name) openFile(f.name); editor.goto(d.pos, d.end) } } },
        icon(d.severity === 'error' ? 'error' : 'warn'), h('span', null, d.msg), h('span', { class: 'where' }, `${f?.name ?? ''}:${d.line}`)))
    }
    if (diags.length > 200) list.append(h('div', { class: 'empty' }, `…and ${diags.length - 200} more.`))
    el.problems.append(list)
  }
}

// ───────── tools: watch, scope, messages ─────────
function renderToolTabs() {
  clear(el.toolTabs)
  const tabs: [typeof tool, string][] = scene ? [['watch', 'Watch'], ['scope', 'Scope'], ['messages', 'Messages']] : [['watch', 'Watch'], ['messages', 'Messages']]
  for (const [id, label] of tabs) {
    el.toolTabs.append(h('button', { class: 'tool-tab' + (tool === id ? ' active' : ''), role: 'tab', 'aria-selected': String(tool === id), onclick: () => selectTool(id) },
      label, id === 'messages' && unseenErrors ? h('span', { class: 'badge' }, String(unseenErrors)) : null))
  }
  if (!scene) el.toolTabs.prepend()
}
function selectTool(id: typeof tool) {
  if (id === 'scope' && !scene) id = 'watch'
  tool = id
  if (id === 'messages') { unseenErrors = 0; renderMessages() }
  el.watchPane.hidden = id !== 'watch'
  el.msgPane.hidden = id !== 'messages'
  if (scene) el.scopePane.hidden = id !== 'scope'
  scope.markDirty()
  renderToolTabs()
  if (id === 'watch') watch.refresh(true)
}
function renderMessages() {
  const list = el.msgPane.firstElementChild as HTMLElement
  clear(list)
  if (!messages.length) { list.append(h('div', { class: 'empty' }, h('p', null, 'Messages from your code show up here.'), h('p', null, "Write one with ADSLOGSTR(ADSLOG_MSGTYPE_HINT, 'Counter is %s', INT_TO_STRING(nCount));"))); return }
  for (const m of messages) {
    list.append(h('div', { class: 'msg ' + m.level },
      h('span', { class: 't' }, (m.t / 1000).toFixed(2) + ' s'),
      icon(m.level === 'error' ? 'error' : m.level === 'warn' ? 'warn' : m.level === 'sys' ? 'info' : 'flag'),
      h('span', { class: 'body' }, m.text)))
  }
  list.scrollTop = list.scrollHeight
}
function drainLog() {
  if (!plc) return
  if (plc.log.length < logSeen) logSeen = 0
  if (plc.log.length === logSeen) return
  const fresh = plc.log.slice(logSeen)
  logSeen = plc.log.length
  for (const l of fresh.slice(-60)) messages.push({ t: l.timeMs, level: l.level, text: l.msg })
  if (messages.length > 400) messages.splice(0, messages.length - 400)
  if (tool !== 'messages') unseenErrors += fresh.filter(l => l.level !== 'hint').length
  if (tool === 'messages') renderMessages()
  renderToolTabs()
}

// ───────── inline values in the editor ─────────
let inlineKey = ''
function paintInline(force = false) {
  const p = plc
  const f = activeFile()
  if (!p || !f || plcTexts.get(f.name) !== f.text || p.cycle === 0) {
    if (inlineKey !== '') { inlineKey = ''; editor.setInline(null) }
    return
  }
  const idx = fileIndex(f.name)
  const vp = editor.view.viewport
  const out: InlineValue[] = []
  const seen = new Set<string>()
  let key = ''
  for (const pr of p.probes) {
    if (pr.file !== idx || pr.end < vp.from || pr.end > vp.to) continue
    let v: any
    try { v = pr.get() } catch { continue }
    if (v === undefined) continue
    // the same expression twice on one line is shown once
    const line = editor.view.state.doc.lineAt(Math.min(pr.end, editor.view.state.doc.length)).number
    const id = line + ':' + f.text.slice(pr.pos, pr.end).toLowerCase()
    if (seen.has(id)) continue
    seen.add(id)
    const t = pr.t
    let text = formatValue(t, v)
    if (text.length > 22) text = text.slice(0, 21) + '…'
    out.push({ pos: pr.end, text, on: t.k === 'bool' && v === true, off: t.k === 'bool' && v === false })
    key += pr.end + '=' + text + ';'
  }
  if (!force && key === inlineKey) return
  inlineKey = key
  editor.setInline(out)
}

// ───────── completion ─────────
function completionNames(fileId: string): NameInfo[] {
  const p = plc
  const out: NameInfo[] = []
  const seen = new Set<string>()
  const add = (label: string, type: string, detail?: string, info?: string) => { const k = label.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push({ label, type, detail, info }) } }
  if (p?.ok) {
    const c = p.c
    const idx = fileIndex(fileId) + c.systemFiles
    for (const pou of [...c.pous.values(), ...c.funcs.values()]) {
      if (pou.file === idx) {
        for (const v of pou.allVars) add(v.raw, 'variable', typeName(v.type), v.decl.comment)
        for (const v of pou.fn?.vars ?? []) add(v.raw, 'variable', typeName(v.type), v.decl.comment)
        for (const m of pou.ownMethods) { add(m.raw, 'method'); for (const v of m.vars) add(v.raw, 'variable', typeName(v.type)) }
        for (const pr of pou.ownProps) add(pr.raw, 'property', typeName(pr.type))
      }
    }
    for (const g of c.gvls) { if (!g.system) add(g.raw, 'namespace', 'global variables'); for (const v of g.vars) if (!v.raw.startsWith('_') || !g.system) add(v.raw, v.constant ? 'constant' : 'variable', typeName(v.type), v.decl.comment) }
    for (const pou of c.pous.values()) add(pou.raw, pou.kind === 'program' ? 'namespace' : 'class', pou.kind === 'program' ? 'PROGRAM' : 'FUNCTION_BLOCK')
    for (const fn of c.funcs.values()) add(fn.raw, 'function', fn.fn ? typeName(fn.fn.retType) : '')
    for (const [, t] of c.types) if (t.k === 'struct' || t.k === 'enum' || t.k === 'itf') add(t.raw, t.k === 'enum' ? 'enum' : 'class', t.k === 'struct' ? 'STRUCT' : t.k === 'enum' ? 'enum' : 'INTERFACE')
  }
  for (const n of builtinNames()) add(n.toUpperCase(), 'function')
  // the libraries are only compiled in once a project uses them, so offer their names from the start
  for (const lib of LIBRARIES) for (const n of lib.rawNames) add(n, /^(F_|[A-Z0-9_]+$)/.test(n) && !/^(MC_|FB_|RTC|PROFILER|NT_)/.test(n) ? 'function' : 'class', lib.covers[lib.covers.length > 1 ? 1 : 0])
  for (const n of ['INT_TO_REAL', 'REAL_TO_INT', 'INT_TO_STRING', 'REAL_TO_STRING', 'BOOL_TO_INT', 'TIME_TO_STRING', 'TO_INT', 'TO_REAL', 'TO_STRING', 'DINT_TO_REAL', 'LREAL_TO_REAL', 'INT_TO_DINT', 'STRING_TO_INT']) add(n, 'function')
  return out
}

function completionMembers(fileId: string, chain: string): NameInfo[] {
  const p = plc
  if (!p?.ok) return []
  const c = p.c
  const idx = fileIndex(fileId) + c.systemFiles
  const parts = chain.replace(/\[[^\]]*\]/g, '[]').replace(/\^/g, '').split('.')
  const first = parts[0].replace(/\[\]/g, '').toLowerCase()
  const strip = (t: Type, part: string): Type => { let depth = (part.match(/\[\]/g) ?? []).length; while (depth-- > 0 && t.k === 'array') t = t.elem; while (t.k === 'pointer' || t.k === 'ref') t = t.to; return t }
  const pouMembers = (pou: PouInfo, outside: boolean): NameInfo[] => [
    ...pou.allVars.filter(v => !v.hidden && (!outside || v.section !== 'var_temp')).map(v => ({ label: v.raw, type: 'variable', detail: typeName(v.type), info: v.decl.comment })),
    ...[...pou.methods.values()].map(m => ({ label: m.raw, type: 'method', detail: m.retType.k === 'void' ? '' : typeName(m.retType) })),
    ...[...pou.props.values()].map(pr => ({ label: pr.raw, type: 'property', detail: typeName(pr.type) })),
  ]
  const membersOf = (t: Type): NameInfo[] => {
    if (t.k === 'struct') return t.fields.map(f => ({ label: f.raw, type: 'variable', detail: typeName(f.type), info: f.decl.comment }))
    if (t.k === 'fb') return pouMembers(t.pou, true)
    if (t.k === 'itf') return [...[...t.info.methods.values()].map(m => ({ label: m.raw, type: 'method' })), ...[...t.info.props.values()].map(pr => ({ label: pr.raw, type: 'property' }))]
    return []
  }
  let t: Type | null = null
  // start: a local variable, a global, or something with a name of its own
  for (const pou of [...c.pous.values(), ...c.funcs.values()]) {
    if (pou.file !== idx) continue
    const v = pou.byName.get(first) ?? pou.fn?.byName.get(first) ?? pou.ownMethods.flatMap(m => m.vars).find(x => x.name === first)
    if (v) { t = v.type; break }
  }
  if (!t) for (const g of c.gvls) { const v = g.byName.get(first); if (v) { t = v.type; break } }
  if (!t) {
    const g = c.gvlByName.get(first)
    if (g && parts.length === 1) return g.vars.map(v => ({ label: v.raw, type: 'variable', detail: typeName(v.type), info: v.decl.comment }))
    const pou = c.pous.get(first)
    if (pou && pou.kind === 'program') { if (parts.length === 1) return pouMembers(pou, true); t = pou.type }
    const ty = c.types.get(first)
    if (ty?.k === 'enum' && parts.length === 1) return [...ty.members.values()].map(m => ({ label: m.raw, type: 'enum', detail: String(m.value), info: m.comment }))
    if (g && parts.length > 1) { const v = g.byName.get(parts[1].replace(/\[\]/g, '').toLowerCase()); if (v) { t = v.type; parts.splice(0, 1) } }
    if (first === 'this' || first === 'super') { const own = [...c.pous.values()].find(x => x.file === idx && x.kind === 'fb'); if (own) t = own.type }
  }
  if (!t) return []
  t = strip(t, parts[0])
  for (let i = 1; i < parts.length; i++) {
    const name = parts[i].replace(/\[\]/g, '').toLowerCase()
    let next: Type | null = null
    if (t.k === 'struct') next = t.byName.get(name)?.type ?? null
    else if (t.k === 'fb') next = t.pou.byName.get(name)?.type ?? t.pou.props.get(name)?.type ?? null
    if (!next) return []
    t = strip(next, parts[i])
  }
  return membersOf(t)
}

// ───────── share, import, export, about ─────────
function shareProject() {
  const data = encodeProject({ v: 1, files, example: exampleId, scene: scene?.id ?? null, cycleMs, scope: scope.paths() })
  const url = location.origin + location.pathname + '#p=' + data
  try { history.replaceState(null, '', '#p=' + data) } catch { /* ignore */ }
  copyText(url, 'Link copied. Anyone who opens it gets this project, running.').then(ok => {
    if (ok) return
    openDialog(close => {
      const input = h('input', { class: 'text-input', id: 'share-link', value: url, readonly: true, onfocus: (e: Event) => (e.target as HTMLInputElement).select() })
      return h('div', null, h('h2', null, 'Link to this project'), h('p', null, 'Copy this address. Anyone who opens it gets your code, running.'), input, h('div', { class: 'row end' }, h('button', { class: 'btn primary', onclick: close }, 'Done')))
    })
  })
  if (url.length > 8000) toast('This project makes a very long link. Some chat apps cut long links off.', 5000)
}

function exportDialog() {
  const tc = exportTwinCat(files)
  openDialog(close => {
    const area = h('textarea', { class: 'text-area', id: 'export-text', readonly: true, spellcheck: false, 'aria-label': 'File contents' })
    const pick = h('select', { class: 'select', id: 'export-pick', 'aria-label': 'File to show', style: { flex: '1 1 220px' } },
      h('option', { value: '__text' }, 'All code as plain Structured Text'),
      ...tc.map((f, i) => h('option', { value: i }, f.path)))
    const show = () => { area.value = pick.value === '__text' ? asPlainText(files) : tc[+pick.value].xml }
    pick.addEventListener('change', show)
    show()
    const name = (exampleId ?? 'project').replace(/[^a-z0-9_-]/gi, '')
    return h('div', null,
      h('h2', null, 'Export'),
      h('p', null, SANDBOX
        ? 'Pick a file, copy it and save it under the name shown. TwinCAT opens these with Add > Existing Item.'
        : 'Download everything as TwinCAT files and add them to a PLC project with Add > Existing Item. Or copy a single file below.'),
      SANDBOX ? null : h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => { download(`firstscan-${name}.zip`, zipTwinCat(tc), 'application/zip'); toast(`${tc.length} TwinCAT files downloaded`); close() } }, icon('download'), `Download ${tc.length} TwinCAT files (.zip)`),
        h('button', { class: 'btn', onclick: () => { download(`firstscan-${name}.st`, asPlainText(files), 'text/plain'); close() } }, 'Download as .st')),
      h('div', { class: 'row' }, pick, h('button', { class: 'btn', onclick: () => copyText(area.value, 'Copied').then(ok => { if (!ok) { area.focus(); area.select(); toast('Press Ctrl+C to copy') } }) }, icon('copy'), 'Copy')),
      h('div', { style: { marginTop: '8px' } }, area),
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: close }, 'Close')))
  }, true)
}

function takeIncoming(incoming: Incoming[]) {
  if (!incoming.length) { toast('No TwinCAT or .st files found in what you dropped'); return }
  const r = importFiles(incoming)
  if (!r.files.length) { toast(r.notes[0] ?? 'None of these files could be read'); return }
  const apply = (replace: boolean) => {
    let next: ProjectFile[]
    if (replace) next = r.files
    else {
      next = files.map(f => ({ ...f }))
      for (const f of r.files) {
        const i = next.findIndex(x => x.name.toLowerCase() === f.name.toLowerCase())
        if (i >= 0) { if (!next[i].readOnly) next[i] = f } else next.push(f)
      }
    }
    const first = r.files.find(f => /^main$/i.test(f.name)) ?? r.files[0]
    setProject({ files: next, example: replace ? null : exampleId, scene: replace ? null : scene, scope: replace ? [] : scope.paths(), active: first.name, cycleMs, modified: true }, false)
    toast(`${r.files.length} file${r.files.length > 1 ? 's' : ''} opened`)
    for (const n of r.notes.slice(0, 12)) say('warn', n)
    if (r.notes.length > 12) say('warn', `…and ${r.notes.length - 12} more notes.`)
    if (r.notes.length) selectTool('messages')
  }
  if (!modified || r.files.length > 3) apply(true)
  else openDialog(close => h('div', null,
    h('h2', null, `Open ${r.files.length} file${r.files.length > 1 ? 's' : ''}`),
    h('p', null, 'Add them to the project you are working on, or start a new project with only these files?'),
    h('div', { class: 'row end' },
      h('button', { class: 'btn', onclick: close }, 'Cancel'),
      h('button', { class: 'btn', onclick: () => { close(); apply(true) } }, 'New project'),
      h('button', { class: 'btn primary', onclick: () => { close(); apply(false) } }, 'Add to this project'))))
}
el.fileInput.addEventListener('change', async () => {
  const list = Array.from(el.fileInput.files ?? [])
  const incoming: Incoming[] = []
  for (const f of list) incoming.push({ path: f.name, text: await f.text() })
  el.fileInput.value = ''
  takeIncoming(incoming)
})
{
  let veil: HTMLElement | null = null
  let depth = 0
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); depth++; if (!veil) { veil = h('div', { class: 'drop-veil' }, 'Drop TwinCAT files or a whole project folder'); document.body.append(veil) } })
  window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault() })
  window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; depth--; if (depth <= 0) { depth = 0; veil?.remove(); veil = null } })
  window.addEventListener('drop', async e => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth = 0; veil?.remove(); veil = null
    if (e.dataTransfer) takeIncoming(await readDrop(e.dataTransfer))
  })
}

function aboutDialog() {
  openDialog(close => h('div', null,
    h('h2', null, 'FirstScan runs Structured Text in your browser'),
    h('p', null, 'Write PLC code the way you would in TwinCAT 3, press Run and watch it scan. Nothing is installed and nothing leaves your computer: the code is compiled and run right here on this page.'),
    h('div', { class: 'two-col' },
      h('div', null,
        h('h3', null, 'What works'),
        h('ul', null,
          h('li', null, 'Programs, function blocks, functions, methods, properties, actions'),
          h('li', null, 'EXTENDS, IMPLEMENTS, interfaces, THIS^ and SUPER^'),
          h('li', null, 'Structs, enums, arrays, strings, pointers and references'),
          h('li', null, 'TON, TOF, TP, R_TRIG, F_TRIG, CTU, CTD, CTUD, SR, RS'),
          h('li', null, 'Whole numbers that wrap at their real width, REAL at single precision'),
          h('li', null, 'Editing while it runs keeps the values, like an online change'),
          h('li', null, 'Opening and writing .TcPOU, .TcGVL, .TcDUT and .TcIO files'))),
      h('div', null,
        h('h3', null, 'What does not'),
        h('ul', null,
          h('li', null, 'Ladder, function block diagram, SFC and CFC'),
          h('li', null, 'Raw memory: MEMCPY, pointer arithmetic, a UNION that overlays its members'),
          h('li', null, 'Beckhoff libraries beyond the basics of Tc2_Standard and Tc2_System, so no motion, no fieldbus, no ADS'),
          h('li', null, 'ARRAY[*] and several tasks'),
          h('li', null, '64-bit whole numbers are exact only up to 2^53')))),
    h('h3', null, 'Good to know'),
    h('p', null, 'The cycle time is simulated: every cycle takes exactly the time you set, with no jitter. Where a real PLC would silently overwrite memory (an array index out of range, say), FirstScan stops and tells you the line.'),
    h('p', null, 'When you edit running code, all variables keep their values. One difference from TwinCAT: if you edit the start value of a variable, that variable takes the new value at once.'),
    h('p', null, 'Use it to learn, to try an idea, or to show someone a running example. Test on the real controller before anything moves a machine.'),
    h('p', { style: { fontSize: '12px' } }, 'FirstScan is an independent project by Crossthread. It is not affiliated with or endorsed by Beckhoff Automation. TwinCAT is a registered trademark of Beckhoff Automation GmbH.'),
    h('div', { class: 'row end' }, h('button', { class: 'btn primary', onclick: close }, 'Close'))), true)
}

// ───────── splitter ─────────
{
  const saved = pref('split')
  if (saved) el.main.style.setProperty('--split', saved)
  splitter.addEventListener('pointerdown', e => {
    splitter.setPointerCapture(e.pointerId)
    splitter.classList.add('drag')
    const move = (ev: PointerEvent) => {
      const r = el.main.getBoundingClientRect()
      const pct = Math.max(24, Math.min(72, ((ev.clientX - r.left) / r.width) * 100))
      el.main.style.setProperty('--split', pct.toFixed(1) + '%')
      scope.markDirty()
    }
    const up = () => {
      splitter.classList.remove('drag')
      splitter.removeEventListener('pointermove', move)
      pref('split', el.main.style.getPropertyValue('--split'))
    }
    splitter.addEventListener('pointermove', move)
    splitter.addEventListener('pointerup', up, { once: true })
    splitter.addEventListener('pointercancel', up, { once: true })
  })
}

// ───────── keyboard ─────────
window.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey
  if (mod && e.key === 'Enter') { e.preventDefault(); setRunning(!running) }
  else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); persist(); toast('Saved in this browser. Use Share or Export to keep a copy') }
})

// ───────── the loop ─────────
let last = performance.now()
let acc = 0
let lastUi = 0
function refreshUi(force = false) {
  paintCount()
  if (tool === 'watch') watch.refresh(force)
  paintInline(force)
  renderGoals()
  drainLog()
}
function frame(now: number) {
  const dt = Math.min(250, now - last)
  last = now
  const p = plc
  if (running && p && !p.fault) {
    acc += dt * speed
    let n = Math.floor(acc / p.cycleMs)
    acc -= n * p.cycleMs
    // never spend more than about one frame computing
    const cap = Math.max(1, Math.ceil((40 * Math.max(1, speed)) / p.cycleMs))
    if (n > cap) { n = cap; acc = 0 }
    const t0 = performance.now()
    for (let i = 0; i < n; i++) {
      stepOnce()
      if (p.fault) break
      if ((i & 15) === 15 && performance.now() - t0 > 24) { acc = 0; break }
    }
  }
  view?.render()
  if (now - lastUi > 90) { lastUi = now; refreshUi() }
  scope.draw()
  requestAnimationFrame(frame)
}

// ───────── start ─────────
function start() {
  const hash = location.hash.slice(1)
  if (hash.startsWith('p=')) {
    const p = decodeProject(hash.slice(2))
    if (p) {
      setProject({ files: p.files, example: p.example ?? null, scene: sceneById(p.scene ?? undefined) ?? null, scope: p.scope ?? [], cycleMs: p.cycleMs, modified: true }, true)
      requestAnimationFrame(frame)
      return
    }
    toast('This link could not be read. Here is an example instead.', 5000)
  } else if (hash && exampleById(hash)) {
    loadExample(hash, true)
    requestAnimationFrame(frame)
    return
  }
  const saved = loadLocal()
  if (saved && saved.modified) {
    setProject({ files: saved.files, example: saved.example ?? null, scene: sceneById(saved.scene ?? undefined) ?? null, scope: saved.scope ?? [], active: saved.active, cycleMs: saved.cycleMs, modified: true }, true)
  } else {
    loadExample(saved?.example && exampleById(saved.example) ? saved.example : DEFAULT_EXAMPLE, true)
  }
  requestAnimationFrame(frame)
}
window.addEventListener('hashchange', () => {
  const hash = location.hash.slice(1)
  if (hash && hash !== exampleId && exampleById(hash) && !modified) loadExample(hash, true)
})
start()
