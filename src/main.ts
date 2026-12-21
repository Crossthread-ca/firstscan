import '@fontsource-variable/manrope'
import '@fontsource-variable/jetbrains-mono'
import './style.css'
import './robot/robot.css'

import type { Diagnostic } from './engine/ast'
import { builtinNames } from './engine/builtins'
import { LIBRARIES } from './engine/libs'
import { Plc, type Sym } from './engine/plc'
import { SaveError } from './engine/tcsave'
import { hasRealTcUnit, readTests, runTests, type TestRun } from './engine/tcunit'
import { formatValue, typeName, type PouInfo, type Type } from './engine/types'
import { EXAMPLES, exampleById, exampleFiles, sceneById, type Example, type ProjectFile } from './examples'
import { canPickFolder, ChangedOnDisk, FolderDisk, lastFolder, rememberFolder, servedByIde, ServerDisk, type Disk } from './ide/disk'
import { Explorer } from './ide/explorer'
import { definitionAt, nameAt, symbolsIn } from './ide/symbols'
import { Workspace, type Drafts } from './ide/workspace'
import { translateSysml, type SysmlResult } from './sysml'
import type { SceneDef, SceneIo, SceneModel, SceneView } from './scenes/scene'
import { clear, h, icon } from './ui/dom'
import { createEditor, type InlineValue, type NameInfo } from './ui/editor'
import {
  asPlainText, decodeProject, download, encodeProject, exportTwinCat, importFiles, loadLocal, pref, readDrop, saveLocal,
  zipTwinCat, type Incoming, type SavedProject,
} from './ui/project'
import { Scope } from './ui/scope'
import { MODEL_ID, MODELS, modelById, modelDiagnostics, Requirements } from './ui/sysml'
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
let tool: 'watch' | 'scope' | 'messages' | 'tests' | 'reqs' = 'watch'
let unseenErrors = 0
interface Msg { t: number; level: 'sys' | 'hint' | 'warn' | 'error'; text: string }
const messages: Msg[] = []
/** The project opened from a folder; null in the playground. Then `files` is its list of files. */
let ws: Workspace | null = null
/** The SysML v2 model the project is made from. All its other files are then the translation, and read-only. */
let source: { text: string; result: SysmlResult } | null = null
/** With a folder open, only the files that were opened have a tab. */
let openTabs: string[] = []
/** Why a file could not be saved, until it is. */
const saveProblems = new Map<string, { msg: string; line: number }>()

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
  testPane: h('div', { class: 'tool-pane' }),
  reqPane: h('div', { class: 'tool-pane' }),
  msgPane: h('div', { class: 'tool-pane' }, h('div', { class: 'msg-list', role: 'log' })),
  toolBody: h('div', { class: 'tool-body' }),
  toasts: h('div', { class: 'toast-host', 'aria-live': 'polite' }),
  main: h('div', { class: 'main' }),
  save: h('button', { class: 'btn', id: 'save', hidden: true, onclick: () => saveAll() }),
  theme: h('button', { class: 'btn ghost icon-only', title: 'Switch between light and dark', 'aria-label': 'Switch between light and dark', onclick: () => toggleTheme() }),
  fileInput: h('input', { type: 'file', id: 'import-files', multiple: true, hidden: true, accept: '.TcPOU,.TcGVL,.TcDUT,.TcIO,.st,.txt,.exp,.plcproj,.sysml' }),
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
      el.save,
      SANDBOX ? null : h('button', { class: 'btn', id: 'share', title: 'Copy a link to this project', onclick: () => shareProject() }, icon('share'), h('span', { class: 'txt' }, 'Share')),
      h('button', { class: 'btn', title: 'Open TwinCAT files (.TcPOU, .TcGVL, .TcDUT, .TcIO), .st files or a SysML v2 model (.sysml)', onclick: () => el.fileInput.click() }, icon('upload'), h('span', { class: 'txt' }, 'Open')),
      h('button', { class: 'btn', title: 'Save as TwinCAT files or as text', onclick: () => exportDialog() }, icon('download'), h('span', { class: 'txt' }, 'Export')),
      h('button', { class: 'btn ghost icon-only', title: 'What FirstScan can and cannot do', 'aria-label': 'About FirstScan', onclick: () => aboutDialog() }, icon('info')),
      el.theme)),
  el.main, el.toasts, el.fileInput)

const colLeft = h('div', { class: 'col-left' }, h('div', { class: 'card', style: { flex: '1 1 0' } }, el.tabs, el.note, el.editorHost, el.problems))
const splitter = h('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the editor' })
const toolsCard = h('div', { class: 'card tools-card' }, el.toolTabs, el.toolBody)
const scopeCard = h('div', { class: 'card scene-card scope-card', style: { flex: '0 0 42%' } })
const colRight = h('div', { class: 'col-right' }, el.sceneCard, scopeCard, toolsCard)
const explorer = new Explorer({
  idOf: f => idOf(f),
  open: (id, pos, end) => { if (active !== id) openFile(id); else editor.focus(); if (pos !== undefined) editor.goto(pos, end) },
  add: folder => newFileDialog(folder),
  rename: name => renameDialog(name),
  remove: name => { const f = ws?.file(name); if (f) deleteFile(f) },
  close: () => closeFolder(),
  level: id => { const i = fileIndex(id); let l = 0; for (const d of diags) if (d.file === i) l = Math.max(l, d.severity === 'error' ? 2 : 1); return l },
})
explorer.el.hidden = true
const splitterEx = h('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the file list', hidden: true })
el.main.append(explorer.el, splitterEx, colLeft, splitter, colRight)
el.toolBody.append(el.watchPane, el.scopePane, el.testPane, el.reqPane, el.msgPane)

// ───────── parts ─────────
const editor = createEditor(el.editorHost, {
  onChange: (id, text) => onEdit(id, text),
  names: id => completionNames(id),
  members: (id, chain) => completionMembers(id, chain),
  definition: (id, pos) => goToDefinition(id, pos),
  uses: (id, pos) => { const at = nameAt(files[fileIndex(id)]?.text ?? '', pos); if (at && ws) explorer.search(at.name, true) },
  hover: (id, pos) => hoverInfo(id, pos),
})
const scope = new Scope(el.scopePane, { onChange: () => { watch.syncScopeButtons(); persist() } })
const watch = new Watch(el.watchPane, {
  isScoped: p => scope.has(p),
  toggleScope: sym => { if (scope.has(sym.path)) scope.remove(sym.path); else { scope.add(sym); if (scene) selectTool('scope') } persist() },
  onWrite: () => { /* values are read back on the next refresh */ },
})

const reqs = new Requirements(el.reqPane, line => { openFile(MODEL_ID); gotoLine(line) })
reqs.onChecked = () => renderToolTabs()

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

