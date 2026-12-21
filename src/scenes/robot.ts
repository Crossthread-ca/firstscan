// The robot cell: a six-axis arm, a belt with boxes, a camera, a light curtain and a pallet.
//
// The model gets six joint angles from the PLC and nothing else about where the robot should go.
// A box is only held when the suction cups really are on it, and falls when they let go; a wrong
// angle puts the arm in the wrong place. The picture is drawn by robot3d.ts, loaded on demand.

import { ROBOT_IO } from '../robot/program'
import { forward, LIMITS, pointingDown, type Tip } from '../robot/arm'
import { h } from '../ui/dom'
import type { Robot3d } from './robot3d'
import { clamp, rng, type Goal, type SceneDef, type SceneIo, type SceneModel } from './scene'

/** Millimetres. The robot stands at 0, 0; X to the right, Y away from the viewer, Z up. */
export const CELL = {
  belt: { x0: -2300, x1: 760, y: -1050, top: 700, width: 520, speed: 230 },
  camera: -1000,
  box: { l: 400, w: 266, h: 220 },
  pallet: { x: 1250, y: 0, l: 800, w: 1200, top: 400 },
  wait: [-200, -820, 1250] as const,
}
const COUNTS_PER_MM = 10, G = 9810

export interface CellBox {
  id: number
  x: number; y: number; z: number      // middle of its underside
  yaw: number
  state: 'belt' | 'held' | 'falling' | 'pallet' | 'floor'
  v: [number, number, number]
  /** How it hangs on the gripper: along its long side, across it, and turned. */
  grip: [number, number, number]
  neat: boolean
  t: number
  /** Which pallet it stands on. */
  load: number
}

export class RobotModel implements SceneModel {
  time = 0
  q: number[] = []
  speed = 0                 // fastest joint, degrees per second
  tip!: Tip
  boxes: CellBox[] = []
  belt = 0                  // mm/s
  travel = 0                // mm the belt has moved
  gripper = false
  held: CellBox | null = null
  /** The pallet in its place, or on the way out (0 .. 1) and the next one on the way in. */
  palletOut = 0
  palletIn = 1
  load = 0
  loadsDone = 0
  crash = ''
  green = false; yellow = false; red = false; drives = false
  // the person at the cell
  startPressed = false; stopPressed = false; inside = false

  placed = 0; dropped = 0; missed = 0
  private rand = rng(7)
  private nextGap = 0
  private id = 0
  private vacuum = 0
  private asked = false
  private pickedMoving = false
  private fullLoad = false
  private insideFor = 0; private wasMoving = false; private stoppedInTime = false; private judged = false

  reset() {
    const w = CELL.wait
    Object.assign(this, new RobotModel0())
    this.q = pointingDown(w[0], w[1], w[2], 0)
    this.tip = forward(this.q)
    this.rand = rng(7)
    this.boxes = []
    // the belt is not empty when the shift begins
    for (const x of [-1240, -2060]) this.spawn(x)
    this.nextGap = 560
  }

  private spawn(x: number) {
    this.boxes.push({
      id: this.id++, x, y: CELL.belt.y + (this.rand() - 0.5) * 90, z: CELL.belt.top, yaw: (this.rand() - 0.5) * 56,
      state: 'belt', v: [0, 0, 0], grip: [0, 0, 0], neat: false, t: 0, load: -1,
    })
  }

