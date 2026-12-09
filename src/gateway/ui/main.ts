import '@fontsource-variable/manrope'
import '@fontsource-variable/jetbrains-mono'
import '../../style.css'
import './gateway.css'

import { fmtTime } from '../../engine/types'
import { drawBattery, type BatteryState } from '../../scenes/battery'
import { clear, h, icon } from '../../ui/dom'
import type { AlarmDef, AlarmEvent, AlarmState, AuditEvent, DeviceInfo, Role, TagInfo, Update } from '../core'
import { DEMO_DEVICE } from '../demo'
import { connect, type Api, type Me } from './api'
import stationPicture from './assets/station-dusk.jpg'
import { Trend, fmtNum, palette, sparkline, type TrendSeries } from './trend'

type TagX = TagInfo & { history: boolean }
type Val = [boolean | number | string | null, string, number]
interface Page { title: string; build(host: HTMLElement): void; onValues?(changed: string[]): void; every?: () => void; leave?: () => void }

const root = document.getElementById('gw')!
let api: Api
let me: Me
let tags: TagX[] = []
const byPath = new Map<string, TagX>()
const values = new Map<string, Val>()
let status: any = null
let alarms: { active: AlarmState[]; journal: AlarmEvent[]; defs: AlarmDef[] } = { active: [], journal: [], defs: [] }
let linkUp = true
let page: Page | null = null
let pageHost: HTMLElement
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 }
const can = (role: Role) => !!me.user && RANK[me.user.role] >= RANK[role]

const ICONS: Record<string, string> = {
  overview: '<rect x="3" y="3" width="6" height="6" rx="1.2"/><rect x="11" y="3" width="6" height="6" rx="1.2"/><rect x="3" y="11" width="6" height="6" rx="1.2"/><rect x="11" y="11" width="6" height="6" rx="1.2"/>',
  process: '<path d="M3 17V8l5 3V8l5 3V4h4v13z"/>',
  tags: '<path d="M3 5h14M3 10h14M3 15h9"/>',
  trends: '<path d="M3 15l4-5 3 3 3-7 4 5"/>',
  alarms: '<path d="M5 14V9a5 5 0 0 1 10 0v5l1.5 2h-13zM8.5 17.5a1.6 1.6 0 0 0 3 0"/>',
  devices: '<rect x="5" y="5" width="10" height="10" rx="1.5"/><path d="M8 2.5V5M12 2.5V5M8 15v2.5M12 15v2.5M2.5 8H5M2.5 12H5M15 8h2.5M15 12h2.5"/>',
  users: '<circle cx="10" cy="7" r="3"/><path d="M4 17a6 6 0 0 1 12 0"/>',
  audit: '<rect x="4.5" y="3.5" width="11" height="14" rx="1.5"/><path d="M7.5 8h5M7.5 11h5M7.5 14h3"/>',
}
const navIcon = (id: string) => h('span', { class: 'ico', html: `<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id]}</svg>` })

// ───────── helpers ─────────
const toasts = h('div', { class: 'toast-host', 'aria-live': 'polite' })
function toast(text: string, bad = false) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, text)
  toasts.append(t)
  setTimeout(() => t.remove(), bad ? 4500 : 2400)
}
async function rpc<T = any>(method: string, args?: unknown): Promise<T | undefined> {
  try { return await api.rpc<T>(method, args) } catch (e) {
    if ((e as any).signedOut) { location.reload(); return undefined }
    toast((e as Error).message, true)
    return undefined
  }
}
const shortName = (path: string) => path.slice(path.indexOf('/') + 1)
function label(t: TagX): string {
  const c = (t.comment ?? '').replace(/,\s*[^,]*$/, m => (t.unit && m.includes(t.unit) ? '' : m)).trim()
  return c ? c[0].toUpperCase() + c.slice(1) : shortName(t.path)
}
function fmt(t: TagX | undefined, v: Val[0] | undefined): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'string') return v
  if (!t) return String(v)
  if (t.kind === 'enum') return t.enumNames?.[v] ?? String(v)
  if (t.kind === 'time') return fmtTime(v, t.type)
  if (t.kind === 'real') return fmtNum(v)
  return String(v)
}
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false })
const ago = (ms: number) => ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3600_000 ? `${Math.floor(ms / 60_000)} min` : ms < 86_400_000 ? `${Math.floor(ms / 3600_000)} h ${Math.floor((ms % 3600_000) / 60_000)} min` : `${Math.floor(ms / 86_400_000)} d ${Math.floor((ms % 86_400_000) / 3600_000)} h`
const PRIO = ['', 'Critical', 'High', 'Medium', 'Low']
const prioChip = (p: number) => h('span', { class: `gw-prio p${p}` }, PRIO[p] ?? String(p))
const stateChip = (s: DeviceInfo['status']) => h('span', { class: 'pill ' + (s === 'running' ? 'run' : s === 'fault' ? 'stop' : 'pause') }, s.toUpperCase())
const empty = (text: string) => h('div', { class: 'empty' }, text)
function table(head: string[], rows: (Node | string)[][], cls = ''): HTMLElement {
  return h('div', { class: 'gw-table-wrap' }, h('table', { class: 'gw-table ' + cls },
    h('thead', null, h('tr', null, ...head.map(x => h('th', null, x)))),
    h('tbody', null, ...rows.map(r => h('tr', null, ...r.map(c => h('td', null, c)))))))
}
async function write(path: string, value: unknown, done?: string) {
  if (await rpc('write', { path, value }) !== undefined && done) toast(done)
}

