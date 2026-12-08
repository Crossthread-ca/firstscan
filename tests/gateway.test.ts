import { describe, expect, it } from 'vitest'
import { call, Historian, type Who } from '../src/gateway/core'
import { DEMO_DEVICE, demoGateway } from '../src/gateway/demo'

const admin: Who = { name: 'ada', role: 'admin' }
const operator: Who = { name: 'olav', role: 'operator' }
const viewer: Who = { name: 'vera', role: 'viewer' }
const P = (n: string) => `${DEMO_DEVICE}/${n}`

/** Run the gateway for some seconds of pretend time, ticking every 100 ms. */
function run(gw: ReturnType<typeof demoGateway>, from: number, seconds: number, each?: (t: number) => void) {
  let t = from
  for (let i = 0; i < seconds * 10; i++) { t += 100; each?.(t); gw.tick(t) }
  return t
}

describe('the gateway', () => {
  it('shows the simulated PLC as a device with tags, units and live values', () => {
    const gw = demoGateway()
    const now = run(gw, 1_000_000, 30)
    const st = call(gw, viewer, 'status', {}, now)
    expect(st.devices).toHaveLength(1)
    expect(st.devices[0]).toMatchObject({ id: DEMO_DEVICE, status: 'running' })
    expect(st.tags).toBeGreaterThan(50)
    const tags: any[] = call(gw, viewer, 'tags', {}, now)
    const level = tags.find(t => t.path === P('GVL_HMI.fLevel'))
    expect(level).toMatchObject({ type: 'REAL', kind: 'real', unit: '%', writable: true, history: true })
    expect(tags.find(t => t.path === P('GVL_IO.nLevelRaw')).io).toBe('in')
    expect(tags.find(t => t.path === P('GVL_HMI.eDuty')).enumNames).toEqual({ 0: 'PumpA', 1: 'PumpB' })
    const values = call(gw, viewer, 'values', {}, now)
    expect(values[P('GVL_HMI.fLevel')][0]).toBeGreaterThan(40)
    expect(values[P('GVL_HMI.fLevel')][1]).toBe('good')
  })

  it('records history and thins it without losing the peaks', () => {
    const gw = demoGateway()
    const start = 2_000_000
    const now = run(gw, start, 300)
    const [level, pumpA] = call(gw, viewer, 'history', { paths: [P('GVL_HMI.fLevel'), P('GVL_IO.bPumpARunning')], from: start, to: now, points: 200 }, now)
    expect(level.t.length).toBeGreaterThan(100)
    expect(level.t.length).toBeLessThanOrEqual(202)
    expect(Math.max(...level.v)).toBeGreaterThan(68)   // the drum reached the start level
    expect(Math.min(...level.v)).toBeLessThan(32)      // and was pumped down
    expect(new Set(pumpA.v)).toEqual(new Set([0, 1]))
    const h = new Historian()
    h.enable('x', true)
    for (let i = 0; i < 10000; i++) h.record('x', i, i === 4321 ? 99 : 1)
    expect(Math.max(...h.query('x', 0, 10000, 100).v)).toBe(99)
  })

  it('raises, acknowledges and clears alarms, and keeps a journal', () => {
    const gw = demoGateway()
    let now = run(gw, 3_000_000, 5)
    expect(call(gw, viewer, 'alarms', {}, now).active).toHaveLength(0)
    call(gw, operator, 'write', { path: P('Sim.TripPumpA'), value: true }, now)
    call(gw, operator, 'write', { path: P('Sim.TripPumpB'), value: true }, now)
    now = run(gw, now, 120)   // nothing pumps: faults, high level, then the shutdown
    let a = call(gw, viewer, 'alarms', {}, now)
    const names = a.active.map((x: any) => x.name)
    expect(names).toContain('P-101A fault')
    expect(names).toContain('V-100 level high-high: inlet shut')
    expect(a.active[0].priority).toBe(1)               // most urgent first
    expect(a.active.every((x: any) => x.active && !x.acked)).toBe(true)
    expect(call(gw, viewer, 'status', {}, now).alarms.unacked).toBeGreaterThanOrEqual(3)
    expect(() => call(gw, viewer, 'ack', { id: 'p101a' }, now)).toThrow(/needs the operator role/)
    call(gw, operator, 'ack', { id: 'p101a' }, now)
    a = call(gw, viewer, 'alarms', {}, now)
    expect(a.active.find((x: any) => x.id === 'p101a')).toMatchObject({ acked: true, ackedBy: 'olav', active: true })
    // repair the pumps and reset: the fault clears and, being acknowledged, leaves the list
    call(gw, operator, 'write', { path: P('Sim.TripPumpA'), value: false }, now)
    call(gw, operator, 'write', { path: P('Sim.TripPumpB'), value: false }, now)
    call(gw, operator, 'write', { path: P('GVL_HMI.bReset'), value: true }, now)
    now = run(gw, now, 5)
    a = call(gw, viewer, 'alarms', {}, now)
    expect(a.active.find((x: any) => x.id === 'p101a')).toBeUndefined()
    expect(a.active.find((x: any) => x.id === 'p101b')).toMatchObject({ active: false, acked: false })  // cleared but not yet seen
    expect(a.journal.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['active', 'acked', 'cleared']))
  })

  it('checks roles, validates writes and keeps an audit trail', () => {
    const gw = demoGateway()
    const now = run(gw, 4_000_000, 2)
    expect(() => call(gw, viewer, 'write', { path: P('GVL_HMI.fStartLevel'), value: 60 }, now)).toThrow(/operator role/)
    expect(() => call(gw, operator, 'write', { path: P('GVL_HMI.fStartLevel'), value: 'lots' }, now)).toThrow(/not a number/)
    expect(() => call(gw, operator, 'write', { path: P('Nope.x'), value: 1 }, now)).toThrow(/no tag/)
    expect(() => call(gw, operator, 'setAlarm', { def: {} }, now)).toThrow(/admin role/)
    call(gw, operator, 'write', { path: P('GVL_HMI.fStartLevel'), value: '62.5' }, now)
    run(gw, now, 1)
    expect(call(gw, viewer, 'values', {}, now)[P('GVL_HMI.fStartLevel')][0]).toBe(62.5)
    const def = call(gw, admin, 'setAlarm', { def: { tag: P('GVL_HMI.fLevel'), name: 'Level above 60', mode: 'above', limit: 60, priority: 4 } }, now)
    expect(def.id).toBeTruthy()
    const audit = call(gw, admin, 'audit', {}, now)
    expect(audit.map((e: any) => `${e.user} ${e.action}`)).toEqual(['ada alarm', 'olav write'])
    expect(audit[1].detail).toBe(`${P('GVL_HMI.fStartLevel')}: 70 → 62.5`)
  })

  it('saves and restores its settings', () => {
    const gw = demoGateway()
    const now = run(gw, 5_000_000, 20)
    call(gw, admin, 'rename', { name: 'North field' }, now)
    call(gw, admin, 'setHistory', { path: P('GVL_HMI.fTotalOut'), on: true }, now)
    const saved = JSON.parse(JSON.stringify(gw.save()))
    const again = demoGateway(saved)
    expect(again.name).toBe('North field')
    expect(again.history.enabled(P('GVL_HMI.fTotalOut'))).toBe(true)
    expect(again.history.query(P('GVL_HMI.fLevel'), 5_000_000, now).t.length).toBeGreaterThan(10)
  })
})
