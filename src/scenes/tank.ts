// Batch tank: fill, heat while stirring, drain. The level and temperature
// arrive as raw analog counts (0..32767), the way an analog input terminal
// delivers them, so the code has to scale them first.

import { s } from '../ui/dom'
import { clamp, lamp, pushButton, svgRoot, text, type Goal, type SceneDef, type SceneIo, type SceneModel } from './scene'

export const TANK_IO = `// Inputs and outputs of the batch tank.
// Analog values come in as raw counts: 0 .. 32767 covers the full range.
VAR_GLOBAL
    bStart      AT %I* : BOOL;   // start button, TRUE while pressed
    nLevelRaw   AT %I* : INT;    // level transmitter: 0 .. 32767 = 0 .. 100 %
    nTempRaw    AT %I* : INT;    // temperature sensor: 0 .. 32767 = 0 .. 100 degrees C
    bLevelMax   AT %I* : BOOL;   // overfill switch near the rim
    bValveFill  AT %Q* : BOOL;   // inlet valve
    bValveDrain AT %Q* : BOOL;   // drain valve
    bHeater     AT %Q* : BOOL;   // heating element
    bMixer      AT %Q* : BOOL;   // stirrer motor
    bLampDone   AT %Q* : BOOL;   // "batch finished" lamp
END_VAR
`

const FILL_RATE = 11      // % per second
const DRAIN_RATE = 14
const HEAT_RATE = 4.2     // degrees per second at 80 % level
const AMBIENT = 20

export class TankModel implements SceneModel {
  level = 0          // %
  temp = AMBIENT     // degrees C
  startPressed = false
  fill = false; drain = false; heater = false; mixer = false; done = false
  spilled = false
  dryHeat = false
  mixAngle = 0
  batches = 0
  private reached80 = false
  private reached60 = false
  private heatedThisBatch = false
  private filledThisBatch = false
  private stirredWhileHeating = 0
  private heatedTime = 0

  reset() {
    this.level = 0; this.temp = AMBIENT
    this.startPressed = false
    this.fill = this.drain = this.heater = this.mixer = this.done = false
    this.spilled = this.dryHeat = false
    this.mixAngle = 0; this.batches = 0
    this.reached80 = this.reached60 = this.heatedThisBatch = this.filledThisBatch = false
    this.stirredWhileHeating = 0; this.heatedTime = 0
  }

  step(dtMs: number, io: SceneIo) {
    const dt = dtMs / 1000
    this.fill = !!io.out('bValveFill'); this.drain = !!io.out('bValveDrain')
    this.heater = !!io.out('bHeater'); this.mixer = !!io.out('bMixer'); this.done = !!io.out('bLampDone')

    if (this.fill) {
      const add = FILL_RATE * dt
      // cold water mixes in
      this.temp = (this.temp * this.level + AMBIENT * add) / Math.max(0.001, this.level + add)
      this.level += add
    }
    if (this.drain) this.level -= DRAIN_RATE * dt * (0.35 + 0.65 * Math.sqrt(clamp(this.level, 0, 100) / 100))
    if (this.level > 100) { this.level = 100; this.spilled = true }
    if (this.level < 0) this.level = 0
    if (this.heater) {
      if (this.level < 12) this.dryHeat = true
      this.temp += (HEAT_RATE * 80 / Math.max(12, this.level)) * dt
      this.heatedTime += dt
      if (this.mixer) this.stirredWhileHeating += dt
    }
    this.temp += (AMBIENT - this.temp) * dt / 140
    this.temp = clamp(this.temp, 0, 100)
    if (this.mixer) this.mixAngle = (this.mixAngle + 300 * dt) % 360

    if (this.level >= 78 && this.level <= 86 && !this.fill) { this.reached80 = true; this.filledThisBatch = true }
    if (this.temp >= 59 && this.level > 50) { this.reached60 = true; this.heatedThisBatch = true }
    if (this.filledThisBatch && this.heatedThisBatch && this.level < 1.5 && !this.drain) {
      this.batches++
      this.filledThisBatch = this.heatedThisBatch = false
    }

    io.in('bStart', this.startPressed)
    io.in('nLevelRaw', Math.round(clamp(this.level, 0, 100) / 100 * 32767))
    io.in('nTempRaw', Math.round(clamp(this.temp, 0, 100) / 100 * 32767))
    io.in('bLevelMax', this.level >= 95)
  }

  goals(): Goal[] {
    return [
      { text: 'Press Start: the tank fills to about 80 % and the inlet closes', done: this.reached80 },
      { text: 'The water is heated to 60 degrees while the stirrer runs', done: this.reached60 && this.stirredWhileHeating > this.heatedTime * 0.8 },
      { text: 'A whole batch: fill, heat, drain until empty', done: this.batches >= 1 },
      { text: 'Nothing spilled and the heater never ran dry', done: this.batches >= 1 && !this.spilled && !this.dryHeat },
    ]
  }
}

const TX = 232, TY = 34, TW = 176, TH = 168   // inside of the vessel