// ───────── pages ─────────
function overview(): Page {
  let tiles: { path: string; valueEl: HTMLElement; cv: HTMLCanvasElement }[] = []
  let alarmBox: HTMLElement, deviceBox: HTMLElement
  const paintDevices = () => {
    clear(deviceBox)
    for (const d of (status?.devices ?? []) as DeviceInfo[]) {
      deviceBox.append(h('div', { class: 'gw-card gw-device' }, h('div', { class: 'gw-row' }, h('b', null, d.name), stateChip(d.status)),
        h('div', { class: 'gw-dim' }, d.kind), h('div', { class: 'gw-detail' }, d.detail), h('div', { class: 'gw-dim' }, `${d.tags} tags`)))
    }
  }
  const paintAlarms = () => {
    clear(alarmBox)
    if (!alarms.active.length) { alarmBox.append(h('div', { class: 'gw-ok' }, icon('check'), 'No active alarms')); return }
    for (const a of alarms.active.slice(0, 6)) alarmBox.append(alarmRow(a))
    if (alarms.active.length > 6) alarmBox.append(h('a', { class: 'gw-link', href: '#alarms' }, `and ${alarms.active.length - 6} more`))
  }
  const sparks = async () => {
    const paths = tiles.map(t => t.path).filter(p => byPath.get(p)?.history)
    if (!paths.length) return
    const now = Date.now()
    const series = await rpc<{ path: string; t: number[]; v: number[] }[]>('history', { paths, from: now - 600_000, to: now, points: 160 })
    const colors = palette()
    series?.forEach((s, i) => { const tile = tiles.find(t => t.path === s.path); if (tile) sparkline(tile.cv, s.t, s.v, colors[i % colors.length]) })
  }
  return {
    title: 'Overview',
    build(host) {
      deviceBox = h('div', { class: 'gw-grid' })
      alarmBox = h('div', { class: 'gw-card gw-alarm-list' })
      const tileBox = h('div', { class: 'gw-grid tiles' })
      tiles = []
      for (const path of (status?.pinned ?? []) as string[]) {
        const t = byPath.get(path)
        if (!t) continue
        const valueEl = h('span', { class: 'gw-big' })
        const cv = h('canvas', { class: 'gw-spark' })
        tileBox.append(h('div', { class: 'gw-card gw-tile' }, h('div', { class: 'gw-tile-label', title: path }, label(t)), h('div', null, valueEl, h('span', { class: 'gw-unit' }, t.unit ?? '')), cv))
        tiles.push({ path, valueEl, cv })
      }
      if (!tiles.length) tileBox.append(empty('Nothing is pinned yet. Open Tags and press the pin next to a value to see it here.'))
      host.append(
        h('div', { class: 'gw-stats' },
          stat('Devices', String(status?.devices?.length ?? 0)), stat('Tags', String(status?.tags ?? 0)), stat('Recorded', String(status?.historyTags ?? 0)),
          stat('Running for', ago(status?.uptimeMs ?? 0), 'gw-uptime')),
        h('h2', null, 'Devices'), deviceBox, h('h2', null, 'Pinned values'), tileBox, h('h2', null, 'Alarms'), alarmBox)
      paintDevices(); paintAlarms()
      this.onValues!(tiles.map(t => t.path))
      setTimeout(sparks, 50)
    },
    onValues(changed) { for (const t of tiles) if (changed.includes(t.path)) t.valueEl.textContent = fmt(byPath.get(t.path), values.get(t.path)?.[0]) },
    every() {
      paintDevices(); paintAlarms(); sparks()
      const up = document.querySelector('.gw-uptime .gw-stat-v')
      if (up) up.textContent = ago(status?.uptimeMs ?? 0)
    },
  }
}
const stat = (name: string, value: string, cls = '') => h('div', { class: 'gw-stat ' + cls }, h('div', { class: 'gw-stat-v' }, value), h('div', { class: 'gw-stat-n' }, name))

function alarmRow(a: AlarmState): HTMLElement {
  const state = a.active ? (a.acked ? 'Active, acknowledged' : 'Active') : 'Cleared, not acknowledged'
  return h('div', { class: `gw-alarm p${a.priority}` + (a.active && !a.acked ? ' fresh' : '') + (!a.active ? ' cleared' : '') },
    prioChip(a.priority), h('div', { class: 'gw-alarm-main' }, h('b', null, a.name), h('span', { class: 'gw-dim' }, `${state} · since ${clock(a.since)}${a.ackedBy ? ` · acknowledged by ${a.ackedBy}` : ''}`)),
    !a.acked && can('operator') ? h('button', { class: 'btn small', onclick: async () => { await rpc('ack', { id: a.id }); refreshAlarms() } }, 'Acknowledge') : null)
}

