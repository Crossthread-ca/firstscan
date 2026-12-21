// Every example must compile without errors or warnings, and the examples that
// come with a machine must actually solve it: the goals are checked by running
// the program against the machine's model, with a scripted operator.

import { describe, expect, it } from 'vitest'
import { EXAMPLES, exampleFiles, exampleById } from '../src/examples'
import { Plc } from '../src/engine/plc'
import type { SceneIo, SceneModel } from '../src/scenes/scene'
import type { MotorModel } from '../src/scenes/motor'
import type { CrossingModel } from '../src/scenes/crossing'
import type { SorterModel } from '../src/scenes/sorter'
import type { TankModel } from '../src/scenes/tank'
import type { BatteryModel } from '../src/scenes/battery'
import type { RobotModel } from '../src/scenes/robot'

function build(id: string) {
  const ex = exampleById(id)!
  const plc = new Plc(exampleFiles(ex).map(f => ({ name: f.name + '.st', text: f.text })))
  return { ex, plc }
}

/** Run the PLC against a model for some seconds; `operate` plays the person at the machine. */
let plc0: Plc | null = null
function simulate<M extends SceneModel>(id: string, seconds: number, operate?: (m: M, t: number) => void) {
  const { ex, plc } = build(id)
  plc0 = plc
  expect(plc.diags).toEqual([])
  const model = ex.scene!.model() as M
  model.reset()
  const byKey = new Map(plc.io.map(p => [p.key, p]))
  const io: SceneIo = {
    in: (name, v) => { byKey.get(name.toLowerCase())?.sym.set!(v) },
    out: name => byKey.get(name.toLowerCase())?.sym.get() ?? false,
  }
  const steps = Math.round(seconds * 1000 / plc.cycleMs)
  for (let i = 0; i < steps; i++) {
    operate?.(model, i * plc.cycleMs / 1000)
    model.step(plc.cycleMs, io)
    if (!plc.scan()) break
  }
  expect(plc.fault).toBeNull()
  return { plc, model }
}

