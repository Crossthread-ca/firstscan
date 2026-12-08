// Conveyor sorter, seen from above: boxes of two sizes ride a belt. A light
// barrier measures them, and a pusher further down has to kick the large ones
// into the side chute. The code must remember each box between the two points.

import { s } from '../ui/dom'
import { clamp, rng, svgRoot, text, toggle, type Goal, type SceneDef, type SceneIo, type SceneModel } from './scene'

export const SORTER_IO = `// Inputs and outputs of the conveyor sorter.
VAR_GLOBAL
    bRun          AT %I* : BOOL;   // run switch on the panel
    bSensorBox    AT %I* : BOOL;   // light barrier at the measuring point: any box
    bSensorLarge  AT %I* : BOOL;   // second beam at the same point: only large boxes break it
    bSensorPusher AT %I* : BOOL;   // light barrier in front of the pusher
    bPusherHome   AT %I* : BOOL;   // pusher is fully back
    bPusherOut    AT %I* : BOOL;   // pusher is fully out
    bConveyor     AT %Q* : BOOL;   // belt motor
    bPusher       AT %Q* : BOOL;   // push out (the pusher returns by itself)
END_VAR
`

const BELT_X0 = 40, BELT_X1 = 560, BELT_Y = 122, BELT_H = 64
const MEASURE_X = 150, PUSH_X = 400
const SPEED = 62
const SMALL = 26, LARGE = 44
const PUSH_TIME = 0.32

export interface Box { id: number; x: number; y: number; large: boolean; state: 'belt' | 'pushed' | 'end' | 'gone'; t: number }

export class SorterModel implements SceneModel {
  boxes: Box[] = []
  run = false
  conveyor = false
  pusherCmd = false
  pusher = 0            // 0 = home, 1 = fully out
  sBox = false; sLarge = false; sPusher = false
  largeOk = 0; smallOk = 0; wrong = 0
  beltPhase = 0
  private rand = rng(21)
  private sinceSpawn = 99
  private id = 0
  private ranWithSwitch = 0

  reset() {
    this.boxes = []
    this.run = false; this.conveyor = false; this.pusherCmd = false; this.pusher = 0
    this.sBox = this.sLarge = this.sPusher = false
    this.largeOk = this.smallOk = this.wrong = 0
    this.beltPhase = 0; this.rand = rng(21); this.sinceSpawn = 99; this.id = 0; this.ranWithSwitch = 0
  }

  step(dtMs: number, io: SceneIo) {
    const dt = dtMs / 1000
    this.conveyor = !!io.out('bConveyor')
    this.pusherCmd = !!io.out('bPusher')
    const prevPusher = this.pusher
    this.pusher = clamp(this.pusher + (this.pusherCmd ? dt : -dt) / PUSH_TIME, 0, 1)
    const move = this.conveyor ? SPEED * dt : 0
    if (this.conveyor) { this.beltPhase = (this.beltPhase + move) % 20; if (this.run) this.ranWithSwitch += dt }

    // new boxes come in while the belt runs
    this.sinceSpawn += this.conveyor ? dt : 0
    if (this.conveyor && this.sinceSpawn > 2.3) {
      this.sinceSpawn = this.rand() * 0.5
      this.boxes.push({ id: this.id++, x: BELT_X0 - 30, y: BELT_Y, large: this.rand() < 0.42, state: 'belt', t: 0 })
    }
    for (const b of this.boxes) {
      const half = (b.large ? LARGE : SMALL) / 2
      if (b.state === 'belt') {
        b.x += move
        // the pusher plate sweeps across the belt: a box in front of it goes into the chute
        const inFront = Math.abs(b.x - PUSH_X) < 24 + half * 0.4
        if (inFront && this.pusher > 0.35 && this.pusher >= prevPusher && this.pusherCmd) {
          b.state = 'pushed'; b.t = 0
          if (b.large) this.largeOk++; else this.wrong++
        } else if (b.x - half > BELT_X1) {
          b.state = 'end'; b.t = 0
          if (b.large) this.wrong++; else this.smallOk++
        }
      } else if (b.state === 'pushed') {
        b.t += dt
        b.y -= 150 * dt
        if (b.y < 44) { b.y = 44; if (b.t > 1.4) b.state = 'gone' }
      } else if (b.state === 'end') {
        b.t += dt
        b.x += 70 * dt
        if (b.x > 606) { b.x = 606; if (b.t > 1.4) b.state = 'gone' }
      }
    }
    this.boxes = this.boxes.filter(b => b.state !== 'gone')

    const onBelt = this.boxes.filter(b => b.state === 'belt')
    const covers = (b: Box, x: number) => Math.abs(b.x - x) <= (b.large ? LARGE : SMALL) / 2
    this.sBox = onBelt.some(b => covers(b, MEASURE_X))
    this.sLarge = onBelt.some(b => b.large && covers(b, MEASURE_X))
    this.sPusher = onBelt.some(b => covers(b, PUSH_X))
    io.in('bRun', this.run)
    io.in('bSensorBox', this.sBox)
    io.in('bSensorLarge', this.sLarge)
    io.in('bSensorPusher', this.sPusher)
    io.in('bPusherHome', this.pusher <= 0.001)
    io.in('bPusherOut', this.pusher >= 0.999)
  }

  goals(): Goal[] {
    return [
      { text: 'Turn the run switch on: the belt starts', done: this.ranWithSwitch > 0.5 },
      { text: 'Push three large boxes into the side chute', done: this.largeOk >= 3 },
      { text: 'Sort ten boxes without a single mistake', done: this.largeOk + this.smallOk >= 10 && this.wrong === 0 },
    ]
  }
}

