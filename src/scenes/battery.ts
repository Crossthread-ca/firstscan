// Pump station: a surge drum fed by wells, emptied by a duty and a standby
// transfer pump, with a high-high level shutdown on the inlet. The same plant
// runs in the playground and, headless, as the demo device of the gateway.

import { s } from '../ui/dom'
import { clamp, rng, svgRoot, text, toggle, type Goal, type SceneDef, type SceneIo, type SceneModel, type SimTag } from './scene'

export const BATTERY_IO = `// Inputs and outputs of the pump station.
// Analog values come in as raw counts: 0 .. 32767 covers the full range.
VAR_GLOBAL
    nLevelRaw       AT %I* : INT;    // drum level: 0 .. 32767 = 0 .. 100 %
    nInflowRaw      AT %I* : INT;    // flow from the wells: 0 .. 32767 = 0 .. 200 m3/h
    nOutflowRaw     AT %I* : INT;    // flow to treatment: 0 .. 32767 = 0 .. 400 m3/h
    nPressureRaw    AT %I* : INT;    // discharge pressure: 0 .. 32767 = 0 .. 16 bar
    bLevelSwitchHH  AT %I* : BOOL;   // hardwired high-high level switch
    bPumpARunning   AT %I* : BOOL;   // run feedback from the starter of P-101A
    bPumpBRunning   AT %I* : BOOL;   // run feedback from the starter of P-101B
    bPumpATripped   AT %I* : BOOL;   // motor protection of P-101A has tripped
    bPumpBTripped   AT %I* : BOOL;   // motor protection of P-101B has tripped
    bPumpAStart     AT %Q* : BOOL;   // start command to P-101A
    bPumpBStart     AT %Q* : BOOL;   // start command to P-101B
    bInletValveOpen AT %Q* : BOOL;   // inlet shutdown valve: TRUE = open
END_VAR
`

const VOLUME = 3.0          // m3
const PUMP_FLOW = 160       // m3/h for one pump
const SECOND_PUMP = 110     // what a second pump in parallel adds

export interface PumpState { cmd: boolean; running: boolean; tripped: boolean; speed: number }
/** What the drawing needs. The model provides it in the playground, live tags provide it in the gateway. */
export interface BatteryState {
  level: number          // %
  inflow: number         // m3/h
  outflow: number        // m3/h
  pressure: number       // bar
  valve: number          // 0 = closed .. 1 = open
  hh: boolean
  pumps: [PumpState, PumpState]
  startLevel?: number
  stopLevel?: number
  spilled?: boolean
}

export class BatteryModel implements SceneModel, BatteryState {
  level = 48
  inflow = 70
  outflow = 0
  pressure = 1.2
  valve = 1
  hh = false
  pumps: [PumpState, PumpState] = [{ cmd: false, running: false, tripped: false, speed: 0 }, { cmd: false, running: false, tripped: false, speed: 0 }]
  spilled = false
  /** Multiplies what the wells deliver: 1 = normal. */
  wellRate = 1
  private target = 70
  private nextTarget = 12
  private rand = rng(11)
  private starts = [0, 0]
  private pumpedDown = false
  private wasAbove = false
  private tookOver = false

  reset() {
    this.level = 48; this.inflow = 70; this.outflow = 0; this.pressure = 1.2; this.valve = 1; this.hh = false
    this.pumps = [{ cmd: false, running: false, tripped: false, speed: 0 }, { cmd: false, running: false, tripped: false, speed: 0 }]
    this.spilled = false; this.wellRate = 1
    this.target = 70; this.nextTarget = 12; this.rand = rng(11)
    this.starts = [0, 0]; this.pumpedDown = false; this.wasAbove = false; this.tookOver = false
  }