function processPage(): Page {
  const P = (n: string) => `${DEMO_DEVICE}/${n}`
  const g = (n: string) => values.get(P(n))?.[0]
  const st: BatteryState = { level: 0, inflow: 0, outflow: 0, pressure: 0, valve: 1, hh: false, pumps: [{ cmd: false, running: false, tripped: false, speed: 0 }, { cmd: false, running: false, tripped: false, speed: 0 }] }
  let view: { render(): void; destroy(): void } | null = null
  let raf = 0
  let side: HTMLElement
  let stage: HTMLElement, switcher: HTMLElement
  let in3d = (() => { try { return localStorage.getItem('firstscan.process3d') === '1' } catch { return false } })()
  let token = 0
  const trip = (i: 0 | 1) => write(`${DEMO_DEVICE}/Sim.TripPump${i ? 'B' : 'A'}`, !st.pumps[i].tripped)
  /** Shows the station as a diagram or in 3D. The 3D code is fetched only when asked for. */
  const show = async () => {
    const mine = ++token
    view?.destroy()
    view = null
    clear(switcher)
    for (const [label, on] of [['Diagram', false], ['3D', true]] as [string, boolean][]) {
      switcher.append(h('button', { class: 'btn small gw-toggle' + (in3d === on ? ' on' : ''), 'aria-pressed': String(in3d === on), onclick: () => { in3d = on; try { localStorage.setItem('firstscan.process3d', on ? '1' : '0') } catch { /* fine */ } show() } }, label))
    }
    if (in3d) {
      try {
        const { mountPlant3d } = await import('./plant3d')
        // models are optional: whatever .glb files sit in assets/models are picked up at build time
        const found = import.meta.glob('./assets/models/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
        const model = (name: string) => Object.entries(found).find(([k]) => k.endsWith(`/${name}.glb`))?.[1]
        const v = await mountPlant3d(stage, st, { onTrip: can('operator') ? trip : undefined, models: { pump: model('pump'), valve: model('valve'), vessel: model('vessel'), skid: model('skid'), support: model('support') } })
        if (mine !== token) { v.destroy(); return }
        view = v
      } catch (e) {
        if (mine !== token) return
        toast(`The 3D view could not start (${(e as Error).message}). Showing the diagram.`, true)
        in3d = false
        show()
      }
    } else view = drawBattery(stage, st, can('operator') ? trip : undefined)
  }
  const num = (n: string) => Number(g(n) ?? 0)
  const sync = () => {
    st.level = num('GVL_HMI.fLevel'); st.inflow = num('GVL_HMI.fInflow'); st.outflow = num('GVL_HMI.fOutflow'); st.pressure = num('GVL_HMI.fPressure')
    st.valve = typeof g('Sim.ValvePosition') === 'number' ? num('Sim.ValvePosition') : g('GVL_IO.bInletValveOpen') ? 1 : 0
    st.hh = !!g('GVL_IO.bLevelSwitchHH')
    st.startLevel = num('GVL_HMI.fStartLevel'); st.stopLevel = num('GVL_HMI.fStopLevel')
    st.pumps[0] = { cmd: !!g('GVL_IO.bPumpAStart'), running: !!g('GVL_IO.bPumpARunning'), tripped: !!g('GVL_IO.bPumpATripped'), speed: 0 }
    st.pumps[1] = { cmd: !!g('GVL_IO.bPumpBStart'), running: !!g('GVL_IO.bPumpBRunning'), tripped: !!g('GVL_IO.bPumpBTripped'), speed: 0 }
  }
  const op = can('operator')
  const setpoint = (name: string, text: string) => {
    const input = h('input', { class: 'gw-input', id: 'sp-' + name, type: 'number', step: '1', min: '0', max: '100', disabled: !op, value: String(g(name) ?? '') })
    input.addEventListener('change', () => write(P(name), input.value, `${text} set to ${input.value} %`))
    return h('label', { class: 'gw-field', for: 'sp-' + name }, h('span', null, text), h('span', { class: 'gw-field-in' }, input, h('span', { class: 'gw-unit' }, '%')))
  }
  const paintSide = () => {
    const auto = !!g('GVL_HMI.bAuto')
    const active = document.activeElement
    if (active && side.contains(active) && active.tagName === 'INPUT') return // do not rebuild under someone typing
    clear(side)
    const toggleBtn = (text: string, on: boolean, act: () => void, cls = '') => h('button', { class: 'btn gw-toggle' + (on ? ' on' : '') + (cls ? ' ' + cls : ''), disabled: !op, 'aria-pressed': String(on), onclick: act }, text)
    side.append(
      h('div', { class: 'gw-card' }, h('h3', null, 'Level control'),
        h('div', { class: 'gw-seg' }, toggleBtn('Automatic', auto, () => write(P('GVL_HMI.bAuto'), true, 'Automatic level control on')), toggleBtn('Manual', !auto, () => write(P('GVL_HMI.bAuto'), false, 'Manual mode: the pumps follow the buttons below'))),
        auto ? null : h('div', { class: 'gw-seg' }, toggleBtn('Run P-101A', !!g('GVL_HMI.bManualA'), () => write(P('GVL_HMI.bManualA'), !g('GVL_HMI.bManualA'))), toggleBtn('Run P-101B', !!g('GVL_HMI.bManualB'), () => write(P('GVL_HMI.bManualB'), !g('GVL_HMI.bManualB')))),
        setpoint('GVL_HMI.fStartLevel', 'Start pumping above'), setpoint('GVL_HMI.fStopLevel', 'Stop pumping below'), setpoint('GVL_HMI.fHighLevel', 'Second pump above'),
        h('button', { class: 'btn', disabled: !op, onclick: () => write(P('GVL_HMI.bReset'), true, 'Reset sent') }, 'Reset faults and shutdown')),
      h('div', { class: 'gw-card' }, h('h3', null, 'Status'),
        kv('Duty pump', fmt(byPath.get(P('GVL_HMI.eDuty')), g('GVL_HMI.eDuty')).replace('Pump', 'P-101')),
        kv('Inlet', g('GVL_HMI.bShutdown') ? 'SHUT (high-high level)' : 'Open', g('GVL_HMI.bShutdown') ? 'bad' : ''),
        kv('Pumped since start', `${num('GVL_HMI.fTotalOut').toFixed(1)} m3`),
        kv('P-101A', `${g('MAIN.fbPumpA.nStarts') ?? 0} starts · ${(num('MAIN.fbPumpA.fRunHours') * 60).toFixed(1)} min`),
        kv('P-101B', `${g('MAIN.fbPumpB.nStarts') ?? 0} starts · ${(num('MAIN.fbPumpB.fRunHours') * 60).toFixed(1)} min`)),
      h('div', { class: 'gw-card gw-simbox' }, h('h3', null, 'Simulated plant'), h('p', { class: 'gw-dim' }, 'These act on the plant, not on the PLC. Trip a pump and watch the code react.'),
        h('div', { class: 'gw-seg' }, toggleBtn('Trip P-101A', !!g('Sim.TripPumpA'), () => write(P('Sim.TripPumpA'), !g('Sim.TripPumpA')), 'danger'), toggleBtn('Trip P-101B', !!g('Sim.TripPumpB'), () => write(P('Sim.TripPumpB'), !g('Sim.TripPumpB')), 'danger')),
        (() => {
          const r = h('input', { type: 'range', id: 'well-rate', min: '0', max: '2', step: '0.1', value: String(g('Sim.WellRate') ?? 1), disabled: !op })
          r.addEventListener('change', () => write(P('Sim.WellRate'), r.value, `Wells at ${Math.round(+r.value * 100)} %`))
          return h('label', { class: 'gw-field', for: 'well-rate' }, h('span', null, 'Production of the wells'), r)
        })()))
  }
  const kv = (k: string, v: string, cls = '') => h('div', { class: 'gw-kv' }, h('span', null, k), h('b', { class: cls }, v))
  return {
    title: 'Process',
    build(host) {
      if (![...byPath.keys()].some(p => p.startsWith(DEMO_DEVICE + '/'))) { host.append(empty('This screen belongs to the demo pump station, which is not running on this gateway. Screens you can build yourself are on the roadmap.')); return }
      stage = h('div', { class: 'gw-stage' })
      switcher = h('div', { class: 'gw-seg gw-view-switch' })
      side = h('div', { class: 'gw-side-col' })
      host.append(h('div', { class: 'gw-process' }, h('div', { class: 'gw-card gw-stage-card' }, h('div', { class: 'gw-stage-head' }, h('span', { class: 'gw-dim' }, op ? 'Click a pump to trip it or to reset it.' : 'Pump station V-100'), switcher), stage), side))
      sync()
      const loop = () => { sync(); view?.render(); raf = requestAnimationFrame(loop) }
      loop()
      show()
      paintSide()
    },
    every() { if (side) paintSide() },
    onValues(changed) { if (side && changed.some(c => /bAuto|bManual|Sim\.Trip|bShutdown|eDuty/.test(c))) paintSide() },
    leave() { token++; cancelAnimationFrame(raf); view?.destroy() },
  }
}

function tagsPage(): Page {
  let rows = new Map<string, { val: HTMLElement; q: HTMLElement }>()
  let body: HTMLElement, filter: HTMLInputElement
  const paint = () => {
    clear(body)
    rows = new Map()
    const q = filter.value.trim().toLowerCase()
    const list = tags.filter(t => !q || t.path.toLowerCase().includes(q) || (t.comment ?? '').toLowerCase().includes(q))
    for (const t of list.slice(0, 600)) {
      const val = h(t.writable && can('operator') ? 'button' : 'span', { class: 'gw-val' + (t.writable && can('operator') ? ' editable' : ''), title: t.writable && can('operator') ? 'Click to change' : '' })
      if (t.writable && can('operator')) val.addEventListener('click', () => edit(t, val))
      const q2 = h('span', { class: 'gw-q' })
      const hist = h('button', { class: 'gw-flag' + (t.history ? ' on' : ''), title: t.history ? 'Recorded. Click to stop recording' : 'Click to record this tag', disabled: !can('admin') || t.kind === 'string', 'aria-pressed': String(t.history), onclick: async () => { if (await rpc('setHistory', { path: t.path, on: !t.history }) !== undefined) { t.history = !t.history; paint() } } }, navIcon('trends'))
      const pinned = (status?.pinned ?? []).includes(t.path)
      const pin = h('button', { class: 'gw-flag' + (pinned ? ' on' : ''), title: pinned ? 'On the overview. Click to remove' : 'Show on the overview', disabled: !can('operator'), 'aria-pressed': String(pinned), onclick: async () => { const p = await rpc<string[]>('pin', { path: t.path, on: !pinned }); if (p) { status.pinned = p; paint() } } }, navIcon('overview'))
      body.append(h('tr', null,
        h('td', null, h('span', { class: 'gw-tagname' }, shortName(t.path)), t.io ? h('span', { class: 'io-badge ' + t.io }, t.io === 'in' ? 'I' : 'Q') : null, t.comment ? h('div', { class: 'gw-dim gw-comment' }, t.comment) : null),
        h('td', { class: 'gw-dim' }, t.device), h('td', { class: 'gw-mono gw-dim' }, t.type),
        h('td', null, val, t.unit ? h('span', { class: 'gw-unit' }, t.unit) : null), h('td', null, q2), h('td', { class: 'gw-flags' }, hist, pin)))
      rows.set(t.path, { val, q: q2 })
    }
    if (!list.length) body.append(h('tr', null, h('td', { colspan: 6 }, empty(`No tag contains “${filter.value}”.`))))
    update([...rows.keys()])
  }
  const update = (changed: string[]) => {
    for (const p of changed) {
      const r = rows.get(p)
      if (!r || r.val.querySelector('input')) continue
      const v = values.get(p)
      r.val.textContent = fmt(byPath.get(p), v?.[0])
      r.val.classList.toggle('on', v?.[0] === true)
      r.q.textContent = v ? (v[1] === 'good' ? '' : 'bad') : ''
    }
  }
  const edit = (t: TagX, el: HTMLElement) => {
    if (t.kind === 'bool') { write(t.path, !values.get(t.path)?.[0]); return }
    const input = h('input', { class: 'gw-input small', id: 'tag-edit', value: String(values.get(t.path)?.[0] ?? ''), 'aria-label': `New value for ${t.name}` })
    let closed = false
    // removing the box fires blur, which would close it a second time
    const done = () => { if (closed) return; closed = true; input.remove(); update([t.path]) }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { write(t.path, input.value, `${shortName(t.path)} written`); done() } else if (e.key === 'Escape') done() })
    input.addEventListener('blur', done)
    input.addEventListener('click', e => e.stopPropagation())
    el.textContent = ''
    el.append(input)
    input.focus(); input.select()
  }
  return {
    title: 'Tags',
    build(host) {
      filter = h('input', { class: 'gw-input', id: 'tag-filter', type: 'search', placeholder: 'Find a tag by name or description', 'aria-label': 'Find a tag', oninput: paint })
      body = h('tbody')
      host.append(h('div', { class: 'gw-toolbar' }, filter, h('span', { class: 'gw-dim' }, `${tags.length} tags`)),
        h('div', { class: 'gw-table-wrap' }, h('table', { class: 'gw-table tags' }, h('thead', null, h('tr', null, ...['Tag', 'Device', 'Type', 'Value', '', 'Record · Pin'].map(x => h('th', null, x)))), body)))
      paint()
    },
    onValues: update,
  }
}

