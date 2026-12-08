// Pedestrian crossing, seen from above: cars drive through until someone
// presses the button. A state machine with timers, and a safety rule to keep.

import { s } from '../ui/dom'
import { lamp, rng, svgRoot, text, toggle, type Goal, type SceneDef, type SceneIo, type SceneModel } from './scene'

export const CROSSING_IO = `// Inputs and outputs of the pedestrian crossing.
VAR_GLOBAL
    bButton    AT %I* : BOOL;   // request button on the pole, TRUE while pressed
    bCarRed    AT %Q* : BOOL;   // signal for the cars
    bCarYellow AT %Q* : BOOL;
    bCarGreen  AT %Q* : BOOL;
    bPedRed    AT %Q* : BOOL;   // signal for the pedestrians
    bPedGreen  AT %Q* : BOOL;
    bWaitLamp  AT %Q* : BOOL;   // "signal is coming" lamp on the button box
END_VAR
`

const STOP_LINE = 356
const ZEBRA_X0 = 376, ZEBRA_X1 = 440
const ROAD_Y0 = 78, ROAD_Y1 = 178
const CAR_LEN = 46
const VMAX = 95, ACC = 130, DEC = 230

export interface Car { x: number; v: number; hue: number; id: number }
export interface Ped { x: number; y: number; state: 'arriving' | 'waiting' | 'crossing' | 'leaving'; waited: number; id: number; press: number }

export class CrossingModel implements SceneModel {
  cars: Car[] = []
  peds: Ped[] = []
  out = { carRed: false, carYellow: false, carGreen: false, pedRed: false, pedGreen: false, wait: false }
  button = false
  crossed = 0
  carsPassed = 0
  nearMisses = 0
  bothGreen = false
  longestWait = 0
  flash = 0
  private rand = rng(7)
  private nextCar = 0.4
  private nextPed = 5
  private id = 0
  private carsAfterCrossing = 0
  private inConflict = false
  private cleanCrossings = 0

  reset() {
    this.cars = []; this.peds = []
    this.out = { carRed: false, carYellow: false, carGreen: false, pedRed: false, pedGreen: false, wait: false }
    this.button = false
    this.crossed = this.carsPassed = this.nearMisses = 0
    this.bothGreen = false; this.longestWait = 0; this.flash = 0
    this.rand = rng(7); this.nextCar = 0.4; this.nextPed = 5; this.id = 0
    this.carsAfterCrossing = 0; this.inConflict = false; this.cleanCrossings = 0
  }

  /** Someone walks up to the crossing (also called by a click on the button box). */
  addPedestrian() {
    if (this.peds.filter(p => p.state === 'arriving' || p.state === 'waiting').length >= 5) return
    const n = this.peds.filter(p => p.state !== 'leaving').length
    this.peds.push({ x: 396 + ((n * 13) % 40), y: 236, state: 'arriving', waited: 0, id: this.id++, press: 0 })
  }