  step(dtMs: number, io: SceneIo) {
    const dt = dtMs / 1000
    const open = !!io.out('bInletValveOpen')
    this.pumps[0].cmd = !!io.out('bPumpAStart')
    this.pumps[1].cmd = !!io.out('bPumpBStart')

    // the wells: a slow wander between low and high production
    this.nextTarget -= dt
    if (this.nextTarget <= 0) { this.target = 45 + this.rand() * 70; this.nextTarget = 14 + this.rand() * 22 }
    this.valve = clamp(this.valve + (open ? dt : -dt) / 2.5, 0, 1)
    const want = this.target * this.wellRate * this.valve
    this.inflow += (want - this.inflow) * Math.min(1, dt / 3)

    let speedSum = 0
    for (const p of this.pumps) {
      const before = p.running
      const go = p.cmd && !p.tripped && this.level > 1
      p.speed = clamp(p.speed + (go ? dt / 1.2 : -dt / 0.8), 0, 1)
      p.running = p.speed > 0.5
      if (p.running && !before) this.starts[this.pumps.indexOf(p)]++
      speedSum += p.speed
    }
    const both = Math.min(this.pumps[0].speed, this.pumps[1].speed)
    this.outflow = this.level > 1 ? (speedSum - both) * PUMP_FLOW + both * SECOND_PUMP : 0
    this.pressure += (1.2 + 6.8 * Math.pow(this.outflow / PUMP_FLOW, 0.8) - this.pressure) * Math.min(1, dt / 0.6)

    this.level += ((this.inflow - this.outflow) * dt / 3600 / VOLUME) * 100
    if (this.level >= 100) { this.level = 100; this.spilled = true }
    if (this.level < 0) this.level = 0
    this.hh = this.level >= 95

    io.in('nLevelRaw', Math.round(clamp(this.level, 0, 100) / 100 * 32767))
    io.in('nInflowRaw', Math.round(clamp(this.inflow, 0, 200) / 200 * 32767))
    io.in('nOutflowRaw', Math.round(clamp(this.outflow, 0, 400) / 400 * 32767))
    io.in('nPressureRaw', Math.round(clamp(this.pressure, 0, 16) / 16 * 32767))
    io.in('bLevelSwitchHH', this.hh)
    io.in('bPumpARunning', this.pumps[0].running)
    io.in('bPumpBRunning', this.pumps[1].running)
    io.in('bPumpATripped', this.pumps[0].tripped)
    io.in('bPumpBTripped', this.pumps[1].tripped)

    // goals
    if (this.level > 65) this.wasAbove = true
    if (this.wasAbove && this.level < 33 && !this.pumps[0].running && !this.pumps[1].running) this.pumpedDown = true
    const [a, b] = this.pumps
    if ((a.tripped && b.running) || (b.tripped && a.running)) this.tookOver = true
  }

  /** Handles on the plant itself, for the gateway: trip a pump, change what the wells deliver. */
  simTags(): SimTag[] {
    return [
      { name: 'TripPumpA', type: 'BOOL', comment: 'trip the motor protection of P-101A', get: () => this.pumps[0].tripped, set: (v: any) => { this.pumps[0].tripped = !!v } },
      { name: 'TripPumpB', type: 'BOOL', comment: 'trip the motor protection of P-101B', get: () => this.pumps[1].tripped, set: (v: any) => { this.pumps[1].tripped = !!v } },
      { name: 'WellRate', type: 'REAL', comment: 'production of the wells, 1 = normal', get: () => this.wellRate, set: (v: any) => { this.wellRate = clamp(Number(v) || 0, 0, 2) } },
      { name: 'ValvePosition', type: 'REAL', comment: 'inlet valve position, 0 = closed, 1 = open', get: () => this.valve },
    ]
  }

  goals(): Goal[] {
    return [
      { text: 'The drum is pumped down once: a pump starts near 70 % and stops near 30 %', done: this.pumpedDown },
      { text: 'The pumps take turns: each one has run', done: this.starts[0] > 0 && this.starts[1] > 0 },
      { text: 'Click a running pump to trip it: the other one takes over', done: this.tookOver },
      { text: 'The drum never overflows', done: this.pumpedDown && !this.spilled },
    ]
  }
}

const TX = 236, TY = 36, TW = 130, TH = 124

