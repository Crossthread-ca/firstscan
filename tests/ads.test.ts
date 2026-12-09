// The ADS server is checked against ads-client, an independent open-source client
// that is in everyday use with real TwinCAT controllers. If that client can browse,
// read, write and subscribe here, the bytes on the wire are the ones TwinCAT speaks.

import { Client } from 'ads-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startAdsServer, type RunningAdsServer } from '../src/gateway/ads/server'
import { demoDevice } from '../src/gateway/demo'

const device = demoDevice()
let server: RunningAdsServer
let timer: ReturnType<typeof setInterval>
let client: Client

beforeAll(async () => {
  server = await startAdsServer({ device, port: 0 })
  timer = setInterval(() => device.tick(Date.now()), 20)
  await new Promise(r => setTimeout(r, 300))   // let the PLC scan a few times first
  client = new Client({
    targetAmsNetId: '127.0.0.1.1.1', targetAdsPort: 851, routerAddress: '127.0.0.1', routerTcpPort: server.port,
    autoReconnect: false, hideConsoleWarnings: true, timeoutDelay: 3000,
  })
})
afterAll(async () => {
  clearInterval(timer)
  try { await client.disconnect(true) } catch { /* already gone */ }
  await server.close()
})

describe('ADS server, seen by the reference client', () => {
  it('lets the client register and connect, and reports a running PLC', async () => {
    const info = await client.connect()
    expect(info.connected).toBe(true)
    expect(client.metaData.plcDeviceInfo?.deviceName).toBe('FirstScan PLC')
    // asked for directly: the copy in metaData arrives with the first notification, a moment later
    expect((await client.readPlcRuntimeState()).adsStateStr).toBe('Run')
    expect(client.metaData.plcUploadInfo?.symbolCount).toBeGreaterThan(20)
    expect(server.clients()).toBe(1)
  })

  it('uploads the symbol table', async () => {
    const symbols = await client.getSymbols()
    const names = Object.values(symbols).map(s => s.name)
    expect(names).toContain('GVL_HMI.fLevel')
    expect(names).toContain('MAIN.fbPumpA')
    const level = Object.values(symbols).find(s => s.name === 'GVL_HMI.fLevel')!
    expect(level).toMatchObject({ type: 'REAL', size: 4, adsDataTypeStr: 'ADST_REAL32', comment: 'drum level, %' })
    expect(Object.values(symbols).find(s => s.name === 'MAIN.fbPumpA')).toMatchObject({ type: 'FB_Pump', adsDataTypeStr: 'ADST_BIGTYPE' })
  })

  it('reads plain values of every common type', async () => {
    const level = await client.readValue('GVL_HMI.fLevel')
    expect(level.value).toBeCloseTo(device.read('GVL_HMI.fLevel') as number, 0)
    expect(level.value).toBeGreaterThan(20)
    expect((await client.readValue('GVL_HMI.bAuto')).value).toBe(true)
    expect((await client.readValue('GVL_HMI.fStartLevel')).value).toBe(70)
    expect((await client.readValue('GVL_IO.nLevelRaw')).value).toBe(device.read('GVL_IO.nLevelRaw'))
    expect((await client.readValue('MAIN.fbPumpA.fbNoFeedback.PT')).value).toBe(3000)   // T#3S in milliseconds
    expect(typeof (await client.readValue('GVL_HMI.fTotalOut')).value).toBe('number')    // LREAL
    expect([0, 1]).toContain((await client.readValue('GVL_HMI.eDuty')).value)            // an enum reads as its number
  })

  it('reads a whole function block as an object', async () => {
    const pump = (await client.readValue('MAIN.fbPumpA')).value as any
    expect(Object.keys(pump)).toEqual(expect.arrayContaining(['bStartCmd', 'bRunning', 'bFault', 'nStarts', 'fRunHours', 'fbNoFeedback']))
    expect(pump.nStarts).toBe(device.read('MAIN.fbPumpA.nStarts'))
    expect(pump.fbNoFeedback).toMatchObject({ PT: 3000 })
    expect(typeof pump.bFault).toBe('boolean')
  })

  it('writes values, and the PLC program sees them', async () => {
    await client.writeValue('GVL_HMI.fStartLevel', 62.5)
    expect(device.read('GVL_HMI.fStartLevel')).toBe(62.5)
    await client.writeValue('GVL_HMI.bAuto', false)
    expect(device.read('GVL_HMI.bAuto')).toBe(false)
    await client.writeValue('GVL_HMI.bAuto', true)
    await client.writeValue('GVL_HMI.fStartLevel', 70)
    await expect(client.readValue('GVL_HMI.fNoSuchThing')).rejects.toThrow()
  })

  it('sends a notification when a subscribed value changes', async () => {
    const seen: number[] = []
    const sub = await client.subscribe({ target: 'GVL_IO.nLevelRaw', cycleTime: 50, callback: data => { seen.push(data.value as number) } })
    await new Promise(r => setTimeout(r, 900))
    await sub.unsubscribe()
    expect(seen.length).toBeGreaterThanOrEqual(3)          // the level moves all the time
    expect(new Set(seen).size).toBeGreaterThan(1)
    expect(Math.abs(seen[seen.length - 1] - (device.read('GVL_IO.nLevelRaw') as number))).toBeLessThan(400)
  })

  it('reads and writes by handle and several values in one request', async () => {
    const h = await client.createVariableHandle('GVL_HMI.fStopLevel')
    const raw = await client.readRawByHandle(h)
    expect(raw.readFloatLE(0)).toBe(30)
    await client.deleteVariableHandle(h)
    const sym = await client.getSymbol('GVL_HMI.fStopLevel'), sym2 = await client.getSymbol('GVL_HMI.fHighLevel')
    const multi = await client.readRawMulti([
      { indexGroup: sym.indexGroup, indexOffset: sym.indexOffset, size: sym.size },
      { indexGroup: sym2.indexGroup, indexOffset: sym2.indexOffset, size: sym2.size },
    ])
    expect(multi.map(m => m.value?.readFloatLE(0))).toEqual([30, 85])
  })

  it('stops and starts the PLC on request', async () => {
    await client.stopPlc()
    expect(device.isRunning).toBe(false)
    expect((await client.readPlcRuntimeState()).adsStateStr).toBe('Stop')
    await client.startPlc()
    expect(device.isRunning).toBe(true)
  })
})