describe('examples', () => {
  for (const ex of EXAMPLES) {
    it(`${ex.title} compiles cleanly`, () => {
      const { plc } = build(ex.id)
      expect(plc.diags).toEqual([])
      for (const path of ex.scope) expect(plc.lookup(path), `scope path ${path}`).not.toBeNull()
    })
  }

  it('every machine finds all the I/O it needs in its list', () => {
    for (const ex of EXAMPLES) {
      if (!ex.scene) continue
      const { plc } = build(ex.id)
      const names = new Set(plc.io.map(p => p.key))
      const used = new Set<string>()
      const io: SceneIo = { in: n => { used.add(n.toLowerCase()) }, out: n => { used.add(n.toLowerCase()); return false } }
      const m = ex.scene.model()
      m.reset(); m.step(10, io)
      for (const n of used) expect(names.has(n), `${ex.id}: ${n}`).toBe(true)
      for (const n of names) expect(used.has(n), `${ex.id}: ${n} is declared but the machine never uses it`).toBe(true)
    }
  })

  it('the blinker blinks once a second', () => {
    const { plc } = build('blinker')
    for (let i = 0; i < 1000; i++) plc.scan()   // 10 s
    expect(plc.lookup('MAIN.nBlinks')!.get()).toBeGreaterThanOrEqual(9)
    expect(plc.lookup('MAIN.nBlinks')!.get()).toBeLessThanOrEqual(10)
  })

  it('the motor starter passes every goal', () => {
    const { model } = simulate<MotorModel>('motor', 14, (m, t) => {
      m.startPressed = (t > 0.5 && t < 0.8) || (t > 5 && t < 6.5) || (t > 9 && t < 9.3)
      m.stopPressed = t > 3 && t < 3.3
      m.estop = t > 5.5 && t < 8
      m.overload = t > 11
    })
    expect(model.goals().map(g => g.done)).toEqual([true, true, true, true])
  })

  it('the crossing passes every goal and nobody is hurt', () => {
    const { model } = simulate<CrossingModel>('crossing', 150)
    expect(model.nearMisses).toBe(0)
    expect(model.bothGreen).toBe(false)
    expect(model.crossed).toBeGreaterThanOrEqual(3)
    expect(model.longestWait).toBeLessThan(30)
    expect(model.goals().map(g => g.done)).toEqual([true, true, true])
  })

  it('the sorter sorts without a mistake', () => {
    const { model, plc } = simulate<SorterModel>('sorter', 90, (m, t) => { m.run = t > 1 })
    expect(model.wrong).toBe(0)
    expect(model.largeOk).toBeGreaterThanOrEqual(8)
    expect(model.smallOk).toBeGreaterThanOrEqual(8)
    expect(plc.lookup('MAIN.nLarge')!.get()).toBe(model.largeOk)
    expect(model.goals().map(g => g.done)).toEqual([true, true, true])
  })

  it('the tank runs a clean batch', () => {
    const { model, plc } = simulate<TankModel>('tank', 45, (m, t) => { m.startPressed = t > 1 && t < 1.3 })
    expect(model.spilled).toBe(false)
    expect(model.dryHeat).toBe(false)
    expect(plc.lookup('MAIN.nBatches')!.get()).toBe(1)
    expect(model.goals().map(g => g.done)).toEqual([true, true, true, true])
  })

  it('the robot fills a pallet, stops for a person and drops nothing', () => {
    const { model, plc } = simulate<RobotModel>('robot', 95, (m, t) => {
      m.startPressed = (t > 1 && t < 1.3) || (t > 24 && t < 24.3)
      m.inside = t > 20 && t < 23
    })
    expect(model.goals().filter(g => !g.done)).toEqual([])
    expect([model.dropped, model.missed, model.crash]).toEqual([0, 0, ''])
    expect(Number(plc.lookup('MAIN.nTotal')!.get())).toBeGreaterThan(18)
  })

  it('the pump station cycles the drum, alternates the pumps and survives a trip', () => {
    let tripped = false
    const { model, plc } = simulate<BatteryModel>('battery', 420, (m, t) => {
      // once both pumps have had a turn, trip whichever pump is running
      if (!tripped && t > 200 && (m.pumps[0].running || m.pumps[1].running)) { m.pumps[m.pumps[0].running ? 0 : 1].tripped = true; tripped = true }
    })
    expect(model.spilled).toBe(false)
    expect(model.goals().map(g => g.done)).toEqual([true, true, true, true])
    expect(plc.lookup('GVL_HMI.bAlmPumpAFault')!.get() || plc.lookup('GVL_HMI.bAlmPumpBFault')!.get()).toBe(true)
    expect(plc.lookup('GVL_HMI.bShutdown')!.get()).toBe(false)
    expect(plc.lookup('GVL_HMI.fTotalOut')!.get()).toBeGreaterThan(3)
    expect(plc.lookup('MAIN.fbPumpA.nStarts')!.get() + plc.lookup('MAIN.fbPumpB.nStarts')!.get()).toBeGreaterThanOrEqual(3)
  })

  it('the pump station shuts the inlet at high-high level and reopens after a reset', () => {
    const { model, plc } = simulate<BatteryModel>('battery', 200, (m, t) => {
      if (t > 5 && t < 120) { m.pumps[0].tripped = true; m.pumps[1].tripped = true }   // nothing can pump
      if (t >= 120) { m.pumps[0].tripped = false; m.pumps[1].tripped = false }
      // first reset: the pump faults clear and the drum is pumped down; second reset: the inlet reopens
      if ((t > 125 && t < 125.05) || (t > 170 && t < 170.05)) plc0!.lookup('GVL_HMI.bReset')!.set!(true)
    })
    expect(model.spilled).toBe(false)
    expect(plc.lookup('GVL_HMI.bShutdown')!.get()).toBe(false)
    expect(model.valve).toBeGreaterThan(0.9)
  })

  it('the pump station switches pumps through the interface', () => {
    const { plc } = build('pumps')
    for (let i = 0; i < 1600; i++) plc.scan()   // 16 s: demand has gone 0,1,2,0,1,2 (each step takes 3.01 s)
    expect(plc.fault).toBeNull()
    expect(plc.lookup('MAIN.fbPump2.nStarts')!.get()).toBe(2)
    expect(plc.lookup('MAIN.nDemand')!.get()).toBe(2)
    expect(plc.lookup('MAIN.fTotal')!.get()).toBeGreaterThan(30)
  })

  it('the motion axis goes back and forth, and refuses to move without its enable', () => {
    const { plc } = build('axis')
    const get = (path: string) => plc.lookup(path)!.get()
    let far = 0, fast = 0
    for (let i = 0; i < 500; i++) { plc.scan(); far = Math.max(far, get('MAIN.fbAxis.NcToPlc.ActPos')); fast = Math.max(fast, Math.abs(get('MAIN.fbAxis.NcToPlc.ActVelo'))) }
    expect(plc.fault).toBeNull()
    expect(far).toBe(250)
    expect(fast).toBe(400)
    expect(get('MAIN.nMoves')).toBeGreaterThanOrEqual(3)
    // without the enable the axis stands, and the block says why
    plc.lookup('MAIN.bEnable')!.set!(false)
    for (let i = 0; i < 300; i++) plc.scan()
    const moves = get('MAIN.nMoves'), pos = get('MAIN.fbAxis.NcToPlc.ActPos')
    for (let i = 0; i < 300; i++) plc.scan()
    expect(get('MAIN.nMoves')).toBe(moves)
    expect(get('MAIN.fbAxis.NcToPlc.ActPos')).toBe(pos)
    expect(get('MAIN.fbAxis.Status.Disabled')).toBe(true)
    plc.lookup('MAIN.bEnable')!.set!(true)
    for (let i = 0; i < 400; i++) plc.scan()
    expect(get('MAIN.nMoves')).toBeGreaterThan(moves)
  })

  it('the telemetry example sends a reading as JSON over MQTT and reads it back', () => {
    const { plc } = build('telemetry')
    const get = (path: string) => plc.lookup(path)!.get()
    const heard: string[] = []
    plc.mqtt.onPublish(m => heard.push(`${m.topic} ${m.text.replace(/\0+$/, '')}`))
    for (let i = 0; i < 520; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect(get('MAIN.nSent')).toBe(5)
    expect(get('MAIN.nReceived')).toBe(5)
    expect(heard[0]).toMatch(/^plant\/TK-101\/reading \{"sTag":"TK-101","fLevel":[\d.]+,"bFilling":true,"nCount":1\}$/)
    expect(get('MAIN.sIn')).toBe(get('MAIN.sOut'))
    // the level that came back is the one that was sent, a moment ago
    expect(Math.abs(get('MAIN.fLevelIn') - get('MAIN.stNow.fLevel'))).toBeLessThan(1.5)
    // from outside, as a test or the page would: a reading for another tank arrives the same way
    plc.mqtt.publish('plant/TK-202/reading', '{"sTag":"TK-202","fLevel":12.5,"bFilling":false,"nCount":9}')
    plc.scan(); plc.scan()
    expect(get('MAIN.fLevelIn')).toBe(12.5)
  })

  it('the PID example brings the level to its setpoint, and back after a disturbance', () => {
    const { plc } = build('pid')
    const get = (path: string) => plc.lookup(path)!.get()
    for (let i = 0; i < 6000; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect(get('MAIN.fLevel')).toBeCloseTo(60, 1)
    expect(get('MAIN.fValve')).toBeCloseTo(30, 0)
    plc.lookup('MAIN.fOutflow')!.set!(55)
    for (let i = 0; i < 200; i++) plc.scan()
    expect(get('MAIN.fLevel')).toBeLessThan(59.9)
    for (let i = 0; i < 6000; i++) plc.scan()
    expect(get('MAIN.fLevel')).toBeCloseTo(60, 1)
    expect(get('MAIN.fValve')).toBeCloseTo(55, 0)
  })

  it('the three bugs show up one after the other', () => {
    const ex = exampleById('bugs')!
    let text = ex.files[0].text
    const run = () => { const plc = new Plc([{ name: 'MAIN.st', text }]); expect(plc.diags.filter(d => d.severity === 'error')).toEqual([]); plc.scan(); return plc.fault?.msg ?? '' }
    expect(run()).toMatch(/BYTE and cannot go above 255/)
    text = text.replace('FOR i := 0 TO 255 DO', 'FOR i := 0 TO 254 DO')
    expect(run()).toMatch(/Index 0 is outside aSamples, which goes from 1 to 8/)
    text = text.replace('FOR nCount := 0 TO 8 DO', 'FOR nCount := 1 TO 8 DO')
    expect(run()).toMatch(/Division by zero/)
    text = text.replace('nCount := 0;\n', 'nCount := 8;\n')
    expect(run()).toBe('')
  })
})