/** What a file goes by here. A library project may use the same names as the project itself. */
const idOf = (f: ProjectFile) => (f.library ? `${f.library}.${f.name}` : f.name)
const fileIndex = (id: string) => files.findIndex(f => idOf(f) === id)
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
  const ex = exampleId ? exampleById(exampleId) ?? modelById(exampleId) : null
  if (ws) { el.pickerBtn.append(icon('folder'), h('span', { class: 'label' }, ws.title), icon('down')); return }
  el.pickerBtn.append(icon('book'), h('span', { class: 'label' }, ex ? ex.title + (modified ? ' (edited)' : '') : 'My project'), icon('down'))
}
function toggleMenu(show?: boolean) {
  const open = show ?? el.menu.hidden
  el.menu.hidden = !open
  if (!open) return
  clear(el.menu)
  if (!SANDBOX) el.menu.append(...folderMenu(), h('div', { class: 'menu-sep' }))
  el.menu.append(h('div', { class: 'menu-title' }, 'With a machine to control'))
  for (const ex of EXAMPLES.filter(e => e.scene)) el.menu.append(menuItem(ex))
  el.menu.append(h('div', { class: 'menu-sep' }), h('div', { class: 'menu-title' }, 'Code only'))
  for (const ex of EXAMPLES.filter(e => !e.scene)) el.menu.append(menuItem(ex))
  el.menu.append(h('div', { class: 'menu-sep' }), h('div', { class: 'menu-title' }, 'From a SysML v2 model'))
  for (const ex of MODELS) el.menu.append(menuItem(ex))
  if (!SANDBOX && import.meta.env.PROD && location.protocol !== 'file:' && !servedByIde()) {
    el.menu.append(h('div', { class: 'menu-sep' }),
      h('a', { class: 'menu-item', role: 'menuitem', href: 'gateway/' }, h('b', null, 'FirstScan Gateway'), h('span', null, 'The control-room side: live tags, trends and alarms')))
  }
  ;(el.menu.querySelector('.current') as HTMLElement | null ?? el.menu.querySelector('button'))?.focus()
}
function menuItem(ex: Pick<Example, 'id' | 'title' | 'blurb'>) {
  return h('button', {
    class: 'menu-item' + (ex.id === exampleId && !ws ? ' current' : ''), role: 'menuitem',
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
function setProject(p: { files: ProjectFile[]; example: string | null; scene: SceneDef<any> | null; scope: string[]; active?: string; cycleMs?: number; modified: boolean; workspace?: Workspace; sysml?: string }, autorun: boolean) {
  for (const f of files) editor.forget(idOf(f))
  if (ws && ws !== p.workspace) ws.keepDrafts()
  ws = p.workspace ?? null
  saveProblems.clear()
  lastTests = null
  // a folder's files are shared with its workspace, which has to see the edits
  files = ws ? ws.files : p.files.map(f => ({ ...f }))
  editor.forget(MODEL_ID)
  reqs.forget()
  source = p.sysml === undefined ? null : { text: p.sysml, result: translateSysml(p.sysml) }
  // a model that does not translate right now keeps the files of the last one that did
  if (source?.result.ok) files = translated(source.result)
  exampleId = p.example
  modified = p.modified
  active = source && (!p.active || fileIndex(p.active) < 0) ? MODEL_ID : p.active && fileIndex(p.active) >= 0 ? p.active : files[0] ? idOf(files[0]) : ''
  cycleMs = p.cycleMs ?? 10
  cycleSel.value = String(cycleMs)
  if (![...cycleSel.options].some(o => o.value === String(cycleMs))) { cycleMs = 10; cycleSel.value = '10' }
  plc = null
  messages.length = 0
  unseenErrors = 0
  mountScene(p.scene)
  scope.removeAll()
  scope.clearData()
  paintWorkspace()
  openFile(active)
  compile('load')
  if (plc) for (const path of p.scope) { const s = (plc as Plc).lookup(path); if (s) scope.add(s) }
  watch.syncScopeButtons()
  paintPicker()
  renderMessages()
  // a project with unit tests reports its results as messages
  selectTool(source ? 'reqs' : plc && readTests(plc) ? 'messages' : 'watch')
  setRunning(autorun && !!plc)
  persist()
}

const translated = (r: SysmlResult) => r.files.map(f => ({ ...f, readOnly: true }))
function loadExample(id: string, autorun: boolean) {
  const model = modelById(id), ex = model ?? exampleById(id) ?? exampleById(DEFAULT_EXAMPLE)!
  if (model) setProject({ files: [], example: id, scene: null, scope: model.scope, modified: false, sysml: model.text }, autorun)
  else if ('files' in ex) setProject({ files: exampleFiles(ex), example: ex.id, scene: ex.scene ?? null, scope: ex.scope, modified: false }, autorun)
  // each example has its own address, so it can be linked to
  try { history.replaceState(null, '', location.pathname + location.search + '#' + ex.id) } catch { /* not allowed in some frames */ }
}

function persist() {
  if (ws) {
    ws.keepDrafts()
    pref('ws.' + ws.disk.id + ':' + ws.project, JSON.stringify({ tabs: openTabs, active, cycleMs, scope: scope.paths() }))
    return
  }
  const p: SavedProject = { v: 1, files, active, example: exampleId, scene: scene?.id ?? null, cycleMs, scope: scope.paths(), modified, sysml: source?.text }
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
let compileTook = 0
const newPlc = () => new Plc(files.map(f => ({ name: f.name + '.st', text: f.text, library: f.library })), { cycleMs, namespace: ws?.namespace, projectName: ws?.title })
function onEdit(id: string, text: string) {
  if (id === MODEL_ID && source) {
    if (source.text === text) return
    source.text = text
    if (!modified) { modified = true; paintPicker() }
    clearTimeout(compileTimer)
    compileTimer = window.setTimeout(() => compile('edit'), 320)
    persistSoon()
    return
  }
  const f = files[fileIndex(id)]
  if (!f || f.text === text) return
  f.text = text
  if (ws) { saveProblems.delete(id); paintNote(); paintSave(); if (ws.dirty(f.name) !== shownDirty.has(id)) renderTabs() }
  else if (!modified) { modified = true; paintPicker() }
  clearTimeout(compileTimer)
  // a big project takes longer to compile: wait for a longer pause in the typing
  compileTimer = window.setTimeout(() => compile('edit'), Math.min(2000, Math.max(320, compileTook * 4)))
  editor.setInline(null)
  persistSoon()
}

function compile(reason: 'load' | 'edit') {
  const t0 = performance.now()
  let notes: Diagnostic[] = []
  if (source) {
    if (reason === 'edit') source.result = translateSysml(source.text)
    notes = modelDiagnostics(source.text, source.result)
    if (source.result.ok) files = translated(source.result)
    else {
      // the PLC keeps running what the last good model gave
      diags = notes
      compileOk = false
      if (!plc) watch.setPlc(null, 'The variables appear here once the model has no errors.')
      renderProblems(); renderTabs(); renderToolTabs(); paintDiagnostics(); paintStatus()
      if (tool === 'reqs') showReqs()
      return
    }
  }
  const next = newPlc()
  compileTook = performance.now() - t0
  diags = [...notes, ...next.diags]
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
    plcTexts = new Map(files.map(f => [idOf(f), f.text]))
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
  renderToolTabs()
  paintDiagnostics()
  paintStatus()
  if (tool === 'reqs') showReqs()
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
    if (active !== idOf(files[f.file])) openFile(idOf(files[f.file]))
    if (plcTexts.get(idOf(files[f.file])) === files[f.file].text) { editor.setFault(f.pos); editor.goto(f.pos) }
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
function openFile(id: string) {
  if (id === MODEL_ID && source) { active = id; editor.open(id, source.text, false); paintNote(); renderTabs(); paintDiagnostics(); return }
  const f = files[fileIndex(id)]
  if (!f) { active = ''; editor.open('', '', true); paintNote(); renderTabs(); return }
  active = id
  if (ws && !openTabs.includes(id)) openTabs.push(id)
  editor.open(id, f.text, !!f.readOnly || !!f.library)
  paintNote()
  renderTabs()
  paintDiagnostics()
  paintInline(true)
  if (plc?.fault && files[plc.fault.file] === f && plcTexts.get(id) === f.text) editor.setFault(plc.fault.pos)
}

/** The strip above the code: why it cannot be edited or was not saved, and what to do about it. */
function paintNote() {
  const f = files[fileIndex(active)]
  clear(el.note)
  el.note.className = 'editor-note'
  const show = (kind: string, ico: Parameters<typeof icon>[0], text: string, ...buttons: HTMLElement[]) => { if (kind) el.note.classList.add(kind); el.note.append(icon(ico), h('span', { class: 'text' }, text), ...buttons); el.note.hidden = false }
  el.note.hidden = true
  if (!f) return
  const unit = f.library ? undefined : ws?.units.get(f.name), problem = saveProblems.get(active)
  if (ws && unit?.conflict) {
    const w = ws, now = unit.conflict.now
    if (now) show('bad', 'warn', 'This file was changed on disk while you were editing it.',
      h('button', { class: 'btn small', onclick: () => { w.settle(f.name, 'mine'); afterSettle(f) } }, 'Keep mine'),
      h('button', { class: 'btn small', onclick: () => confirmDialog(`Load ${f.name} from disk?`, 'The edits you made here and did not save are lost.', 'Load from disk', () => { w.settle(f.name, 'disk'); afterSettle(f) }) }, 'Load the one on disk'))
    else show('bad', 'warn', 'This file was deleted on disk while you were editing it.',
      h('button', { class: 'btn small', onclick: () => w.restore(f.name).then(() => afterSettle(f), e => toast((e as Error).message, 6000)) }, 'Write it again'),
      h('button', { class: 'btn small', onclick: () => { w.remove(f.name).then(() => dropped(f)) } }, 'Let it go'))
  } else if (problem) show('bad', 'warn', `Not saved. ${problem.msg}.`, h('button', { class: 'btn small', onclick: () => gotoLine(problem.line) }, `Show line ${problem.line}`))
  else if (unit?.disk.locked) show('', 'lock', unit.disk.locked)
  else if (f.library) show('', 'lock', `Part of the library ${f.library}, so it is read-only here. Open that project to change it.`)
  else if (source) show('', 'lock', 'Made from the model, so it changes when the model does.', h('button', { class: 'btn small', onclick: () => openFile(MODEL_ID) }, 'Open the model'))
  else if (f.readOnly) show('', 'lock', ws ? 'FirstScan made this from the TwinCAT project, so it cannot be edited here.' : 'This list is wired to the machine, so it cannot be edited. Use its names in your code.')
}
function gotoLine(line: number) {
  const doc = editor.view.state.doc
  const l = doc.line(Math.max(1, Math.min(line, doc.lines)))
  editor.goto(l.from, l.to)
}

let shownDirty = new Set<string>()
function renderTabs() {
  clear(el.tabs)
  shownDirty = new Set(ws ? ws.dirtyNames() : [])
  openTabs = openTabs.filter(id => fileIndex(id) >= 0)
  const shown = ws ? openTabs.map(id => files[fileIndex(id)]) : files
  if (source) el.tabs.append(h('button', { class: 'tab' + (active === MODEL_ID ? ' active' : ''), role: 'tab', 'aria-selected': String(active === MODEL_ID), title: 'The SysML v2 model. The other files are made from it', onclick: () => { if (active !== MODEL_ID) openFile(MODEL_ID) } },
    h('span', null, MODEL_ID), !source.result.ok ? h('span', { class: 'dot', title: 'The model has errors' }) : null))
  for (const f of shown) {
    const id = idOf(f), i = files.indexOf(f)
    const errs = diags.filter(d => d.file === i)
    const locked = !!f.readOnly || !!f.library
    const dot = errs.some(d => d.severity === 'error') ? h('span', { class: 'dot', title: 'This file has errors' }) : errs.length ? h('span', { class: 'dot warn', title: 'This file has warnings' }) : null
    const unsaved = !f.library && shownDirty.has(f.name) ? h('span', { class: 'unsaved', title: 'Not saved yet' }) : null
    const cross = ws
      ? h('span', { class: 'x', role: 'button', tabindex: 0, title: 'Close this tab', 'aria-label': `Close the tab ${f.name}`, onclick: (e: Event) => { e.stopPropagation(); closeTab(id) } }, icon('close'))
      : !f.readOnly && files.filter(x => !x.readOnly).length > 1 && id === active
        ? h('span', { class: 'x', role: 'button', tabindex: 0, title: `Delete ${f.name}`, 'aria-label': `Delete ${f.name}`, onclick: (e: Event) => { e.stopPropagation(); deleteFile(f) } }, icon('close')) : null
    const tab = h('button', {
      class: 'tab' + (id === active ? ' active' : ''), role: 'tab', 'aria-selected': String(id === active),
      title: locked ? `${id} (read-only)` : ws ? f.path ?? f.name : `${f.name}. Double-click to rename`,
      onclick: () => { if (id !== active) openFile(id) },
      ondblclick: () => { if (!locked) { if (ws) renameDialog(f.name); else renameFile(f, tab) } },
      onauxclick: (e: MouseEvent) => { if (ws && e.button === 1) { e.preventDefault(); closeTab(id) } },
    }, locked ? icon('lock') : null, h('span', null, f.name), dot, unsaved, cross)
    el.tabs.append(tab)
    if (id === active) requestAnimationFrame(() => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }
  if (!source) el.tabs.append(h('button', { class: 'btn ghost icon-only small tab-add', title: 'Add a file', 'aria-label': 'Add a file', onclick: () => newFileDialog() }, icon('plus')))
  if (ws) explorer.show(ws, active)
}
function closeTab(id: string) {
  const i = openTabs.indexOf(id)
  openTabs = openTabs.filter(x => x !== id)
  if (id === active) openFile(openTabs[Math.max(0, i - 1)] ?? '')
  else renderTabs()
  persistSoon()
}

const validName = (name: string, except?: ProjectFile): string | null => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return 'Use letters, digits and _ only, and start with a letter.'
  if (files.some(f => f !== except && !f.library && f.name.toLowerCase() === name.toLowerCase())) return `There is already a file called ${name}.`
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
  if (ws) {
    const w = ws
    confirmDialog(`Delete ${f.name}?`, `${f.path} is deleted from your disk and taken out of the project. This cannot be undone here.`, 'Delete the file', () => {
      w.remove(f.name).then(() => { dropped(f); toast(`${f.name} was deleted`) }, e => { toast((e as Error).message, 6000); paintNote() })
    })
    return
  }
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
function newFileDialog(folder?: string) {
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
      if (ws) {
        const w = ws
        w.create(name, sel.make(name), folder).then(() => {
          files = w.files
          close(); openFile(name); compile('edit'); persist(); editor.focus()
        }, x => { err.textContent = x instanceof ChangedOnDisk ? `There is already a file ${x.path} on disk that is not part of the project.` : (x as Error).message })
        return
      }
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
      h('h2', null, folder ? `Add a file in ${folder}` : 'Add a file'),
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
        fileName ? h('button', { class: 'btn small', onclick: () => { openFile(idOf(files[fault.file])); editor.goto(fault.pos) } }, 'Show the line') : null,
        h('button', { class: 'btn small', onclick: () => { resetPlc(false); setRunning(true) } }, 'Reset and run again'))))
  }
  if (diags.length) {
    const list = h('div', { class: 'problems-list' })
    for (const d of diags.slice(0, 200)) {
      const f = files[d.file]
      list.append(h('button', { class: 'problem ' + d.severity, onclick: () => { if (d.file < 0) { if (active !== MODEL_ID) openFile(MODEL_ID); editor.goto(d.pos, d.end) } else if (f) { if (active !== idOf(f)) openFile(idOf(f)); editor.goto(d.pos, d.end) } } },
        icon(d.severity === 'error' ? 'error' : 'warn'), h('span', null, d.msg), h('span', { class: 'where' }, `${d.file < 0 ? MODEL_ID : f?.name ?? ''}:${d.line}`)))
    }
    if (diags.length > 200) list.append(h('div', { class: 'empty' }, `…and ${diags.length - 200} more.`))
    el.problems.append(list)
  }
}

// ───────── tools: watch, scope, messages ─────────
function renderToolTabs() {
  clear(el.toolTabs)
  const tabs: [typeof tool, string][] = [...(source ? [['reqs', 'Requirements'] as [typeof tool, string]] : []), ['watch', 'Watch'], ...(scene ? [['scope', 'Scope'] as [typeof tool, string]] : []), ...(hasTests() ? [['tests', 'Tests'] as [typeof tool, string]] : []), ['messages', 'Messages']]
  for (const [id, label] of tabs) {
    el.toolTabs.append(h('button', { class: 'tool-tab' + (tool === id ? ' active' : ''), role: 'tab', 'aria-selected': String(tool === id), onclick: () => selectTool(id) },
      label, id === 'reqs' && source && reqs.broken(source.text) ? h('span', { class: 'badge' }, String(reqs.broken(source.text))) : null, id === 'tests' && lastTests && (lastTests.run.failed || lastTests.run.unfinished) ? h('span', { class: 'badge' }, String(lastTests.run.failed + lastTests.run.unfinished)) : null, id === 'messages' && unseenErrors ? h('span', { class: 'badge' }, String(unseenErrors)) : null))
  }
  if (!scene) el.toolTabs.prepend()
}
function showReqs() { if (source) reqs.render(source.text, source.result, plc) }
function selectTool(id: typeof tool) {
  if ((id === 'reqs' && !source) || (id === 'scope' && !scene) || (id === 'tests' && !hasTests())) id = 'watch'
  tool = id
  if (id === 'messages') { unseenErrors = 0; renderMessages() }
  el.watchPane.hidden = id !== 'watch'
  el.msgPane.hidden = id !== 'messages'
  el.testPane.hidden = id !== 'tests'
  el.reqPane.hidden = id !== 'reqs'
  if (id === 'reqs') showReqs()
  if (id === 'tests') renderTests()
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
  const f = active === MODEL_ID ? undefined : activeFile()
  if (!p || !f || plcTexts.get(idOf(f)) !== f.text || p.cycle === 0) {
    if (inlineKey !== '') { inlineKey = ''; editor.setInline(null) }
    return
  }
  const idx = files.indexOf(f)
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

/** What `chain` stands for in a file: a type, or a list of names of its own (a program, an enum, a list of global variables). */
function typeOfChain(fileId: string, chain: string): { type: Type | null; list?: NameInfo[]; owner?: string } {
  const p = plc
  if (!p?.ok) return { type: null }
  const c = p.c
  const idx = fileIndex(fileId) + c.systemFiles
  const parts = chain.replace(/\[[^\]]*\]/g, '[]').replace(/\^/g, '').split('.')
  const first = parts[0].replace(/\[\]/g, '').toLowerCase()
  const strip = (t: Type, part: string): Type => { let depth = (part.match(/\[\]/g) ?? []).length; while (depth-- > 0 && t.k === 'array') t = t.elem; while (t.k === 'pointer' || t.k === 'ref') t = t.to; return t }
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
    if (g && parts.length === 1) return { type: null, owner: g.raw, list: g.vars.map(v => ({ label: v.raw, type: 'variable', detail: typeName(v.type), info: v.decl.comment })) }
    const pou = c.pous.get(first)
    if (pou && pou.kind === 'program') { if (parts.length === 1) return { type: pou.type }; t = pou.type }
    const ty = c.types.get(first)
    if (ty?.k === 'enum' && parts.length === 1) return { type: null, owner: ty.raw, list: [...ty.members.values()].map(m => ({ label: m.raw, type: 'enum', detail: String(m.value), info: m.comment })) }
    if (g && parts.length > 1) { const v = g.byName.get(parts[1].replace(/\[\]/g, '').toLowerCase()); if (v) { t = v.type; parts.splice(0, 1) } }
    if (first === 'this' || first === 'super') { const own = [...c.pous.values()].find(x => x.file === idx && x.kind === 'fb'); if (own) t = own.type }
  }
  if (!t) return { type: null }
  t = strip(t, parts[0])
  for (let i = 1; i < parts.length; i++) {
    const name = parts[i].replace(/\[\]/g, '').toLowerCase()
    let next: Type | null = null
    if (t.k === 'struct') next = t.byName.get(name)?.type ?? null
    else if (t.k === 'fb') next = t.pou.byName.get(name)?.type ?? t.pou.props.get(name)?.type ?? null
    if (!next) return { type: null }
    t = strip(next, parts[i])
  }
  return { type: t }
}

function completionMembers(fileId: string, chain: string): NameInfo[] {
  const r = typeOfChain(fileId, chain)
  return r.list ?? (r.type ? membersOf(r.type) : [])
}

// ───────── finding declarations ─────────
/** The types whose members `chain` has, most derived first; without a chain, those of the file's own function block. */
function ownersOf(fileId: string, chain: string): string[] {
  const c = plc?.ok ? plc.c : null
  if (!c) return []
  const up = (pou: PouInfo | undefined) => { const out: string[] = []; for (let x = pou; x && out.length < 40; x = x.base) out.push(x.raw); return out }
  if (!chain) { const idx = fileIndex(fileId) + c.systemFiles; return up([...c.pous.values()].find(x => x.file === idx)) }
  const r = typeOfChain(fileId, chain)
  if (r.owner) return [r.owner]
  const t = r.type
  if (t?.k === 'fb') return up(t.pou)
  if (t?.k === 'itf') { const out: string[] = []; const add = (i: typeof t.info) => { if (!out.includes(i.raw)) { out.push(i.raw); i.bases.forEach(add) } }; add(t.info); return out }
  return t?.k === 'struct' || t?.k === 'enum' ? [t.raw] : []
}
const sources = () => files.map(f => ({ id: idOf(f), name: f.name, text: f.text }))
function goToDefinition(id: string, pos: number) {
  const at = nameAt(files[fileIndex(id)]?.text ?? '', pos)
  if (!at) return
  const d = definitionAt(sources(), id, pos, chain => ownersOf(id, chain))
  if (!d) { toast(`${at.name} is not declared in this project`); return }
  if (d.file !== active) openFile(d.file)
  editor.goto(d.symbol.pos, d.symbol.end)
}
function hoverInfo(id: string, pos: number) {
  const text = files[fileIndex(id)]?.text ?? '', at = nameAt(text, pos)
  // not in a comment or a string: names there are only words
  const line = text.slice(text.lastIndexOf('\n', pos - 1) + 1, pos)
  if (!at || /\/\//.test(line) || (line.match(/'/g)?.length ?? 0) % 2) return null
  const d = definitionAt(sources(), id, pos, chain => ownersOf(id, chain))
  if (!d || (d.file === id && d.symbol.pos === at.from)) return null
  const src = files[fileIndex(d.file)].text, from = src.lastIndexOf('\n', d.symbol.pos - 1) + 1, to = src.indexOf('\n', d.symbol.pos)
  return { from: at.from, to: at.to, code: src.slice(from, to < 0 ? undefined : to).trim().slice(0, 200), where: `${d.symbol.kind[0].toUpperCase()}${d.symbol.kind.slice(1)} in ${d.file}, line ${d.symbol.line}` }
}
/** Type to find a file, function block, method or type, and go there. */
function quickOpen() {
  const all: { label: string; sub: string; go: () => void }[] = []
  for (const f of files) {
    const id = idOf(f)
    const go = (pos: number, end: number) => () => { if (id !== active) openFile(id); editor.goto(pos, end) }
    const list = symbolsIn(f.text).filter(x => !/^(variable|field|enum value)$/.test(x.kind))
    if (!list.some(x => x.name.toLowerCase() === f.name.toLowerCase())) all.push({ label: f.name, sub: f.library ?? 'File', go: () => { openFile(id); editor.focus() } })
    for (const x of list) all.push({ label: x.owner ? `${x.owner}.${x.name}` : x.name, sub: f.library ? `${x.kind}, ${f.library}` : x.kind, go: go(x.pos, x.end) })
  }
  openDialog(close => {
    const input = h('input', { class: 'text-input', id: 'quick-open', placeholder: 'Name of a file, function block, method or type', 'aria-label': 'Find by name', spellcheck: false })
    const list = h('div', { class: 'quick-list', role: 'listbox' })
    let hits = all, at = 0
    const pick = (x?: (typeof all)[number]) => { if (x) { close(); x.go() } }
    const paint = () => {
      clear(list)
      hits.slice(0, 60).forEach((x, i) => list.append(h('button', { class: 'quick' + (i === at ? ' sel' : ''), role: 'option', 'aria-selected': String(i === at), onclick: () => pick(x) }, h('b', null, x.label), h('span', null, x.sub))))
      if (!hits.length) list.append(h('div', { class: 'empty' }, 'Nothing has that name.'))
      list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
    }
    const score = (label: string, q: string) => { const l = label.toLowerCase(), last = l.split('.').pop()!; return last === q ? 0 : last.startsWith(q) ? 1 : l.startsWith(q) ? 2 : l.includes(q) ? 3 : 9 }
    input.addEventListener('input', () => { const q = input.value.trim().toLowerCase(); at = 0; hits = q ? all.map(x => ({ x, n: score(x.label, q) })).filter(x => x.n < 9).sort((a, b) => a.n - b.n || a.x.label.length - b.x.label.length).map(x => x.x) : all; paint() })
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, Math.min(Math.min(hits.length, 60) - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); paint() }
      else if (e.key === 'Enter') { e.preventDefault(); pick(hits[at]) }
    })
    paint()
    return h('div', null, h('h2', null, 'Go to'), input, list)
  })
}