function trendsPage(): Page {
  let chosen: string[] = []
  let range = 600_000
  let trend: Trend, legend: HTMLElement, list: HTMLElement
  let busy = false
  const load = async () => {
    if (busy || !chosen.length) { if (!chosen.length) trend.set([], 0, 1); return }
    busy = true
    const now = Date.now()
    const series = await rpc<{ path: string; t: number[]; v: number[] }[]>('history', { paths: chosen, from: now - range, to: now, points: 900 })
    busy = false
    if (!series) return
    const colors = palette()
    const data: TrendSeries[] = series.map((s, i) => { const t = byPath.get(s.path)!; return { label: label(t), unit: t.unit, bool: t.kind === 'bool', t: s.t, v: s.v, color: colors[i % colors.length] } })
    trend.set(data, now - range, now)
    if (legend.childElementCount !== data.length) {
      clear(legend)
      data.forEach((d, i) => legend.append(h('div', { class: 'gw-legend', style: { height: (d.bool ? 30 : 96) + 10 + 'px' } }, h('span', { class: 'swatch', style: { background: d.color } }), h('div', null, h('div', { class: 'gw-legend-name', title: chosen[i] }, d.label), h('div', { class: 'gw-legend-val' })))))
    }
  }
  const paintList = () => {
    clear(list)
    const recorded = tags.filter(t => t.history)
    if (!recorded.length) list.append(empty('No tag is recorded yet. Open Tags and switch recording on for the ones you want.'))
    for (const t of recorded) {
      const id = 'tr-' + t.path.replace(/[^A-Za-z0-9]/g, '_')
      const cb = h('input', { type: 'checkbox', id, checked: chosen.includes(t.path) })
      cb.addEventListener('change', () => { chosen = cb.checked ? [...chosen, t.path].slice(-8) : chosen.filter(p => p !== t.path); clear(legend); paintList(); load() })
      list.append(h('label', { class: 'gw-check', for: id }, cb, h('span', null, label(t), h('span', { class: 'gw-dim gw-mono' }, ' ' + shortName(t.path)))))
    }
  }
  return {
    title: 'Trends',
    build(host) {
      const recorded = tags.filter(t => t.history)
      chosen = recorded.filter(t => (status?.pinned ?? []).includes(t.path)).map(t => t.path).slice(0, 4)
      const firstBool = recorded.find(t => t.kind === 'bool')
      if (firstBool && chosen.length < 5) chosen.push(firstBool.path)
      if (!chosen.length) chosen = recorded.slice(0, 4).map(t => t.path)
      const cv = h('canvas', { class: 'gw-trend' })
      legend = h('div', { class: 'gw-legends' })
      list = h('div', { class: 'gw-card gw-checklist' })
      const sel = h('select', { class: 'select', id: 'trend-range', 'aria-label': 'Time span', onchange: (e: Event) => { range = +(e.target as HTMLSelectElement).value; load() } },
        ...[[120_000, 'Last 2 minutes'], [600_000, 'Last 10 minutes'], [3600_000, 'Last hour'], [8 * 3600_000, 'Last 8 hours'], [24 * 3600_000, 'Last 24 hours']].map(([v, l]) => h('option', { value: v, selected: v === range }, String(l))))
      host.append(h('div', { class: 'gw-toolbar' }, sel, h('span', { class: 'gw-dim' }, 'Recorded on change, at most four times a second. Move the mouse over the chart to read values.')),
        h('div', { class: 'gw-trends' }, h('div', { class: 'gw-card gw-chart' }, legend, h('div', { class: 'gw-plot' }, cv)), list))
      trend = new Trend(cv, (vals, t) => {
        legend.querySelectorAll('.gw-legend-val').forEach((el, i) => {
          const tag = byPath.get(chosen[i])
          const v = t === null ? values.get(chosen[i])?.[0] : vals[i]
          el.textContent = v === null || v === undefined ? '' : tag?.kind === 'bool' ? (v ? 'TRUE' : 'FALSE') : `${fmt(tag, typeof v === 'boolean' ? v : (v as number))} ${tag?.unit ?? ''}`
        })
      })
      paintList(); load()
    },
    every: load,
  }
}