  step(dtMs: number, io: SceneIo) {
    const dt = dtMs / 1000
    const o = this.out
    o.carRed = !!io.out('bCarRed'); o.carYellow = !!io.out('bCarYellow'); o.carGreen = !!io.out('bCarGreen')
    o.pedRed = !!io.out('bPedRed'); o.pedGreen = !!io.out('bPedGreen'); o.wait = !!io.out('bWaitLamp')
    if (o.carGreen && o.pedGreen) this.bothGreen = true
    if (this.flash > 0) this.flash -= dt

    // ── cars ──
    this.nextCar -= dt
    if (this.nextCar <= 0) {
      const lastCar = this.cars[this.cars.length - 1]
      if (!lastCar || lastCar.x - CAR_LEN > -20) {
        this.cars.push({ x: -50, v: VMAX * 0.9, hue: Math.floor(this.rand() * 5), id: this.id++ })
        this.nextCar = 1.5 + this.rand() * 2.2
      } else this.nextCar = 0.3
    }
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i]
      const front = c.x + CAR_LEN
      let limit = Infinity
      if (!o.carGreen && front <= STOP_LINE) {
        const dist = STOP_LINE - 4 - front
        // on yellow, a car that cannot brake in time drives on
        const brake = (c.v * c.v) / (2 * DEC)
        if (!(o.carYellow && !o.carRed && dist < brake - 2)) limit = STOP_LINE - 4
      }
      if (i > 0) limit = Math.min(limit, this.cars[i - 1].x - 12)
      const dist = limit - front
      let a = ACC
      if (dist < Infinity) {
        const need = (c.v * c.v) / (2 * Math.max(1, dist))
        if (dist <= 1) { c.v = 0; a = 0 } else if (need > DEC * 0.55 || dist < 6) a = -Math.min(DEC * 1.6, need)
      }
      c.v = Math.max(0, Math.min(VMAX, c.v + a * dt))
      const before = c.x
      c.x += c.v * dt
      if (dist < Infinity && c.x + CAR_LEN > limit) { c.x = limit - CAR_LEN; c.v = 0 }
      if (before + CAR_LEN < ZEBRA_X1 && c.x + CAR_LEN >= ZEBRA_X1) { this.carsPassed++; if (this.crossed > 0) this.carsAfterCrossing++ }
    }
    this.cars = this.cars.filter(c => c.x < 700)

    // ── pedestrians ──
    this.nextPed -= dt
    if (this.nextPed <= 0) { this.addPedestrian(); this.nextPed = 13 + this.rand() * 9 }
    let pressed = false
    for (const p of this.peds) {
      if (p.state === 'arriving') {
        p.y -= 30 * dt
        if (p.y <= 196) { p.y = 196; p.state = 'waiting'; p.press = 0.45 }
      } else if (p.state === 'waiting') {
        p.waited += dt
        if (p.waited > this.longestWait) this.longestWait = p.waited
        if (p.press > 0) { p.press -= dt; pressed = true }
        else if (!o.wait && !o.pedGreen && p.waited % 4 < dt) p.press = 0.3 // presses again if nothing happens
        if (o.pedGreen) p.state = 'crossing'
      } else if (p.state === 'crossing') {
        p.y -= 30 * dt
        if (p.y <= ROAD_Y0 - 14) { p.state = 'leaving'; this.crossed++; if (!this.inConflict) this.cleanCrossings++ }
      } else {
        p.y -= 30 * dt
      }
    }
    this.peds = this.peds.filter(p => p.y > 20)
    this.button = pressed
    io.in('bButton', pressed)

    // a car on the zebra while someone is on the road
    const onRoad = this.peds.some(p => p.state === 'crossing' && p.y < ROAD_Y1 - 2 && p.y > ROAD_Y0 + 2)
    const carOnZebra = this.cars.some(c => c.x + CAR_LEN > ZEBRA_X0 && c.x < ZEBRA_X1 && c.v > 1)
    const conflict = onRoad && carOnZebra
    if (conflict && !this.inConflict) { this.nearMisses++; this.flash = 1.6; this.cleanCrossings = 0 }
    this.inConflict = conflict
  }

  goals(): Goal[] {
    return [
      { text: 'A pedestrian gets across on green', done: this.crossed >= 1 },
      { text: 'Traffic flows again afterwards: five cars pass', done: this.carsAfterCrossing >= 5 },
      { text: 'Three crossings in a row without a near miss, and never both green', done: this.cleanCrossings >= 3 && !this.bothGreen },
    ]
  }
}

const CAR_COLORS = ['c0', 'c1', 'c2', 'c3', 'c4']