// ───────── tests ─────────
let lastTests: { run: TestRun; texts: string; ms: number; fault: string } | null = null
const hasTests = () => !!plc?.ok && (hasRealTcUnit(plc) || !!readTests(plc))
const allText = () => files.map(f => f.text).join('\0')
function renderTests(busy = false) {
  clear(el.testPane)
  const r = lastTests?.run
  const passed = r ? r.suites.flatMap(x => x.tests).filter(t => t.finished && !t.failed).length : 0
  el.testPane.append(h('div', { class: 'test-head' },
    h('button', { class: 'btn small', id: 'run-tests', disabled: busy || !compileOk, onclick: () => testNow() }, icon('play'), busy ? 'Running…' : 'Run all tests'),
    r && !busy ? h('span', { class: 'test-sum ' + (r.failed || r.unfinished || r.incomplete || lastTests!.fault ? 'bad' : 'ok') }, `${passed} of ${r.tests} passed${r.failed ? `, ${r.failed} failed` : ''}${r.unfinished ? `, ${r.unfinished} did not finish` : ''}`) : null,
    r && !busy ? h('span', { class: 'note' }, lastTests!.texts !== allText() ? 'The code was changed since' : `${(lastTests!.ms / 1000).toFixed(2)} s of PLC time`) : null))
  const list = h('div', { class: 'test-list' })
  el.testPane.append(list)
  if (!r) { list.append(h('div', { class: 'empty' }, 'The tests run on a PLC of their own, from its start values. The one you are watching is not touched.')); return }
  for (const x of [lastTests!.fault, r.incomplete]) if (x) list.append(h('div', { class: 'test-stop' }, x))
  for (const suite of r.suites) {
    list.append(h('div', { class: 'test-suite' }, suite.name))
    for (const t of suite.tests) {
      const ok = t.finished && !t.failed
      list.append(h('button', { class: 'test ' + (ok ? 'ok' : 'bad'), title: 'Show this test', onclick: () => showTest(t.name, suite.name) }, icon(ok ? 'check' : 'error'), h('span', { class: 'name' }, t.name), ok ? null : h('span', { class: 'why' }, t.failed ? t.message : t.waiting ?? 'did not finish: TEST_FINISHED was never reached')))
    }
  }
}
function testNow() {
  selectTool('tests')
  renderTests(true)
  setTimeout(() => {
    const p = newPlc()
    const run = p.ok ? runTests(p, 60_000) : null
    if (run) {
      const f = p.fault
      lastTests = { run, texts: allText(), ms: p.timeMs, fault: f ? `The PLC stopped${files[f.file] ? ` in ${files[f.file].name}, line ${f.line}` : ''}: ${f.msg}` : '' }
    }
    renderTests()
    renderToolTabs()
  }, 30)
}
/** The TEST('name') of a test, or else its method or function block. */
function showTest(name: string, suite: string) {
  const own = files.filter(f => !f.library)
  const quoted = new RegExp(`'${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`, 'i')
  const type = suite.split('.').pop()!.toLowerCase()
  for (const f of [...own.filter(f => f.text.toLowerCase().includes(type)), ...own]) {
    const m = quoted.exec(f.text), sym = m ? null : symbolsIn(f.text).find(x => x.name.toLowerCase() === name.toLowerCase())
    const pos = m?.index ?? sym?.pos
    if (pos === undefined) continue
    if (idOf(f) !== active) openFile(idOf(f))
    editor.goto(pos)
    return
  }
  toast(`${name} was not found in the code`)
}