function alarmsPage(): Page {
  let host: HTMLElement
  const paint = () => {
    clear(host)
    const active = h('div', { class: 'gw-card gw-alarm-list' })
    if (!alarms.active.length) active.append(h('div', { class: 'gw-ok' }, icon('check'), 'No active alarms'))
    for (const a of alarms.active) active.append(alarmRow(a))
    const unacked = alarms.active.filter(a => !a.acked).length
    host.append(h('div', { class: 'gw-toolbar' }, h('h2', null, 'Active'), h('span', { class: 'spacer' }),
      unacked > 1 && can('operator') ? h('button', { class: 'btn', onclick: async () => { await rpc('ackAll'); refreshAlarms() } }, `Acknowledge all ${unacked}`) : null), active,
      h('h2', null, 'Journal'),
      alarms.journal.length ? table(['Time', 'Alarm', 'Priority', 'Event', 'By'], alarms.journal.slice(0, 80).map(e => [clock(e.t), e.name, prioChip(e.priority), e.kind === 'active' ? 'Became active' : e.kind === 'cleared' ? 'Cleared' : 'Acknowledged', e.user ?? ''])) : empty('Nothing has happened yet.'),
      h('h2', null, 'Configured alarms'),
      table(['Alarm', 'Tag', 'Condition', 'Priority', ''], alarms.defs.map(d => [d.name, h('span', { class: 'gw-mono gw-dim' }, shortName(d.tag)),
        d.mode === 'true' ? 'is TRUE' : d.mode === 'false' ? 'is FALSE' : `${d.mode} ${d.limit}${byPath.get(d.tag)?.unit ? ' ' + byPath.get(d.tag)!.unit : ''}`, prioChip(d.priority),
        can('admin') ? h('button', { class: 'btn ghost small', onclick: async () => { await rpc('removeAlarm', { id: d.id }); refreshAlarms() } }, 'Remove') : ''])))
    if (can('admin')) host.append(alarmForm())
  }
  const alarmForm = () => {
    const tagSel = h('select', { class: 'select', id: 'al-tag', 'aria-label': 'Tag' }, ...tags.filter(t => t.kind !== 'string').map(t => h('option', { value: t.path }, shortName(t.path))))
    const name = h('input', { class: 'gw-input', id: 'al-name', placeholder: 'Name, for example “Level above 80 %”', 'aria-label': 'Alarm name' })
    const mode = h('select', { class: 'select', id: 'al-mode', 'aria-label': 'Condition' }, ...[['above', 'goes above'], ['below', 'goes below'], ['true', 'is TRUE'], ['false', 'is FALSE']].map(([v, l]) => h('option', { value: v }, l)))
    const limit = h('input', { class: 'gw-input small', id: 'al-limit', type: 'number', value: '80', 'aria-label': 'Limit' })
    const prio = h('select', { class: 'select', id: 'al-prio', 'aria-label': 'Priority' }, ...[1, 2, 3, 4].map(p => h('option', { value: p, selected: p === 3 }, PRIO[p])))
    return h('div', { class: 'gw-card gw-form' }, h('h3', null, 'Add an alarm'), h('div', { class: 'gw-form-row' }, name, tagSel, mode, limit, prio,
      h('button', { class: 'btn primary', onclick: async () => { if (await rpc('setAlarm', { def: { tag: tagSel.value, name: name.value, mode: mode.value, limit: +limit.value, priority: +prio.value } })) { toast('Alarm added'); refreshAlarms() } } }, 'Add')))
  }
  return { title: 'Alarms', build(h0) { host = h0; paint() }, every: () => { if (!host.querySelector('input:focus, select:focus')) paint() } }
}