export const sorterScene: SceneDef<SorterModel> = {
  id: 'sorter',
  title: 'Conveyor sorter',
  ioName: 'GVL_IO',
  ioFile: SORTER_IO,
  model: () => new SorterModel(),
  view(host, m) {
    const svg = svgRoot(host, 640, 240, 'A conveyor belt seen from above with boxes of two sizes, a measuring light barrier and a pusher')
    const top = BELT_Y - BELT_H / 2, bot = BELT_Y + BELT_H / 2
    const stripes = s('g', { class: 'sc-belt-stripes' })
    for (let i = -1; i < 28; i++) stripes.append(s('path', { d: `M${BELT_X0 + i * 20} ${top + 3}V${bot - 3}` }))
    const boxLayer = s('g')
    const beamBox = s('path', { d: `M${MEASURE_X} ${top - 10}V${bot + 10}`, class: 'sc-beam' })
    const beamLarge = s('path', { d: `M${MEASURE_X - 14} ${top - 10}V${BELT_Y - 16}`, class: 'sc-beam short' })
    const beamPush = s('path', { d: `M${PUSH_X} ${top - 4}V${bot + 10}`, class: 'sc-beam' })
    const plate = s('g', { class: 'sc-pusher' },
      s('rect', { x: PUSH_X - 5, y: bot + 26, width: 10, height: BELT_H + 10, class: 'rod' }),
      s('rect', { x: PUSH_X - 24, y: bot + 14, width: 48, height: 12, rx: 3, class: 'plate' }))
    const sw = s('g', { class: 'sc-switch', transform: 'translate(70 36)' },
      s('rect', { x: -26, y: -13, width: 52, height: 26, rx: 13, class: 'track' }),
      s('circle', { r: 9, cx: -12, class: 'knob' }))
    toggle(sw, 'Run switch: click to turn the line on or off', () => { m.run = !m.run })
    const swText = text(104, 40, 'Run: off', 'sc-label')
    const largeCount = text(PUSH_X + 46, 52, '0', 'sc-count')
    const smallCount = text(606, top - 14, '0', 'sc-count', 'middle')
    const wrongText = text(22, 226, '', 'sc-note bad')
    svg.append(
      // chute for large boxes and the bin at the end
      s('rect', { x: PUSH_X - 34, y: 8, width: 68, height: top - 8, rx: 6, class: 'sc-chute' }),
      text(PUSH_X + 46, 30, 'LARGE', 'sc-caption'),
      s('rect', { x: BELT_X1 + 14, y: top - 6, width: 64, height: BELT_H + 12, rx: 6, class: 'sc-chute' }),
      text(606, bot + 24, 'SMALL', 'sc-caption', 'middle'),
      s('rect', { x: BELT_X0, y: top, width: BELT_X1 - BELT_X0, height: BELT_H, rx: 8, class: 'sc-belt' }),
      s('clipPath', { id: 'sorter-belt' }, s('rect', { x: BELT_X0 + 2, y: top, width: BELT_X1 - BELT_X0 - 4, height: BELT_H, rx: 8 })),
      s('g', { 'clip-path': 'url(#sorter-belt)' }, stripes), boxLayer,
      // cylinder body below the belt
      plate,
      s('rect', { x: PUSH_X - 13, y: bot + 40, width: 26, height: 40, rx: 4, class: 'sc-body' }),
      beamBox, beamLarge, beamPush,
      s('circle', { cx: MEASURE_X, cy: top - 12, r: 4, class: 'sc-sensor' }), s('circle', { cx: MEASURE_X - 14, cy: top - 12, r: 4, class: 'sc-sensor' }),
      s('circle', { cx: PUSH_X, cy: bot + 12, r: 0, class: 'sc-sensor' }),
      text(MEASURE_X - 6, top - 22, 'measuring point', 'sc-note', 'middle'),
      text(PUSH_X + 22, bot + 64, 'pusher', 'sc-note'),
      sw, swText, largeCount, smallCount, wrongText)

    const els = new Map<number, SVGGElement>()
    return {
      render() {
        sw.classList.toggle('on', m.run)
        swText.textContent = m.run ? 'Run: on' : 'Run: off'
        stripes.setAttribute('transform', `translate(${m.beltPhase.toFixed(1)} 0)`)
        stripes.classList.toggle('moving', m.conveyor)
        beamBox.classList.toggle('broken', m.sBox)
        beamLarge.classList.toggle('broken', m.sLarge)
        beamPush.classList.toggle('broken', m.sPusher)
        plate.setAttribute('transform', `translate(0 ${(-m.pusher * (BELT_H + 4)).toFixed(1)})`)
        const seen = new Set<number>()
        for (const b of m.boxes) {
          seen.add(b.id)
          let el = els.get(b.id)
          const size = b.large ? LARGE : SMALL
          if (!el) {
            el = s('g', { class: 'sc-crate' + (b.large ? ' large' : '') },
              s('rect', { x: -size / 2, y: -size / 2, width: size, height: size, rx: 4 }),
              s('path', { d: `M${-size / 2 + 4} 0H${size / 2 - 4}M0 ${-size / 2 + 4}V${size / 2 - 4}`, class: 'tape' }))
            els.set(b.id, el)
            boxLayer.append(el)
          }
          el.setAttribute('transform', `translate(${b.x.toFixed(1)} ${b.y.toFixed(1)})`)
          el.style.opacity = b.state === 'belt' ? '1' : String(clamp(1.4 - b.t, 0, 1))
        }
        for (const [id, el] of els) if (!seen.has(id)) { el.remove(); els.delete(id) }
        largeCount.textContent = String(m.largeOk)
        smallCount.textContent = String(m.smallOk)
        wrongText.textContent = m.wrong ? `${m.wrong} box${m.wrong > 1 ? 'es' : ''} in the wrong place` : ''
      },
      destroy() { svg.remove() },
    }
  },
}