  step(dtMs: number, io: SceneIo) {
    const dt = dtMs / 1000
    this.time += dt
    this.green = !!io.out('bLampGreen'); this.yellow = !!io.out('bLampYellow'); this.red = !!io.out('bLampRed')
    this.drives = !!io.out('bDrivesOn') && !this.crash
    const palletAway = !!io.out('bPalletAway'), beltOn = !!io.out('bBelt')

    // the joints follow the angles from the PLC as fast as their drives can; without them the brakes hold
    const before = this.tip.p
    this.speed = 0
    for (let i = 0; i < 6; i++) {
      const want = Number(io.out(`fJoint${i + 1}`))
      if (!this.drives || !Number.isFinite(want)) continue
      const [lo, hi, max] = LIMITS[i]
      const d = clamp(clamp(want, lo, hi) - this.q[i], -max * dt, max * dt)
      this.q[i] += d
      this.speed = Math.max(this.speed, Math.abs(d) / dt)
    }
    this.tip = forward(this.q)
    const tipV = this.tip.p.map((v, i) => (v - before[i]) / dt) as [number, number, number]

    // the belt
    this.belt += clamp((beltOn ? CELL.belt.speed : 0) - this.belt, -900 * dt, 900 * dt)
    const move = this.belt * dt
    this.travel += move
    let under = false
    for (const b of this.boxes) {
      if (b.state !== 'belt') continue
      const x = b.x
      b.x += move
      if (x < CELL.camera && b.x >= CELL.camera) { under = true; io.in('fCameraY', b.y - CELL.belt.y); io.in('fCameraAngle', b.yaw) }
      if (b.x > CELL.belt.x1) { this.missed++; this.fall(b, [this.belt, 0, 0]) }
    }
    this.nextGap -= move
    if (this.nextGap <= 0) { this.spawn(CELL.belt.x0 - 260); this.nextGap = 720 + this.rand() * 130 }

    // the gripper: vacuum builds up when the cups are on top of a box, and is gone a moment after it is switched off
    this.gripper = !!io.out('bGripper')
    if (this.gripper && !this.held) {
      const b = this.under(this.tip)
      if (b) {
        this.vacuum += dt
        if (this.vacuum > 0.12) {
          const a = this.yaw(), dx = b.x - this.tip.p[0], dy = b.y - this.tip.p[1]
          b.grip = [dx * Math.cos(a) + dy * Math.sin(a), -dx * Math.sin(a) + dy * Math.cos(a), b.yaw - a * 180 / Math.PI]
          if (b.state === 'pallet') this.placed = Math.max(0, this.placed - 1)
          b.state = 'held'
          this.held = b
          if (this.belt > 50) this.pickedMoving = true
        }
      } else this.vacuum = 0
    } else if (!this.gripper && this.held) {
      this.vacuum -= dt
      if (this.vacuum <= 0) { const b = this.held; this.held = null; this.vacuum = 0; this.fall(b, tipV) }
    } else if (this.held) this.vacuum = 0.1
    if (this.held) {
      const b = this.held, a = this.yaw(), [along, across, turn] = b.grip
      b.x = this.tip.p[0] + along * Math.cos(a) - across * Math.sin(a)
      b.y = this.tip.p[1] + along * Math.sin(a) + across * Math.cos(a)
      b.z = this.tip.p[2] - CELL.box.h
      b.yaw = a * 180 / Math.PI + turn
    }

    // boxes in the air
    for (const b of this.boxes) {
      b.t += dt
      if (b.state !== 'falling') continue
      const on = this.supportUnder(b)
      b.v[2] -= G * dt
      b.x += b.v[0] * dt; b.y += b.v[1] * dt
      const z = b.z + b.v[2] * dt
      if (z > on.z) { b.z = z; continue }
      b.z = on.z; b.v = [0, 0, 0]; b.t = 0
      b.state = on.what
      if (on.what === 'floor') this.dropped++
      if (on.what === 'pallet') { b.load = this.load; b.neat = this.isNeat(b); if (b.neat) this.placed++ }
    }
    this.boxes = this.boxes.filter(b => !(b.state === 'floor' && b.t > 12))

    // pallets: a full one drives off, an empty one takes its place
    if (palletAway && !this.asked && this.palletIn >= 1 && this.palletOut === 0) {
      const n = this.boxes.filter(b => b.state === 'pallet' && b.load === this.load && b.neat).length
      if (n >= 18 && !this.dropped && !this.missed) this.fullLoad = true
      this.palletOut = 1e-6; this.palletIn = 0
    }
    this.asked = palletAway
    if (this.palletOut > 0) {
      this.palletOut = Math.min(1, this.palletOut + dt / 4.2)
      if (this.palletOut >= 0.45) this.palletIn = Math.min(1, this.palletIn + dt / 3.4)
      if (this.palletOut >= 1 && this.palletIn >= 1) {
        this.boxes = this.boxes.filter(b => b.load !== this.load)
        this.load++; this.loadsDone++; this.placed = 0; this.palletOut = 0
      }
    }

    // hitting something trips the drives
    if (!this.crash) this.crash = this.collision()

    // stepping into the cell: does the arm really come to rest?
    if (this.inside) {
      if (!this.insideFor) this.wasMoving = this.speed > 15 || this.belt > 50
      this.insideFor += dt
      if (this.insideFor >= 0.5 && !this.judged) { this.judged = true; if (this.wasMoving && this.speed < 0.5 && this.belt < 1) this.stoppedInTime = true }
    } else { this.insideFor = 0; this.judged = false }

    io.in('bStart', this.startPressed)
    io.in('bStop', !this.stopPressed)
    io.in('bCurtainClear', !this.inside)
    io.in('nEncoder', Math.floor(this.travel * COUNTS_PER_MM) >>> 0)
    io.in('bCameraBox', under)
    if (this.time <= dt * 1.5) { io.in('fCameraY', 0); io.in('fCameraAngle', 0) }
    io.in('bDrivesOk', !this.crash)
    io.in('bVacuumOk', !!this.held)
    io.in('bPalletReady', this.palletIn >= 1 && this.palletOut === 0)
  }