function devicesPage(): Page {
  let host: HTMLElement
  const paint = () => {
    clear(host)
    for (const d of (status?.devices ?? []) as DeviceInfo[]) {
      const act = (action: string, done: string) => async () => { if (await rpc('device', { id: d.id, action })) { toast(done); await refreshStatus(); paint() } }
      host.append(h('div', { class: 'gw-card gw-device wide' }, h('div', { class: 'gw-row' }, h('b', null, d.name), stateChip(d.status)),
        h('div', { class: 'gw-dim' }, `${d.kind} · ${d.tags} tags · id ${d.id}`), h('div', { class: 'gw-detail' }, d.detail),
        can('admin') ? h('div', { class: 'gw-row start' },
          d.status === 'running' ? h('button', { class: 'btn', onclick: act('stop', 'Stopped') }, 'Stop') : h('button', { class: 'btn', onclick: act('start', 'Started') }, 'Start'),
          h('button', { class: 'btn', onclick: act('reset', 'Reset: all variables are back at their start values') }, 'Reset (cold start)')) : null))
    }
    host.append(h('div', { class: 'gw-card gw-note' }, h('b', null, 'Adding devices'),
      h('p', null, 'Devices are chosen when the gateway starts. Run your own Structured Text as a simulated PLC with --project <folder>. Read a Beckhoff controller over ADS with --ads <address> --ads-net-id <its AMS Net ID>; the controller needs a route for this computer. Let the simulated PLC answer on ADS itself with --serve-ads.'),
      h('p', null, 'ADS support is new: it is tested against an independent open-source ADS client, not yet against a physical controller.')))
  }
  return { title: 'Devices', build(h0) { host = h0; paint() }, every: paint }
}