// ───────── share, import, export, about ─────────
function shareProject() {
  const data = encodeProject({ v: 1, sysml: source?.text, files, example: exampleId, scene: scene?.id ?? null, cycleMs, scope: scope.paths() })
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
  const model = incoming.find(f => /\.sysml$/i.test(f.path))
  if (model) {
    const go = () => { setProject({ files: [], example: null, scene: null, scope: [], cycleMs, modified: true, sysml: model.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') }, false); toast(`${model.path.split('/').pop()} opened`) }
    if (modified && !ws) confirmDialog('Open this model?', 'The changes you made to the current project will be replaced. Use Export or Share first if you want to keep them.', 'Open the model', go)
    else go()
    return
  }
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
  if (!modified || ws || r.files.length > 3) apply(true)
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
    h('p', null, 'Write PLC code the way you would in TwinCAT 3, press Run and watch it scan. Nothing leaves your computer: the code is compiled and run right here on this page. Open a folder to work on a TwinCAT project of your own and save to its files.'),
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
          h('li', null, 'Everyday blocks of Beckhoff’s libraries, motion on a simulated axis among them'),
          h('li', null, 'Opening and saving .TcPOU, .TcGVL, .TcDUT and .TcIO files'),
          h('li', null, 'Unit tests written for TcUnit'))),
      h('div', null,
        h('h3', null, 'What does not'),
        h('ul', null,
          h('li', null, 'Ladder, function block diagram, SFC and CFC'),
          h('li', null, 'A UNION that overlays its members, turning a number into a pointer'),
          h('li', null, 'Real connections: drives, fieldbus, MQTT and OPC UA are simulated inside the PLC'),
          h('li', null, 'Several tasks, I/O configuration, downloading to a controller'),
          h('li', null, '64-bit whole numbers are exact only up to 2^53')))),
    h('h3', null, 'Keys'),
    h('p', null, 'Ctrl or Cmd with Enter: run or pause. With S: save. With P: go to a file, function block or method. F12: go to where a name is declared, Shift+F12: where it is used. Ctrl or Cmd with Shift and F: search all files of an open folder.'),
    h('h3', null, 'Good to know'),
    h('p', null, 'The cycle time is simulated: every cycle takes exactly the time you set, with no jitter. Where a real PLC would silently overwrite memory (an array index out of range, say), FirstScan stops and tells you the line.'),
    h('p', null, 'When you edit running code, all variables keep their values. One difference from TwinCAT: if you edit the start value of a variable, that variable takes the new value at once.'),
    h('p', null, 'Use it to learn, to try an idea, or to show someone a running example. Test on the real controller before anything moves a machine.'),
    h('p', { style: { fontSize: '12px' } }, 'FirstScan is an independent project by Crossthread. It is not affiliated with or endorsed by Beckhoff Automation. TwinCAT is a registered trademark of Beckhoff Automation GmbH.'),
    h('div', { class: 'row end' }, h('button', { class: 'btn primary', onclick: close }, 'Close'))), true)
}