export const crossingScene: SceneDef<CrossingModel> = {
  id: 'crossing',
  title: 'Pedestrian crossing',
  ioName: 'GVL_IO',
  ioFile: CROSSING_IO,
  model: () => new CrossingModel(),
  view(host, m) {
    const svg = svgRoot(host, 640, 240, 'A road seen from above with a zebra crossing, a traffic signal for cars and one for pedestrians')
    const zebra = s('g', { class: 'sc-zebra' })
    for (let y = ROAD_Y0 + 6; y < ROAD_Y1 - 4; y += 14) zebra.append(s('rect', { x: ZEBRA_X0, y, width: ZEBRA_X1 - ZEBRA_X0, height: 7 }))
    const carLayer = s('g'), pedLayer = s('g')
    const carR = lamp(318, 24, 8, 'red dark'), carY = lamp(318, 44, 8, 'yellow dark'), carG = lamp(318, 64, 8, 'green dark')
    const pedR = lamp(482, 196, 8, 'red dark'), pedG = lamp(482, 216, 8, 'green dark')
    const waitLamp = lamp(456, 216, 5, 'yellow')
    const box = s('g', { class: 'sc-reqbox' },
      s('rect', { x: 444, y: 186, width: 24, height: 40, rx: 5, class: 'sc-box' }),
      s('circle', { cx: 456, cy: 198, r: 6, class: 'reqbtn' }))
    toggle(box, 'Request button: click to send a pedestrian to the crossing', () => m.addPedestrian())
    const warn = s('g', { class: 'sc-alert', transform: 'translate(408 40)' },
      s('rect', { x: -52, y: -13, width: 104, height: 26, rx: 13 }), text(0, 4, 'Near miss!', 'sc-alert-text', 'middle'))
    const stats = text(22, 226, '', 'sc-note')
    svg.append(
      s('rect', { x: 0, y: ROAD_Y0, width: 640, height: ROAD_Y1 - ROAD_Y0, class: 'sc-road' }),
      s('path', { d: `M0 ${(ROAD_Y0 + ROAD_Y1) / 2}H${STOP_LINE - 20}M${ZEBRA_X1 + 20} ${(ROAD_Y0 + ROAD_Y1) / 2}H640`, class: 'sc-lane' }),
      s('path', { d: `M${STOP_LINE} ${ROAD_Y0 + 4}V${ROAD_Y1 - 4}`, class: 'sc-stopline' }),
      zebra, carLayer, pedLayer,
      s('rect', { x: 304, y: 8, width: 28, height: 68, rx: 8, class: 'sc-housing' }), carR.el, carY.el, carG.el,
      text(296, 46, 'Cars', 'sc-label', 'end'),
      s('rect', { x: 470, y: 182, width: 24, height: 48, rx: 8, class: 'sc-housing' }), pedR.el, pedG.el,
      box, waitLamp.el,
      text(504, 202, 'Pedestrians', 'sc-label'), text(504, 218, 'click the box to send one', 'sc-note'),
      warn, stats)

    const carEls = new Map<number, SVGGElement>()
    const pedEls = new Map<number, SVGGElement>()
    return {
      render() {
        const o = m.out
        carR.set(o.carRed); carY.set(o.carYellow); carG.set(o.carGreen)
        pedR.set(o.pedRed); pedG.set(o.pedGreen); waitLamp.set(o.wait)
        box.classList.toggle('pressed', m.button)
        warn.classList.toggle('show', m.flash > 0)
        const seen = new Set<number>()
        for (const c of m.cars) {
          seen.add(c.id)
          let el = carEls.get(c.id)
          if (!el) {
            el = s('g', { class: 'sc-car ' + CAR_COLORS[c.hue] },
              s('rect', { x: 0, y: -13, width: CAR_LEN, height: 26, rx: 7, class: 'shell' }),
              s('rect', { x: 26, y: -9, width: 9, height: 18, rx: 2.5, class: 'glass' }),
              s('rect', { x: 7, y: -9, width: 6, height: 18, rx: 2, class: 'glass' }))
            carEls.set(c.id, el)
            carLayer.append(el)
          }
          el.setAttribute('transform', `translate(${c.x.toFixed(1)} ${ROAD_Y0 + 62})`)
          el.classList.toggle('braking', c.v < 4)
        }
        for (const [id, el] of carEls) if (!seen.has(id)) { el.remove(); carEls.delete(id) }
        seen.clear()
        for (const p of m.peds) {
          seen.add(p.id)
          let el = pedEls.get(p.id)
          if (!el) {
            el = s('g', { class: 'sc-ped' }, s('ellipse', { rx: 10.5, ry: 6, class: 'shoulders' }), s('circle', { r: 5, class: 'head' }))
            pedEls.set(p.id, el)
            pedLayer.append(el)
          }
          el.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`)
        }
        for (const [id, el] of pedEls) if (!seen.has(id)) { el.remove(); pedEls.delete(id) }
        const parts = [`${m.carsPassed} cars through`, `${m.crossed} crossed`]
        if (m.longestWait > 0.5) parts.push(`longest wait ${m.longestWait.toFixed(0)} s`)
        if (m.nearMisses) parts.push(`${m.nearMisses} near miss${m.nearMisses > 1 ? 'es' : ''}`)
        if (m.bothGreen) parts.push('both signals were green at once')
        stats.textContent = parts.join(' · ')
      },
      destroy() { svg.remove() },
    }
  },
}