function usersPage(): Page {
  let host: HTMLElement
  const paint = async () => {
    const users = await rpc<{ name: string; role: Role }[]>('users')
    clear(host)
    if (!users) { host.append(empty('Accounts exist on an installed gateway. This is the demo, where everyone is the administrator.')); return }
    const name = h('input', { class: 'gw-input', id: 'u-name', placeholder: 'Name', 'aria-label': 'Name', autocomplete: 'off' })
    const pass = h('input', { class: 'gw-input', id: 'u-pass', type: 'password', placeholder: 'Password, 8 characters or more', 'aria-label': 'Password', autocomplete: 'new-password' })
    const role = h('select', { class: 'select', id: 'u-role', 'aria-label': 'Role' }, ...[['viewer', 'Viewer: may look'], ['operator', 'Operator: may write and acknowledge'], ['admin', 'Administrator: may change everything']].map(([v, l]) => h('option', { value: v }, l)))
    const old = h('input', { class: 'gw-input', id: 'p-old', type: 'password', placeholder: 'Current password', 'aria-label': 'Current password', autocomplete: 'current-password' })
    const neu = h('input', { class: 'gw-input', id: 'p-new', type: 'password', placeholder: 'New password', 'aria-label': 'New password', autocomplete: 'new-password' })
    host.append(table(['Name', 'Role', ''], users.map(u => [u.name, u.role, u.name === me.user?.name ? h('span', { class: 'gw-dim' }, 'you') : h('button', { class: 'btn ghost small', onclick: async () => { await rpc('removeUser', { name: u.name }); paint() } }, 'Remove')])),
      h('div', { class: 'gw-card gw-form' }, h('h3', null, 'Add an account or change one'), h('div', { class: 'gw-form-row' }, name, pass, role,
        h('button', { class: 'btn primary', onclick: async () => { if (await rpc('setUser', { name: name.value, role: role.value, password: pass.value || undefined })) { toast('Saved'); paint() } } }, 'Save'))),
      h('div', { class: 'gw-card gw-form' }, h('h3', null, 'Change your own password'), h('div', { class: 'gw-form-row' }, old, neu,
        h('button', { class: 'btn', onclick: async () => { if (await rpc('password', { old: old.value, new: neu.value })) { toast('Password changed'); old.value = neu.value = '' } } }, 'Change'))))
  }
  return { title: 'Users', build(h0) { host = h0; paint() } }
}

function auditPage(): Page {
  let host: HTMLElement
  const paint = async () => {
    const list = await rpc<AuditEvent[]>('audit')
    clear(host)
    host.append(h('p', { class: 'gw-dim' }, 'Every write, sign-in and change of settings, newest first.'),
      list?.length ? table(['Time', 'Who', 'What', 'Detail'], list.map(e => [new Date(e.t).toLocaleString([], { hour12: false }), e.user, e.action, h('span', { class: 'gw-mono' }, e.detail)])) : empty('Nothing has been recorded yet.'))
  }
  return { title: 'Audit log', build(h0) { host = h0; paint() }, every: () => { paint() } }
}

// ───────── shell ─────────
const PAGES: { id: string; label: string; make: () => Page; role?: Role; serverOnly?: boolean }[] = [
  { id: 'overview', label: 'Overview', make: overview },
  { id: 'process', label: 'Process', make: processPage },
  { id: 'tags', label: 'Tags', make: tagsPage },
  { id: 'trends', label: 'Trends', make: trendsPage },
  { id: 'alarms', label: 'Alarms', make: alarmsPage },
  { id: 'devices', label: 'Devices', make: devicesPage },
  { id: 'users', label: 'Users', make: usersPage, role: 'admin', serverOnly: true },
  { id: 'audit', label: 'Audit log', make: auditPage, role: 'admin' },
]
let navEl: HTMLElement, titleEl: HTMLElement, bellEl: HTMLElement, linkEl: HTMLElement

function paintBell() {
  const unacked = alarms.active.filter(a => !a.acked).length, active = alarms.active.filter(a => a.active).length
  bellEl.className = 'gw-bell' + (unacked ? ' fresh' : active ? ' active' : '')
  clear(bellEl)
  bellEl.append(navIcon('alarms'), unacked ? `${unacked} new alarm${unacked > 1 ? 's' : ''}` : active ? `${active} active` : 'No alarms')
}
async function refreshAlarms() {
  const a = await rpc<typeof alarms>('alarms')
  if (a) { alarms = a; paintBell(); if (page?.title === 'Alarms' || page?.title === 'Overview') page.every?.() }
}
/** A device was browsed or reset: its list of tags changed. */
async function reloadTags() {
  const t = await rpc<TagX[]>('tags')
  if (!t) return
  tags = t.sort((a, b) => a.path.localeCompare(b.path))
  byPath.clear()
  for (const x of tags) byPath.set(x.path, x)
  for (const p of [...values.keys()]) if (!byPath.has(p)) values.delete(p)
  await refreshStatus()
  if (!pageHost.querySelector('input:focus')) go()
}
async function refreshStatus() {
  const s = await rpc('status')
  if (s) status = s
}

function go() {
  const id = location.hash.slice(1) || 'overview'
  const def = PAGES.find(p => p.id === id && (!p.role || can(p.role)) && !(p.serverOnly && api.mode === 'demo')) ?? PAGES[0]
  page?.leave?.()
  page = def.make()
  titleEl.textContent = page.title
  clear(pageHost)
  for (const a of navEl.querySelectorAll('a')) a.classList.toggle('active', a.getAttribute('href') === '#' + def.id)
  page.build(pageHost)
  pageHost.scrollTop = 0
}