// ───────── splitters ─────────
function dragSplit(bar: HTMLElement, key: string, cssVar: string, toValue: (ev: PointerEvent) => string) {
  const saved = pref(key)
  if (saved) el.main.style.setProperty(cssVar, saved)
  bar.addEventListener('pointerdown', e => {
    bar.setPointerCapture(e.pointerId)
    bar.classList.add('drag')
    const move = (ev: PointerEvent) => { el.main.style.setProperty(cssVar, toValue(ev)); scope.markDirty() }
    const up = () => { bar.classList.remove('drag'); bar.removeEventListener('pointermove', move); pref(key, el.main.style.getPropertyValue(cssVar)) }
    bar.addEventListener('pointermove', move)
    bar.addEventListener('pointerup', up, { once: true })
    bar.addEventListener('pointercancel', up, { once: true })
  })
}
dragSplit(splitter, 'split', '--split', ev => {
  const r = el.main.getBoundingClientRect(), from = colLeft.getBoundingClientRect().left
  return Math.max(24, Math.min(72, ((ev.clientX - from) / r.width) * 100)).toFixed(1) + '%'
})
dragSplit(splitterEx, 'split.files', '--files', ev => Math.max(160, Math.min(480, ev.clientX - el.main.getBoundingClientRect().left - 10)).toFixed(0) + 'px')