export const tankScene: SceneDef<TankModel> = {
  id: 'tank',
  title: 'Batch tank',
  ioName: 'GVL_IO',
  ioFile: TANK_IO,
  model: () => new TankModel(),
  view(host, m) {
    const svg = svgRoot(host, 640, 240, 'A tank with an inlet valve, a drain valve, a heating element and a stirrer')
    const water = s('rect', { x: TX, y: TY + TH, width: TW, height: 0, class: 'sc-water' })
    const inStream = s('rect', { x: TX + 22, y: TY - 6, width: 8, height: TH, class: 'sc-stream' })
    const outStream = s('rect', { x: 486, y: 206, width: 8, height: 26, class: 'sc-stream' })
    const heater = s('path', { d: `M${TX + 30} ${TY + TH - 14}h14l8 -9l8 18l8 -18l8 18l8 -18l8 18l8 -18l8 9h14`, class: 'sc-heater' })
    const blades = s('g', { class: 'sc-blades' }, s('ellipse', { rx: 26, ry: 6 }))
    const valveIn = s('path', { d: 'M150 22l16 9v-18zM182 22l-16 9v-18z', class: 'sc-valve' })
    const valveOut = s('path', { d: 'M436 206l16 9v-18zM468 206l-16 9v-18z', class: 'sc-valve' })
    const doneLamp = lamp(74, 106, 12, 'green')
    const levelText = text(TX + TW + 16, 86, '0 %', 'sc-readout')
    const levelRaw = text(TX + TW + 16, 102, 'raw 0', 'sc-note')
    const tempText = text(TX + TW + 16, 136, '20.0 °C', 'sc-readout')
    const tempRaw = text(TX + TW + 16, 152, 'raw 6553', 'sc-note')
    const alert = text(22, 226, '', 'sc-note bad')
    const maxSwitch = s('rect', { x: TX + TW - 10, y: TY + TH * 0.05 - 3, width: 10, height: 6, rx: 2, class: 'sc-float' })
    const motorBox = s('rect', { x: TX + TW / 2 - 16, y: 2, width: 32, height: 22, rx: 5, class: 'sc-body' })
    // level marks every 20 %
    const marks = s('g', { class: 'sc-marks' })
    for (let p = 20; p <= 100; p += 20) {
      const y = TY + TH - (p / 100) * TH
      marks.append(s('path', { d: `M${TX - 8} ${y}h8` }), text(TX - 12, y + 4, String(p), 'sc-note', 'end'))
    }
    svg.append(
      // inlet pipe with valve
      s('path', { d: `M96 22H150M182 22H${TX + 26}V${TY - 4}`, class: 'sc-pipe' }),
      valveIn, text(166, 50, 'inlet', 'sc-note', 'middle'),
      water, inStream,
      s('path', { d: `M${TX + TW / 2} 24V${TY + TH - 44}`, class: 'sc-shaft-line' }),
      s('g', { transform: `translate(${TX + TW / 2} ${TY + TH - 44})` }, blades),
      heater,
      s('path', { d: `M${TX} ${TY - 10}V${TY + TH}a14 14 0 0 0 14 14H${TX + TW - 14}a14 14 0 0 0 14 -14V${TY - 10}`, class: 'sc-vessel' }),
      motorBox, marks, maxSwitch,
      // drain
      s('path', { d: `M${TX + TW - 30} ${TY + TH + 14}V206H436M468 206H490V214`, class: 'sc-pipe' }),
      valveOut, text(452, 190, 'drain', 'sc-note', 'middle'), outStream,
      // panel
      s('rect', { x: 22, y: 78, width: 104, height: 132, rx: 12, class: 'sc-panel' }),
      doneLamp.el, text(74, 136, 'Batch done', 'sc-label', 'middle'),
      pushButton(74, 168, 15, 'green', 'Start button', d => { m.startPressed = d }),
      text(74, 202, 'Start', 'sc-label', 'middle'),
      text(TX + TW + 16, 70, 'LEVEL', 'sc-caption'), levelText, levelRaw,
      text(TX + TW + 16, 120, 'TEMPERATURE', 'sc-caption'), tempText, tempRaw,
      alert)

    return {
      render() {
        const hgt = (clamp(m.level, 0, 100) / 100) * TH
        water.setAttribute('y', (TY + TH - hgt).toFixed(1))
        water.setAttribute('height', (hgt + 8).toFixed(1))
        // cold water is blue, hot water turns orange
        const k = clamp((m.temp - 20) / 45, 0, 1)
        water.style.fill = `color-mix(in oklab, #f0703a ${(k * 100).toFixed(0)}%, #4d9fe0)`
        inStream.style.display = m.fill ? '' : 'none'
        inStream.setAttribute('height', (TH - hgt + 6).toFixed(1))
        outStream.style.display = m.drain && m.level > 0.2 ? '' : 'none'
        valveIn.classList.toggle('open', m.fill)
        valveOut.classList.toggle('open', m.drain)
        heater.classList.toggle('on', m.heater)
        motorBox.classList.toggle('on', m.mixer)
        blades.setAttribute('transform', `scale(${Math.cos(m.mixAngle * Math.PI / 180).toFixed(3)} 1)`)
        maxSwitch.classList.toggle('on', m.level >= 95)
        doneLamp.set(m.done)
        levelText.textContent = `${m.level.toFixed(0)} %`
        levelRaw.textContent = `raw ${Math.round(clamp(m.level, 0, 100) / 100 * 32767)}`
        tempText.textContent = `${m.temp.toFixed(1)} °C`
        tempRaw.textContent = `raw ${Math.round(clamp(m.temp, 0, 100) / 100 * 32767)}`
        alert.textContent = [m.spilled ? 'The tank overflowed' : '', m.dryHeat ? 'The heater ran with almost no water' : ''].filter(Boolean).join(' · ')
      },
      destroy() { svg.remove() },
    }
  },
}