/** Draws the station from a state object. `onTrip` makes the pumps clickable. */
export function drawBattery(host: HTMLElement, st: BatteryState, onTrip?: (pump: 0 | 1) => void) {
  const svg = svgRoot(host, 640, 240, 'A surge drum with an inlet shutdown valve and two transfer pumps')
  const water = s('rect', { x: TX, y: TY + TH, width: TW, height: 0, class: 'sc-water oil' })
  const valve = s('path', { d: 'M150 60l16 9v-18zM182 60l-16 9v-18z', class: 'sc-valve' })
  const inStream = s('rect', { x: TX + 16, y: 64, width: 7, height: TH, class: 'sc-stream oil' })
  const levelText = text(TX + TW / 2, TY - 10, '0 %', 'sc-readout', 'middle')
  const inText = text(98, 44, '0 m3/h', 'sc-readout', 'middle')
  const outText = text(572, 160, '0 m3/h', 'sc-readout', 'middle')
  const pText = text(572, 206, '0.0 bar', 'sc-readout', 'middle')
  const hhLamp = s('rect', { x: TX + TW - 12, y: TY + TH * 0.05 - 3, width: 12, height: 7, rx: 2, class: 'sc-float' })
  const startMark = s('path', { d: '', class: 'sc-setmark' })
  const stopMark = s('path', { d: '', class: 'sc-setmark' })
  const alert = text(22, 228, '', 'sc-note bad')
  const marks = s('g', { class: 'sc-marks' })
  for (let p = 20; p <= 100; p += 20) {
    const y = TY + TH - (p / 100) * TH
    marks.append(s('path', { d: `M${TX - 8} ${y}h8` }), text(TX - 12, y + 4, String(p), 'sc-note', 'end'))
  }
  // two pumps in parallel: a suction manifold from the drum, a common discharge header
  const PX = 450, MX = 404, HX = 498, HY = 178
  const outY = TY + TH - 14
  const pumpEls = ([0, 1] as const).map(i => {
    const cy = i === 0 ? 150 : 206
    const g = s('g', { class: 'sc-pump' },
      s('path', { d: `M${MX} ${cy}H${PX - 16}`, class: 'sc-pipe thin' }),
      s('path', { d: `M${PX + 16} ${cy}H${HX}V${HY}`, class: 'sc-pipe thin' }),
      s('circle', { cx: PX, cy, r: 16, class: 'casing' }),
      s('path', { d: `M${PX - 7} ${cy - 8}L${PX + 11} ${cy}L${PX - 7} ${cy + 8}Z`, class: 'impeller' }))
    const state = text(PX, i === 0 ? cy - 24 : cy + 32, '', 'sc-label', 'middle')
    g.append(state)
    if (onTrip) toggle(g, `Pump ${i === 0 ? 'A' : 'B'}: click to trip its motor protection, click again to reset it`, () => onTrip(i))
    return { g, state, name: i === 0 ? 'P-101A' : 'P-101B' }
  })
  svg.append(
    s('path', { d: `M22 60H150M182 60H${TX + 20}V${TY - 2}`, class: 'sc-pipe' }),
    valve, text(166, 88, 'SDV-100', 'sc-caption', 'middle'),
    text(40, 22, 'FROM WELLS', 'sc-caption'), inText,
    water, inStream,
    s('path', { d: `M${TX} ${TY - 8}V${TY + TH}a12 12 0 0 0 12 12H${TX + TW - 12}a12 12 0 0 0 12 -12V${TY - 8}`, class: 'sc-vessel' }),
    text(TX + TW / 2, TY + TH + 30, 'V-100', 'sc-caption', 'middle'),
    marks, startMark, stopMark, hhLamp, levelText,
    s('path', { d: `M${TX + TW} ${outY}H${MX}V206M${MX} ${outY}V150`, class: 'sc-pipe thin' }),
    pumpEls[0].g, pumpEls[1].g,
    s('path', { d: `M${HX} ${HY}H628`, class: 'sc-pipe' }),
    s('path', { d: `M612 ${HY - 8}l12 8l-12 8`, class: 'sc-arrow' }),
    text(572, 140, 'TO TREATMENT', 'sc-caption', 'middle'), outText, pText, alert)
  return {
    render() {
      const hgt = (clamp(st.level, 0, 100) / 100) * TH
      water.setAttribute('y', (TY + TH - hgt).toFixed(1))
      water.setAttribute('height', (hgt + 6).toFixed(1))
      inStream.style.display = st.inflow > 2 ? '' : 'none'
      inStream.setAttribute('height', Math.max(0, TY + TH - 64 - hgt + 4).toFixed(1))
      valve.classList.toggle('open', st.valve > 0.5)
      valve.classList.toggle('shut', st.valve <= 0.5)
      hhLamp.classList.toggle('on', st.hh)
      levelText.textContent = `${st.level.toFixed(1)} %`
      inText.textContent = `${st.inflow.toFixed(0)} m3/h`
      outText.textContent = `${st.outflow.toFixed(0)} m3/h`
      pText.textContent = `${st.pressure.toFixed(1)} bar`
      for (const [mark, lvl] of [[startMark, st.startLevel], [stopMark, st.stopLevel]] as const) {
        if (lvl === undefined) { mark.setAttribute('d', ''); continue }
        const y = TY + TH - (clamp(lvl, 0, 100) / 100) * TH
        mark.setAttribute('d', `M${TX + 2} ${y.toFixed(1)}H${TX + TW - 2}`)
      }
      st.pumps.forEach((p, i) => {
        pumpEls[i].g.classList.toggle('running', p.running)
        pumpEls[i].g.classList.toggle('tripped', p.tripped)
        pumpEls[i].state.textContent = `${pumpEls[i].name} ${p.tripped ? 'TRIPPED' : p.running ? 'running' : p.cmd ? 'starting' : 'stopped'}`
      })
      alert.textContent = st.spilled ? 'The drum overflowed' : ''
    },
    destroy() { svg.remove() },
  }
}

export const batteryScene: SceneDef<BatteryModel> = {
  id: 'battery',
  title: 'Pump station',
  ioName: 'GVL_IO',
  ioFile: BATTERY_IO,
  model: () => new BatteryModel(),
  view: (host, m) => drawBattery(host, m, i => { m.pumps[i].tripped = !m.pumps[i].tripped }),
}