  /** Direction of the gripper's long side, seen from above. */
  private yaw() { return Math.atan2(this.tip.long[1], this.tip.long[0]) }

  private fall(b: CellBox, v: [number, number, number]) { b.state = 'falling'; b.v = [...v]; b.t = 0 }

  private covers(b: CellBox, x: number, y: number, margin = 0) {
    const a = b.yaw * Math.PI / 180, dx = x - b.x, dy = y - b.y
    return Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) < CELL.box.l / 2 + margin && Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)) < CELL.box.w / 2 + margin
  }

  /** The box right under the cups: flat on it, and near its middle. */
  private under(t: Tip): CellBox | null {
    if (t.axis[2] > -0.985) return null
    return this.boxes.find(b => (b.state === 'belt' || b.state === 'pallet') && Math.abs(b.z + CELL.box.h - t.p[2]) < 15 && Math.hypot(b.x - t.p[0], b.y - t.p[1]) < 70) ?? null
  }

  private overBelt(x: number, y: number) { const c = CELL.belt; return x > c.x0 - 400 && x < c.x1 && Math.abs(y - c.y) < c.width / 2 }
  private overPallet(x: number, y: number) { const p = CELL.pallet; return this.palletIn >= 1 && this.palletOut === 0 && Math.abs(x - p.x) < p.l / 2 && Math.abs(y - p.y) < p.w / 2 }

  private supportUnder(b: CellBox): { z: number; what: 'belt' | 'pallet' | 'floor' } {
    let best: { z: number; what: 'belt' | 'pallet' | 'floor' } = { z: 0, what: 'floor' }
    const offer = (z: number, what: 'belt' | 'pallet' | 'floor') => { if (z <= b.z + 6 && z > best.z) best = { z, what } }
    if (this.overBelt(b.x, b.y)) offer(CELL.belt.top, 'belt')
    if (this.overPallet(b.x, b.y)) offer(CELL.pallet.top, 'pallet')
    for (const o of this.boxes) if (o !== b && o.state === 'pallet' && o.load === this.load && this.covers(o, b.x, b.y)) offer(o.z + CELL.box.h, 'pallet')
    return best
  }

  /** Square on the pallet, not over its edge, and not pushed into a neighbour. */
  private isNeat(b: CellBox) {
    const p = CELL.pallet, a = ((b.yaw % 90) + 90) % 90
    if (Math.min(a, 90 - a) > 3) return false
    const along = Math.abs(Math.round(b.yaw / 90)) % 2 === 0
    const hx = (along ? CELL.box.l : CELL.box.w) / 2, hy = (along ? CELL.box.w : CELL.box.l) / 2
    if (Math.abs(b.x - p.x) + hx > p.l / 2 + 15 || Math.abs(b.y - p.y) + hy > p.w / 2 + 15) return false
    return !this.boxes.some(o => {
      if (o === b || o.state !== 'pallet' || o.load !== this.load || Math.abs(o.z - b.z) > 20) return false
      const oa = Math.abs(Math.round(o.yaw / 90)) % 2 === 0
      return Math.abs(o.x - b.x) < hx + (oa ? CELL.box.l : CELL.box.w) / 2 - 12 && Math.abs(o.y - b.y) < hy + (oa ? CELL.box.w : CELL.box.l) / 2 - 12
    })
  }

  private collision(): string {
    const [x, y, z] = this.tip.p, low = this.held ? z - CELL.box.h : z, what = this.held ? 'The box in the gripper' : 'The gripper'
    if (low < -30) return `${what} hit the floor`
    if (this.overBelt(x, y) && low < CELL.belt.top - 30) return `${what} hit the belt`
    if (this.overPallet(x, y) && low < CELL.pallet.top - 30) return `${what} hit the pallet`
    if (Math.hypot(x, y) < 230 && low < ARM_TOP) return `${what} hit the robot's own base`
    for (const b of this.boxes) if (b !== this.held && (b.state === 'belt' || b.state === 'pallet') && b.z + CELL.box.h - 30 > low && b.z < low && this.covers(b, x, y, -20)) return `${what} hit a box`
    return ''
  }

  goals(): Goal[] {
    return [
      { text: 'Press Start: the robot takes a box off the moving belt', done: this.pickedMoving },
      { text: 'Stack the first layer: nine boxes, square and side by side', done: this.placed >= 9 || this.loadsDone > 0 && this.fullLoad },
      { text: 'Step into the cell while it runs: everything stands still within half a second', done: this.stoppedInTime },
      { text: 'Send off a full pallet: 18 boxes, none dropped', done: this.fullLoad },
    ]
  }
}
const ARM_TOP = 700