// ───────── keyboard ─────────
window.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey
  if (mod && e.key === 'Enter') { e.preventDefault(); setRunning(!running) }
  else if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault()
    if (ws) { if (e.shiftKey) saveAll(); else saveFile(active) }
    else { persist(); toast('Saved in this browser. Use Share or Export to keep a copy') }
  }
  else if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); if (!document.querySelector('.overlay')) quickOpen() }
  else if (mod && e.shiftKey && e.key.toLowerCase() === 'f' && ws) { e.preventDefault(); const sel = editor.view.state.sliceDoc(editor.view.state.selection.main.from, editor.view.state.selection.main.to); explorer.search(/\n/.test(sel) ? '' : sel, false) }
})

// ───────── a folder on disk ─────────
const draftsOf = (disk: Disk, project: string): Drafts => {
  const key = `drafts.${disk.id}:${project}`
  return {
    load: () => { try { return JSON.parse(pref(key) || '{}') } catch { return {} } },
    save: d => { pref(key, Object.keys(d).length ? JSON.stringify(d) : '') },
  }
}

function folderMenu(): HTMLElement[] {
  const item = (title: string, sub: string, go: () => void, cls = '') => h('button', { class: 'menu-item' + cls, role: 'menuitem', onclick: () => { toggleMenu(false); go() } }, h('b', null, title), h('span', null, sub))
  const out: HTMLElement[] = [h('div', { class: 'menu-title' }, ws ? ws.disk.name : 'Your own project')]
  if (ws) {
    const w = ws
    out.push(item(w.title, w.project || 'The .st files of this folder', () => {}, ' current'))
    if (projectList.length > 1) out.push(item('Open another project in this folder…', `${projectList.length} projects`, () => chooseProject(w.disk, projectList)))
    out.push(item('New project in this folder…', 'A .plcproj with a task and a MAIN program', () => newProjectDialog(w.disk)))
    out.push(w.disk.kind === 'browser' ? item('Open another folder…', 'Saves to the files on your disk', pickFolder) : item('Close the folder', 'Back to the examples', closeFolder))
  } else {
    if (servedByIde()) out.push(item('Back to your project', 'The folder firstscan ide was started in', () => { connect() }))
    out.push(item('Open a folder…', 'Edit a TwinCAT project on your disk and save to its files', pickFolder))
    if (remembered) { const r = remembered; out.push(item(`Open ${r.name} again`, 'The folder you had open last', async () => { if (await r.allowed(true)) openFolder(r) })) }
  }
  return out
}
let projectList: string[] = []
let remembered: FolderDisk | null = null