// The gateway's own ADS client is checked against the server above, which the
// reference client has just vouched for.
import { AdsClient, AdsDevice } from '../src/gateway/ads/client'
import { call, Gateway, type Who } from '../src/gateway/core'

describe('ADS client and the gateway device built on it', () => {
  const plc = demoDevice()
  let srv: RunningAdsServer
  let run: ReturnType<typeof setInterval>
  const admin: Who = { name: 'ada', role: 'admin' }
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

  beforeAll(async () => {
    srv = await startAdsServer({ device: plc, port: 0 })
    run = setInterval(() => plc.tick(Date.now()), 20)
    await wait(300)
  })
  afterAll(async () => { clearInterval(run); await srv.close().catch(() => {}) })

  it('talks to a controller: info, state, tables, bulk reads', async () => {
    const c = new AdsClient({ host: '127.0.0.1', port: srv.port, targetNetId: '127.0.0.1.1.1' })
    await c.connect()
    expect(await c.deviceInfo()).toEqual({ version: '3.1.4024', name: 'FirstScan PLC' })
    expect(await c.state()).toBe(5)
    const symbols = await c.symbols()
    const level = symbols.find(s => s.name === 'GVL_HMI.fLevel')!
    expect(level).toMatchObject({ type: 'REAL', size: 4, comment: 'drum level, %' })
    const types = await c.dataTypes()
    const pump = types.find(t => t.name === 'FB_Pump')!
    expect(pump.subItems.map(s => s.name)).toEqual(expect.arrayContaining(['bStartCmd', 'nStarts', 'fRunHours', 'fbNoFeedback']))
    expect(types.find(t => t.name === 'E_Duty')).toMatchObject({ type: 'INT', size: 2 })
    const stop = symbols.find(s => s.name === 'GVL_HMI.fStopLevel')!
    const [a, b, bad] = await c.sumRead([level, stop, { group: 0x4040, offset: 9_999_999, size: 4 }])
    expect(new DataView(a!.buffer, a!.byteOffset).getFloat32(0, true)).toBeGreaterThan(20)
    expect(new DataView(b!.buffer, b!.byteOffset).getFloat32(0, true)).toBe(30)
    expect(bad).toBeNull()
    await expect(c.read(0x1234, 0, 4)).rejects.toThrow(/invalid index group/)
    c.close()
  })

  it('says plainly why it cannot connect', async () => {
    const c = new AdsClient({ host: '127.0.0.1', port: 1, targetNetId: '127.0.0.1.1.1', timeoutMs: 800 })
    await expect(c.connect()).rejects.toThrow(/Cannot reach 127\.0\.0\.1:1/)
    expect(() => new AdsClient({ host: 'x', targetNetId: '1.2.3' })).toThrow(/six numbers/)
  })

  it('shows a controller in the gateway: tags, live values, writes, and a clear fault when it goes away', async () => {
    const gw = new Gateway()
    const dev = new AdsDevice({ id: 'PLC1', host: '127.0.0.1', port: srv.port, targetNetId: '127.0.0.1.1.1', pollMs: 100 })
    gw.addDevice(dev)
    const loop = setInterval(() => gw.tick(Date.now()), 50)
    try {
      await wait(900)
      const st = call(gw, admin, 'status', {}, Date.now())
      expect(st.devices[0]).toMatchObject({ id: 'PLC1', status: 'running' })
      expect(st.devices[0].detail).toMatch(/FirstScan PLC 3\.1\.4024 · PLC in Run/)
      const tags: any[] = call(gw, admin, 'tags', {}, Date.now())
      const tag = (n: string) => tags.find(t => t.path === 'PLC1/' + n)
      expect(tag('GVL_HMI.fLevel')).toMatchObject({ kind: 'real', type: 'REAL', unit: '%' })
      expect(tag('GVL_HMI.bAuto')).toMatchObject({ kind: 'bool' })
      expect(tag('MAIN.fbPumpA.nStarts')).toMatchObject({ kind: 'int', type: 'UDINT' })
      expect(tag('MAIN.fbPumpA.fbNoFeedback.PT')).toMatchObject({ kind: 'time', type: 'TIME' })
      expect(tag('GVL_HMI.eDuty')).toMatchObject({ kind: 'int' })
      expect(tags.length).toBeGreaterThan(60)
      const values = call(gw, admin, 'values', {}, Date.now())
      expect(values['PLC1/GVL_HMI.fStopLevel']).toEqual([30, 'good', expect.any(Number)])
      expect(Math.abs(values['PLC1/GVL_HMI.fLevel'][0] - (plc.read('GVL_HMI.fLevel') as number))).toBeLessThan(5)
      expect(values['PLC1/MAIN.fbPumpA.fbNoFeedback.PT'][0]).toBe(3000)
      call(gw, admin, 'write', { path: 'PLC1/GVL_HMI.fStartLevel', value: 64 }, Date.now())
      call(gw, admin, 'write', { path: 'PLC1/GVL_HMI.bAuto', value: false }, Date.now())
      await wait(400)
      expect(plc.read('GVL_HMI.fStartLevel')).toBe(64)
      expect(plc.read('GVL_HMI.bAuto')).toBe(false)
      expect(call(gw, admin, 'values', {}, Date.now())['PLC1/GVL_HMI.fStartLevel'][0]).toBe(64)
      // the controller goes away
      await srv.close()
      await wait(500)
      const after = call(gw, admin, 'status', {}, Date.now()).devices[0]
      expect(after.status).toBe('fault')
      expect(call(gw, admin, 'values', {}, Date.now())['PLC1/GVL_HMI.fLevel'][1]).toBe('bad')
    } finally {
      clearInterval(loop)
      dev.stop()
    }
  })
})