/** The state a cell starts with. */
class RobotModel0 {
  time = 0; speed = 0; belt = 0; travel = 0; gripper = false; held = null
  palletOut = 0; palletIn = 1; load = 0; loadsDone = 0; crash = ''
  green = false; yellow = false; red = false; drives = false
  startPressed = false; stopPressed = false; inside = false
  placed = 0; dropped = 0; missed = 0; id = 0; vacuum = 0; asked = false; pickedMoving = false; fullLoad = false
  insideFor = 0; wasMoving = false; stoppedInTime = false; judged = false
}

export const robotScene: SceneDef<RobotModel> = {
  id: 'robot',
  title: 'Robot cell',
  ioName: 'GVL_IO',
  ioFile: ROBOT_IO,
  model: () => new RobotModel(),
  view(host, m) {
    // buttons and readings are ordinary page elements: they work without 3D as well
    const pulse = (set: (on: boolean) => void) => ({
      onpointerdown: (e: PointerEvent) => { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); set(true) },
      onpointerup: () => setTimeout(() => set(false), 150), onpointercancel: () => set(false),
      onclick: (e: MouseEvent) => { if (!e.detail) { set(true); setTimeout(() => set(false), 150) } },     // from the keyboard
    })
    const start = h('button', { class: 'r3-btn go', ...pulse(on => { m.startPressed = on }) }, 'Start')
    const stop = h('button', { class: 'r3-btn stop', ...pulse(on => { m.stopPressed = on }) }, 'Stop')
    const step = h('button', { class: 'r3-btn', 'aria-pressed': 'false', onclick: () => { m.inside = !m.inside } }, 'Step into the cell')
    const names = ['turn', 'shoulder', 'elbow', 'forearm', 'wrist', 'gripper']
    const bars = names.map(() => h('i')), values = names.map(() => h('b'))
    const joints = h('div', { class: 'r3-joints', 'aria-hidden': 'true' }, ...names.map((n, i) => h('div', null, h('span', null, `J${i + 1}`), h('span', { class: 'bar' }, bars[i]), values[i])))
    const count = h('div', { class: 'r3-count' })
    const note = h('div', { class: 'r3-note', role: 'status', hidden: true })
    const loading = h('div', { class: 'r3-loading' }, 'Loading the 3D view…')
    const big = h('button', { class: 'r3-btn icon', title: 'Fill the window', 'aria-label': 'Fill the window', onclick: () => fill(!root.classList.contains('full')) }, h('span', { class: 'ico', html: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4H4v3.5M12.5 4H16v3.5M7.5 16H4v-3.5M12.5 16H16v-3.5"/></svg>' }))
    const stage = h('div', { class: 'r3-stage', role: 'img', 'aria-label': 'A six-axis robot between a conveyor belt with boxes and a pallet, inside a fenced cell' }, loading)
    const root = h('div', { class: 'r3' }, stage, joints, count, big, note, h('div', { class: 'r3-panel' }, start, stop, step))
    const fill = (on: boolean) => { root.classList.toggle('full', on); big.title = on ? 'Back to the page' : 'Fill the window'; big.setAttribute('aria-label', big.title) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && root.classList.contains('full')) fill(false) }
    document.addEventListener('keydown', onKey)
    host.append(root)

    let three: Robot3d | null = null, dead = false
    import('./robot3d').then(r => {
      if (dead) return
      three = r.mountRobot3d(stage, m)
      loading.remove()
    }).catch(e => {
      console.warn('The 3D view did not start:', e)
      loading.textContent = 'This machine is drawn in 3D, and this browser cannot show that (WebGL is missing or switched off). The program and the buttons work all the same: watch the values change below.'
    })
    const set = (el: HTMLElement, text: string) => { if (el.textContent !== text) el.textContent = text }
    return {
      render() {
        three?.render()
        m.q.forEach((q, i) => {
          set(values[i], `${q.toFixed(1)}°`)
          const [lo, hi] = LIMITS[i], x0 = Math.min(0, q), f = 100 / (hi - lo)
          bars[i].style.left = `${((x0 - lo) * f).toFixed(1)}%`; bars[i].style.width = `${(Math.abs(q) * f).toFixed(1)}%`
        })
        set(count, `${m.placed} of 18 on the pallet`)
        set(step, m.inside ? 'Step out again' : 'Step into the cell')
        step.setAttribute('aria-pressed', String(m.inside)); step.classList.toggle('on', m.inside)
        start.classList.toggle('hint', m.yellow && m.time > 1)
        const text = m.crash ? `${m.crash}. The drives have tripped. Fix the code, then press Reset at the top.`
          : m.inside ? 'Somebody is in the light curtain.' : ''
        note.hidden = !text; note.classList.toggle('bad', !!m.crash); set(note, text)
      },
      destroy() { dead = true; three?.destroy(); document.removeEventListener('keydown', onKey); root.remove() },
    }
  },
}
