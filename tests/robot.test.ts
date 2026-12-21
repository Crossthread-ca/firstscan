// The robot cell: the inverse kinematics and the path planner, both written in Structured Text,
// checked against an independent forward calculation, and the cell run as a user would run it,
// including with broken code.

import { describe, expect, it } from 'vitest'
import { Plc } from '../src/engine/plc'
import { exampleById, exampleFiles } from '../src/examples'
import { forward, LIMITS, pointingDown } from '../src/robot/arm'
import { ROBOT_KINEMATICS, ROBOT_MOVE, ROBOT_PALLET, ROBOT_TYPES } from '../src/robot/program'
import type { RobotModel } from '../src/scenes/robot'
import type { SceneIo } from '../src/scenes/scene'

const D = Math.PI / 180
const bench = (main: string) => {
  const plc = new Plc([['MAIN', main], ['K', ROBOT_KINEMATICS], ['M', ROBOT_MOVE], ['P', ROBOT_PALLET], ['T', ROBOT_TYPES]].map(([n, text]) => ({ name: `${n}.st`, text })))
  expect(plc.diags).toEqual([])
  const get = (path: string) => plc.lookup(`MAIN.${path}`)!.get() as number
  const set = (path: string, v: unknown) => plc.lookup(`MAIN.${path}`)!.set!(v as never)
  return { plc, get, set, joints: () => [1, 2, 3, 4, 5, 6].map(i => get(`fbArm.aJoint[${i}]`)) }
}
const arm = () => {
  const b = bench('PROGRAM MAIN\nVAR\n  st : ST_Pose;\n  fbArm : FB_RobotKinematics;\nEND_VAR\nfbArm(stPose := st);\nEND_PROGRAM')
  return { ...b, solve(x: number, y: number, z: number, yaw = 0, pitch = 90, roll = 0) { Object.entries({ fX: x, fY: y, fZ: z, fYaw: yaw, fPitch: pitch, fRoll: roll }).forEach(([k, v]) => b.set(`st.${k}`, v)); expect(b.plc.scan()).toBe(true); return b.joints() } }
}
/** The gripper's axis and its long side for a pose, worked out from the angles themselves. */
const wanted = (yaw: number, pitch: number, roll: number) => {
  const [a, b, c] = [yaw * D, pitch * D, roll * D]
  const y = [-Math.sin(a), Math.cos(a), 0], z = [Math.cos(a) * Math.sin(b), Math.sin(a) * Math.sin(b), Math.cos(b)]
  return { axis: [Math.cos(a) * Math.cos(b), Math.sin(a) * Math.cos(b), -Math.sin(b)], long: y.map((v, i) => -v * Math.sin(c) + z[i] * Math.cos(c)) }
}
const off = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]))

describe('robot kinematics in Structured Text', () => {
  it('forward of inverse gives the pose back, for points and directions all over the reach', () => {
    const a = arm()
    let seed = 1, tried = 0
    const r = (lo: number, hi: number) => { seed = (seed * 48271) % 2147483647; return lo + (hi - lo) * seed / 2147483647 }
    for (let i = 0; i < 600; i++) {
      const [x, y, z, yaw, pitch, roll] = [r(-1700, 1700), r(-1700, 1700), r(100, 1900), r(-180, 180), r(-89, 89), r(-180, 180)]
      const q = a.solve(x, y, z, yaw, pitch, roll)
      if (!a.get('fbArm.bReachable')) continue
      tried++
      const t = forward(q), w = wanted(yaw, pitch, roll)
      expect(off(t.p, [x, y, z]), `point ${[x, y, z]}`).toBeLessThan(1e-6)
      expect(off(t.axis, w.axis)).toBeLessThan(1e-8)
      expect(off(t.long, w.long)).toBeLessThan(1e-8)
    }
    expect(tried).toBeGreaterThan(300)
  })

  it('pointing straight down, the yaw is the direction of the long side', () => {
    const a = arm()
    for (const yaw of [-60, 0, 30, 90]) {
      const t = forward(a.solve(900, -700, 700, yaw))
      expect(t.axis[2]).toBeCloseTo(-1, 9)
      expect(off(t.long, [Math.cos(yaw * D), Math.sin(yaw * D), 0])).toBeLessThan(1e-9)
    }
  })

  it('says when a point is out of reach, and keeps the last good angles', () => {
    const a = arm()
    const good = a.solve(1200, 0, 700)
    expect(a.get('fbArm.bReachable')).toBe(true)
    expect(a.solve(2600, 0, 700)).toEqual(good)
    expect(a.get('fbArm.bReachable')).toBe(false)
    // the edge: upper arm and forearm in one line, 1800 mm from the shoulder
    a.solve(200 + 1799, 0, 800 - 340); expect(a.get('fbArm.bReachable')).toBe(true)
    a.solve(200 + 1801, 0, 800 - 340); expect(a.get('fbArm.bReachable')).toBe(false)
  })

  it('keeps the elbow up: always above the line from shoulder to wrist', () => {
    const a = arm()
    for (const [x, y, z] of [[1250, 0, 620], [-600, -1050, 920], [700, 700, 1300], [1500, 400, 840], [0, -900, 1250]]) {
      const [, q2, q3] = a.solve(x, y, z), up = z + 340 - 800, out = Math.hypot(x, y) - 200
      const elbow = [900 * Math.sin(q2 * D), 900 * Math.cos(q2 * D)]
      expect(q3).toBeGreaterThan(-90)
      expect(elbow[1] * out - elbow[0] * up).toBeGreaterThan(0)
    }
  })

  it('parks where the model parks', () => {
    const q = arm().solve(-200, -820, 1250), p = pointingDown(-200, -820, 1250, 0)
    q.forEach((v, i) => expect(v).toBeCloseTo(p[i], 6))
  })
})