async function pickFolder() {
  if (!canPickFolder()) {
    openDialog(close => h('div', null,
      h('h2', null, 'This browser cannot save to a folder'),
      h('p', null, 'Chrome and Edge let a page open a folder on your disk, after asking you. Firefox and Safari do not.'),
      h('p', null, 'In any browser, FirstScan can do it from the command line. In the folder of your project, run:'),
      h('p', null, h('code', null, 'npx github:Crossthread-ca/firstscan ide')),
      h('p', null, 'Or drop the folder on this page to try the project here, without saving to your files.'),
      h('div', { class: 'row end' }, h('button', { class: 'btn primary', onclick: close }, 'Close'))))
    return
  }
  try {
    const d = await FolderDisk.pick()
    if (d) await openFolder(d)
  } catch (e) { toast(`The folder could not be opened: ${(e as Error).message}`, 6000) }
}

/** Open the project in a folder, asking which when there are several, or offering to make one. */
async function openFolder(disk: Disk) {
  try {
    projectList = await disk.projects()
    if (disk instanceof FolderDisk) { remembered = disk; rememberFolder(disk); pref('folder', 'open') }
    if (projectList.length > 1) {
      const last = pref('project.' + disk.id)
      if (last && projectList.includes(last)) await openProject(disk, last)
      else chooseProject(disk, projectList)
    } else if (projectList.length) await openProject(disk, projectList[0])
    else if ((await disk.read('')).files.length) await openProject(disk, '')
    else newProjectDialog(disk, true)
  } catch (e) { toast(`The folder could not be opened: ${(e as Error).message}`, 6000) }
}
function chooseProject(disk: Disk, list: string[]) {
  openDialog(close => h('div', null,
    h('h2', null, 'Which project?'), h('p', null, `${disk.name} has ${list.length} PLC projects.`),
    h('div', { class: 'quick-list' }, ...list.map(p => h('button', { class: 'quick', onclick: () => { close(); openProject(disk, p).catch(e => toast((e as Error).message, 6000)) } }, h('b', null, p.replace(/^.*\//, '').replace(/\.plcproj$/i, '')), h('span', null, p)))),
    h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: close }, 'Cancel'))))
}
function newProjectDialog(disk: Disk, empty = false) {
  openDialog(close => {
    const input = h('input', { class: 'text-input', id: 'project-name', value: 'MyProject', spellcheck: false }), err = h('div', { class: 'form-err' })
    const make = async () => {
      const name = input.value.trim()
      if (!/^[A-Za-z_]\w*$/.test(name)) { err.textContent = 'Use letters, digits and _ only, and start with a letter.'; return }
      try {
        const p = await Workspace.createProject(disk, name)
        projectList = await disk.projects()
        close()
        await openProject(disk, p)
      } catch (e) { err.textContent = e instanceof ChangedOnDisk ? `${e.path} exists already. Pick another name.` : (e as Error).message }
    }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') make() })
    return h('div', null,
      h('h2', null, 'New project'),
      h('p', null, `${empty ? `There is no PLC project in ${disk.name} yet. ` : ''}FirstScan makes a folder with a .plcproj, a 10 ms task and a MAIN program. Add the .plcproj to a TwinCAT solution with Add Existing Item.`),
      h('label', { class: 'block', for: 'project-name' }, 'Name'), input, err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', onclick: make }, 'Make the project')))
  })
}
async function openProject(disk: Disk, project: string) {
  const w = await Workspace.open(disk, project, draftsOf(disk, project))
  pref('project.' + disk.id, project)
  let saved: { tabs?: string[]; active?: string; cycleMs?: number; scope?: string[] } = {}
  try { saved = JSON.parse(pref('ws.' + disk.id + ':' + project) || '{}') } catch { /* start fresh */ }
  const has = (id?: string) => !!id && w.files.some(f => idOf(f) === id)
  openTabs = (saved.tabs ?? []).filter(has)
  const first = has(saved.active) ? saved.active! : idOf(w.files.find(f => /^main$/i.test(f.name) && !f.library) ?? w.files.find(f => /^\s*PROGRAM\b/i.test(f.text) && !f.library) ?? w.files[0] ?? { name: '', text: '' })
  setProject({ files: w.files, example: null, scene: null, scope: saved.scope ?? [], active: first, cycleMs: saved.cycleMs, modified: false, workspace: w }, false)
  try { history.replaceState(null, '', location.pathname) } catch { /* not allowed in some frames */ }
  for (const n of w.notes.slice(0, 12)) say('warn', n)
  if (w.notes.length > 12) say('warn', `…and ${w.notes.length - 12} more notes.`)
  const unsaved = w.dirtyNames()
  if (unsaved.length) toast(`Your unsaved edits from last time are back: ${unsaved.slice(0, 3).join(', ')}${unsaved.length > 3 ? ` and ${unsaved.length - 3} more` : ''}`, 5000)
}
function closeFolder() {
  if (!ws) return
  const n = ws.dirtyNames().length
  const go = () => { ws!.keepDrafts(); pref('folder', ''); openTabs = []; startPlayground() }
  if (n) confirmDialog('Close the folder?', `${n} file${n > 1 ? 's have' : ' has'} unsaved edits. They stay in this browser and come back when you open the folder again.`, 'Close it', go)
  else go()
}

/** What is different on the page while a folder is open. */
function paintWorkspace() {
  explorer.el.hidden = splitterEx.hidden = !ws
  el.main.classList.toggle('with-files', !!ws)
  el.save.hidden = !ws
  const share = document.getElementById('share')
  if (share) share.hidden = !!ws   // a link would hold the whole project
  document.title = ws ? `${ws.title} · FirstScan` : 'FirstScan'
  explorer.show(ws, active)
  paintSave()
}
function paintSave() {
  if (!ws) return
  const n = ws.dirtyNames().length
  const label = n > 1 ? `Save all (${n})` : 'Save'
  if (el.save.textContent === label && el.save.disabled === !n) return
  clear(el.save)
  el.save.append(icon('save'), h('span', { class: 'txt' }, label))
  el.save.title = n ? `Save to disk (${/Mac/.test(navigator.platform) ? '⌘S' : 'Ctrl+S'} for the open file)` : 'Everything is saved'
  el.save.disabled = !n
}
let saving: Promise<unknown> = Promise.resolve()
/** One after the other: two saves of one file must not cross. */
function saveFile(id: string): Promise<boolean> {
  const w = ws, f = files[fileIndex(id)]
  if (!w || !f || f.library || !w.units.has(f.name)) return Promise.resolve(true)
  const run = saving.then(async () => {
    try {
      if (await w.save(f.name)) toast(`${f.name} saved`)
      saveProblems.delete(id)
      return true
    } catch (e) {
      if (e instanceof SaveError) { saveProblems.set(id, { msg: e.message.replace(/\.$/, ''), line: e.line }); toast(`${f.name} was not saved`, 4000) }
      else if (!(e instanceof ChangedOnDisk)) toast(`${f.name} was not saved: ${(e as Error).message}`, 7000)
      return false
    } finally { if (ws === w) { paintNote(); paintSave(); renderTabs() } }
  })
  saving = run
  return run
}
async function saveAll() {
  if (!ws) return
  let bad = ''
  for (const n of ws.dirtyNames()) if (!(await saveFile(n))) bad ||= n
  if (bad && bad !== active && !saveProblems.has(active)) openFile(bad)
}
/** After a conflict was settled, or something else changed the text of a file. */
function afterSettle(f: ProjectFile) {
  editor.replace(idOf(f), f.text)
  paintNote(); paintSave(); renderTabs(); compile('edit')
}
/** A file is gone from the project. */
function dropped(f: ProjectFile) {
  if (!ws) return
  files = ws.files
  editor.forget(idOf(f))
  closeTab(idOf(f))
  if (!openTabs.length && files.length) openFile(idOf(files[0]))
  paintSave(); compile('edit'); persist()
}
function renameDialog(name: string) {
  const w = ws, f = w?.file(name)
  if (!w || !f) return
  openDialog(close => {
    const input = h('input', { class: 'text-input', id: 'rename-to', value: name, spellcheck: false }), err = h('div', { class: 'form-err' })
    const go = async () => {
      const to = input.value.trim()
      if (to === name) { close(); return }
      const e = validName(to, f)
      if (e) { err.textContent = e; return }
      try {
        await w.rename(name, to)
        editor.forget(name)
        files = w.files
        openTabs = openTabs.map(x => (x === name ? to : x))
        close()
        openFile(active === name ? to : active)
        compile('edit'); paintSave(); persist()
        const left = w.files.filter(x => !x.library && x !== f && new RegExp(`(?<!\\w)${name}(?!\\w)`, 'i').test(x.text)).length
        if (left) toast(`${left} other file${left > 1 ? 's' : ''} still use${left > 1 ? '' : 's'} the name ${name}. Shift+F12 on it lists the places`, 6000)
      } catch (x) { err.textContent = (x as Error).message }
    }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') go() })
    return h('div', null,
      h('h2', null, `Rename ${name}`),
      h('p', null, 'The file, its declaration and the project are changed. Code in other files that uses the old name is not.'),
      h('label', { class: 'block', for: 'rename-to' }, 'New name'), input, err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Rename')))
  })
}

/** Look every now and then whether something else changed the files: TwinCAT, git, another editor. */
let looking = false
async function lookAtDisk() {
  const w = ws
  if (!w || looking || document.visibilityState !== 'visible') return
  looking = true
  try {
    await saving
    const r = await w.refresh()
    if (!r || ws !== w || !(r.structure || r.reloaded.length || r.conflicts.length)) return
    files = w.files
    for (const n of r.reloaded) { const f = w.file(n); if (f) editor.replace(n, f.text) }
    if (r.structure) openFile(fileIndex(active) >= 0 ? active : openTabs.find(t => fileIndex(t) >= 0) ?? (files[0] ? idOf(files[0]) : ''))
    paintNote(); paintSave()
    compile('edit')
    const n = r.reloaded.length
    if (n) toast(n === 1 ? `${r.reloaded[0]} was changed on disk and loaded again` : `${n} files were changed on disk and loaded again`)
    else if (r.structure) toast('The project was changed on disk and loaded again')
  } catch (e) {
    if (!offline) { offline = true; say('error', (e as Error).message); toast((e as Error).message, 7000) }
    return
  } finally { looking = false }
  offline = false
}
let offline = false
window.addEventListener('focus', () => lookAtDisk())
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') ws?.keepDrafts() })
{
  const again = async () => { const t = performance.now(); await lookAtDisk(); setTimeout(again, Math.max(2000, (performance.now() - t) * 20)) }
  setTimeout(again, 2000)
}

async function connect() {
  try { await openFolder(await ServerDisk.connect()) } catch (e) { toast((e as Error).message, 8000) }
}

// ───────── the loop ─────────
let last = performance.now()
let acc = 0
let lastUi = 0
function refreshUi(force = false) {
  paintCount()
  if (tool === 'watch') watch.refresh(force)
  if (tool === 'reqs') reqs.refresh()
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
const known = (id: string) => !!exampleById(id) || !!modelById(id)
function startPlayground() {
  const saved = loadLocal()
  if (saved && saved.modified) {
    setProject({ files: saved.files, example: saved.example ?? null, scene: sceneById(saved.scene ?? undefined) ?? null, scope: saved.scope ?? [], active: saved.active, cycleMs: saved.cycleMs, modified: true, sysml: saved.sysml }, true)
  } else {
    loadExample(saved?.example && known(saved.example) ? saved.example : DEFAULT_EXAMPLE, true)
  }
}
async function start() {
  requestAnimationFrame(frame)
  const hash = location.hash.slice(1)
  if (hash.startsWith('p=')) {
    const p = decodeProject(hash.slice(2))
    if (p) {
      setProject({ files: p.files, example: p.example ?? null, scene: sceneById(p.scene ?? undefined) ?? null, scope: p.scope ?? [], cycleMs: p.cycleMs, modified: true, sysml: p.sysml }, true)
      return
    }
    toast('This link could not be read. Here is an example instead.', 5000)
  } else if (hash && known(hash)) {
    loadExample(hash, true)
    return
  }
  // with a folder behind the page, that is what to show; the examples only when it has no project
  if (servedByIde()) { await connect(); if (!ws) startPlayground(); return }
  startPlayground()
  if (SANDBOX) return
  remembered = canPickFolder() ? await lastFolder() : null
  // Chrome may have been told to allow this folder on every visit: then go on where it was left
  if (remembered && pref('folder') === 'open' && !location.hash.startsWith('#p=') && await remembered.allowed(false).catch(() => false)) await openFolder(remembered)
}
window.addEventListener('hashchange', () => {
  const hash = location.hash.slice(1)
  if (hash && hash !== exampleId && known(hash) && !modified && !ws) loadExample(hash, true)
})
start()