function shell() {
  navEl = h('nav', { class: 'gw-nav', 'aria-label': 'Sections' },
    ...PAGES.filter(p => (!p.role || can(p.role)) && !(p.serverOnly && api.mode === 'demo')).map(p => h('a', { href: '#' + p.id }, navIcon(p.id), p.label)))
  titleEl = h('h1', null)
  bellEl = h('a', { class: 'gw-bell', href: '#alarms' })
  linkEl = h('span', { class: 'gw-link-state' })
  pageHost = h('main', { class: 'gw-page', id: 'page' })
  const userBox = h('div', { class: 'gw-user' })
  if (api.mode === 'demo') userBox.append(h('span', { class: 'gw-dim' }, 'Demo'))
  else if (me.user && me.user.name !== 'guest') userBox.append(h('span', null, me.user.name, h('span', { class: 'gw-dim' }, ` · ${me.user.role}`)), h('button', { class: 'btn ghost small', onclick: async () => { await api.logout(); location.reload() } }, 'Sign out'))
  else userBox.append(h('button', { class: 'btn small', onclick: () => loginScreen(true) }, 'Sign in'))
  root.append(
    h('div', { class: 'gw-shell' },
      h('aside', { class: 'gw-side' },
        h('div', { class: 'gw-brand' }, h('span', { class: 'brand-mark', html: '<svg viewBox="0 0 26 26" width="26" height="26"><path d="M5 17h5.5V9h5.5v8H21" fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' }), h('span', null, h('b', null, 'FirstScan'), h('span', null, 'Gateway'))),
        navEl,
        h('div', { class: 'gw-side-foot' }, h('div', null, me.gateway), h('div', null, `Version ${me.version}`),
          api.mode === 'demo' ? h('a', { href: '../' }, 'Open the code playground') : null,
          h('a', { href: 'https://github.com/Crossthread-ca/firstscan', target: '_blank', rel: 'noopener' }, 'Open source, by Crossthread'))),
      h('div', { class: 'gw-main' },
        api.mode === 'demo' ? h('div', { class: 'gw-banner' }, h('b', null, 'Demo.'), ' The pump station is simulated in your browser and controlled by real PLC code. Nothing is installed and nothing is saved. ', h('a', { href: 'https://github.com/Crossthread-ca/firstscan#gateway', target: '_blank', rel: 'noopener' }, 'Install the gateway')) : null,
        h('header', { class: 'gw-bar' }, titleEl, h('span', { class: 'spacer' }), bellEl, linkEl, userBox),
        pageHost)),
    toasts)
}

function loginScreen(overlay = false) {
  const name = h('input', { class: 'text-input', id: 'login-name', autocomplete: 'username', 'aria-label': 'Name', placeholder: 'Name' })
  const pass = h('input', { class: 'text-input', id: 'login-pass', type: 'password', autocomplete: 'current-password', 'aria-label': 'Password', placeholder: 'Password' })
  const err = h('div', { class: 'form-err', role: 'alert' })
  const submit = async (e: Event) => {
    e.preventDefault()
    try { await api.login(name.value.trim(), pass.value); location.reload() } catch (ex) { err.textContent = (ex as Error).message; pass.select() }
  }
  const card = h('form', { class: 'dialog gw-login', onsubmit: submit },
    h('div', { class: 'gw-brand dark' }, h('span', { class: 'brand-mark', html: '<svg viewBox="0 0 26 26" width="26" height="26"><path d="M5 17h5.5V9h5.5v8H21" fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' }), h('span', null, h('b', null, 'FirstScan'), h('span', null, 'Gateway'))),
    h('h2', null, `Sign in to ${me.gateway}`),
    h('label', { class: 'block', for: 'login-name' }, 'Name'), name, h('label', { class: 'block', for: 'login-pass' }, 'Password'), pass, err,
    h('div', { class: 'row end' }, overlay ? h('button', { class: 'btn', type: 'button', onclick: () => wrap.remove() }, 'Cancel') : null, h('button', { class: 'btn primary', type: 'submit' }, 'Sign in')),
    h('p', { class: 'gw-dim', style: { fontSize: '12px' } }, 'The first administrator password was printed in the terminal when the gateway started for the first time.'))
  const wrap = h('div', { class: overlay ? 'overlay' : 'gw-login-page', style: overlay ? null : { backgroundImage: `url(${stationPicture})` } }, card)
  ;(overlay ? document.body : root).append(wrap)
  name.focus()
}

async function start() {
  api = await connect()
  me = await api.me()
  document.title = `${me.gateway} · FirstScan Gateway`
  const saved = (() => { try { return localStorage.getItem('firstscan.theme') } catch { return null } })()
  if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved)
  if (!me.user) { loginScreen(); return }
  const [t, v] = await Promise.all([api.rpc<TagX[]>('tags'), api.rpc<Record<string, Val>>('values')])
  tags = t.sort((a, b) => a.path.localeCompare(b.path))
  for (const x of tags) byPath.set(x.path, x)
  for (const [p, val] of Object.entries(v)) values.set(p, val)
  await refreshStatus()
  shell()
  await refreshAlarms()
  api.subscribe((u: Update) => {
    const changed = Object.keys(u.values)
    for (const p of changed) values.set(p, u.values[p] as Val)
    if (changed.length) page?.onValues?.(changed)
    if (u.alarms) refreshAlarms()
    if (u.devices) refreshStatus()
    if (u.tags) reloadTags()
  }, up => {
    linkUp = up
    linkEl.className = 'gw-link-state' + (up ? ' up' : ' down')
    linkEl.textContent = up ? 'Live' : 'Connection lost, retrying'
    if (up) api.rpc<Record<string, Val>>('values').then(all => { for (const [p, val] of Object.entries(all)) values.set(p, val); page?.onValues?.(Object.keys(all)) }).catch(() => {})
  })
  window.addEventListener('hashchange', go)
  go()
  setInterval(async () => { if (!linkUp) return; await refreshStatus(); page?.every?.() }, 3000)
}
start().catch(e => { root.append(h('div', { class: 'empty' }, `The gateway page could not start: ${e.message}`)) })