describe('the path planner', () => {
  const MOVE = 'PROGRAM MAIN\nVAR\n  a, b : ST_Pose;\n  fbMove : FB_ArchMove;\n  fbArm : FB_RobotKinematics;\nEND_VAR\nfbMove(stFrom := a, stTo := b, fDt := 0.01);\nfbArm(stPose := fbMove.stPose);\nEND_PROGRAM'
  const trips: [number[], number[]][] = [[[-600, -1050, 920, 25], [1450, 466, 620, 0]], [[-300, -1010, 920, -28], [983, -400, 840, 90]], [[1450, -466, 620, 0], [-200, -820, 1250, 0]]]

  it('arrives exactly, inside its speed and acceleration, with no jump in any joint', () => {
    for (const [from, to] of trips) {
      const b = bench(MOVE)
      ;[['a', from], ['b', to]].forEach(([n, p]) => (['fX', 'fY', 'fZ', 'fYaw'] as const).forEach((k, i) => b.set(`${n}.${k}`, (p as number[])[i])))
      const at: number[][] = [], qs: number[][] = []
      for (let i = 0; i < 400 && !(i && b.get('fbMove.bDone')); i++) { b.plc.scan(); at.push(['fX', 'fY', 'fZ'].map(k => b.get(`fbMove.stPose.${k}`))); qs.push(b.joints()); expect(b.get('fbArm.bReachable')).toBe(true) }
      expect(off(at[at.length - 1], to.slice(0, 3))).toBeLessThan(1e-6)
      const v = at.slice(1).map((p, i) => p.map((x, k) => (x - at[i][k]) / 0.01))
      expect(Math.max(...v.map(x => Math.hypot(...x)))).toBeLessThan(4800 * 1.01)
      expect(Math.hypot(...v[0])).toBeLessThan(60)
      expect(Math.hypot(...v[v.length - 1])).toBeLessThan(60)
      qs.slice(1).forEach((q, i) => q.forEach((x, k) => {
        expect(Math.abs(x - qs[i][k]), `joint ${k + 1} at ${i}`).toBeLessThan(LIMITS[k][2] * 0.01 + 1e-9)
        expect(x).toBeGreaterThan(LIMITS[k][0]); expect(x).toBeLessThan(LIMITS[k][1])
      }))
    }
  })
})

/** The whole cell, with one piece of the program changed if wanted. */
function cell(seconds: number, change?: [string, string], operate: (m: RobotModel, t: number) => void = (m, t) => { m.startPressed = t > 0.5 && t < 0.8 }) {
  const ex = exampleById('robot')!
  let changed = !change
  const plc = new Plc(exampleFiles(ex).map(f => { const text = change ? f.text.replace(change[0], change[1]) : f.text; changed ||= text !== f.text; return { name: f.name + '.st', text } }))
  expect(changed).toBe(true)
  expect(plc.diags.filter(d => d.severity === 'error')).toEqual([])
  const m = ex.scene!.model() as RobotModel
  m.reset()
  const by = new Map(plc.io.map(p => [p.key, p.sym]))
  const io: SceneIo = { in: (n, v) => { by.get(n.toLowerCase())?.set!(v) }, out: n => by.get(n.toLowerCase())?.get() ?? false }
  for (let i = 0; i < seconds * 100; i++) { operate(m, i / 100); m.step(10, io); if (!plc.scan()) break }
  return { m, plc }
}

describe('the robot cell follows the program, right or wrong', () => {
  it('does nothing before Start', () => {
    const { m } = cell(5, undefined, () => {})
    expect([m.belt, m.placed, m.gripper]).toEqual([0, 0, false])
  })
  it('without belt tracking it misses the boxes', () => {
    const { m, plc } = cell(20, ['UDINT_TO_LREAL(nEncoder - stBox.nEncoder) / COUNTS', '0.0'])
    expect(m.goals()[0].done).toBe(false)
    expect(plc.lookup('MAIN.nMissed')!.get()).toBeGreaterThan(0)
  })
  it('with the wrong height it hits the belt and trips', () => {
    const { m } = cell(10, ['BOX_TOP    : LREAL := 920.0', 'BOX_TOP    : LREAL := 640.0'])
    expect(m.crash).toMatch(/hit/)
    expect(m.drives).toBe(false)
  })
  it('with a wrong sign in the kinematics the gripper goes somewhere else', () => {
    const { m } = cell(10, ['fJoint1 := fbArm.aJoint[1]', 'fJoint1 := -fbArm.aJoint[1]'])
    expect(m.placed).toBe(0)
    expect(m.goals()[0].done).toBe(false)
  })
  it('letting go too early drops the box', () => {
    const { m } = cell(9, ['    E_Step.GoToPallet:\n', '    E_Step.GoToPallet:\n        bGripper := fbMove.fProgress < 0.5;\n'])
    expect(m.dropped).toBeGreaterThan(0)
  })
  it('a wrong pattern gives a pallet that does not count', () => {
    const { m } = cell(12, ['F_PalletPose.fYaw := 0.0;', 'F_PalletPose.fYaw := 20.0;'])
    expect(m.placed).toBe(0)
    expect(m.boxes.some(b => b.state === 'pallet' && !b.neat)).toBe(true)
  })
  it('stops within half a second when somebody steps in, at any moment, and drops nothing', () => {
    for (let at = 3; at < 9; at += 0.7) {
      const { m } = cell(at + 0.5, undefined, (m, t) => { m.startPressed = t > 0.5 && t < 0.8; m.inside = t >= at })
      expect(m.speed, `at ${at}`).toBeLessThan(0.5)
      expect(m.belt).toBe(0)
      expect([m.dropped, m.crash]).toEqual([0, ''])
    }
  })
})
