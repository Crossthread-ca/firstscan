import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { demoGateway } from '../src/gateway/demo'
import { startServer, type RunningServer } from '../src/gateway/server'

const dataDir = mkdtempSync(join(tmpdir(), 'firstscan-gw-'))
let server: RunningServer
const servers: RunningServer[] = []
afterAll(async () => { for (const s of servers) await s.close() })

const base = () => `http://127.0.0.1:${server.port}`
async function post(path: string, body: unknown, cookie = '', header = true) {
  const res = await fetch(base() + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(header ? { 'X-FirstScan': '1' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json() as any, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] }
}
const rpc = (cookie: string, method: string, args: unknown = {}) => post('/api/rpc', { method, args }, cookie)

describe('the gateway server', () => {
  let admin = ''
  it('starts, creates an administrator once and refuses strangers', async () => {
    server = await startServer({ gateway: demoGateway(), dataDir, uiDir: join(dataDir, 'no-ui'), port: 0 })
    servers.push(server)
    expect(server.firstPassword).toMatch(/^[A-Za-z0-9_-]{12}$/)
    const me = await (await fetch(base() + '/api/me')).json() as any
    expect(me).toMatchObject({ user: null, mode: 'server' })
    expect((await rpc('', 'status')).status).toBe(401)
    expect((await post('/api/login', { name: 'admin', password: 'wrong-password' })).status).toBe(401)
    // a request without our header (as a foreign page would send it) is refused even with the right password
    expect((await post('/api/login', { name: 'admin', password: server.firstPassword }, '', false)).status).toBe(400)
  })

  it('signs in and answers requests', async () => {
    const login = await post('/api/login', { name: 'admin', password: server.firstPassword })
    expect(login.json).toEqual({ ok: true, result: { name: 'admin', role: 'admin' } })
    expect(login.cookie).toMatch(/^fs_session=/)
    admin = login.cookie
    await new Promise(r => setTimeout(r, 400))
    const st = (await rpc(admin, 'status')).json.result
    expect(st.devices[0].status).toBe('running')
    expect(st.user).toEqual({ name: 'admin', role: 'admin' })
    expect((await rpc(admin, 'nonsense')).json).toEqual({ ok: false, error: 'Unknown request "nonsense"' })
  })

  it('pushes live values over the WebSocket, only to signed-in clients', async () => {
    const refused = await new Promise<boolean>(done => { const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`); ws.on('error', () => done(true)); ws.on('open', () => { ws.close(); done(false) }) })
    expect(refused).toBe(true)
    const update = await new Promise<any>((done, fail) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers: { Cookie: admin } })
      ws.on('message', d => { const u = JSON.parse(String(d)); if (Object.keys(u.values).length) { ws.close(); done(u) } })
      ws.on('error', fail)
      setTimeout(() => fail(new Error('no update within 3 s')), 3000)
    })
    const level = update.values['PumpStation/GVL_IO.nLevelRaw']
    expect(level?.[1] ?? 'good').toBe('good')
    expect(Object.keys(update.values).some(k => k.startsWith('PumpStation/'))).toBe(true)
  })

  it('enforces roles for accounts made by the administrator', async () => {
    expect((await rpc(admin, 'setUser', { name: 'vera', role: 'viewer', password: 'short' })).json.error).toMatch(/at least 8/)
    expect((await rpc(admin, 'setUser', { name: 'vera', role: 'viewer', password: 'long-enough-1' })).json.result).toEqual(expect.arrayContaining([{ name: 'vera', role: 'viewer' }]))
    const vera = (await post('/api/login', { name: 'vera', password: 'long-enough-1' })).cookie
    expect((await rpc(vera, 'values')).json.ok).toBe(true)
    expect((await rpc(vera, 'write', { path: 'PumpStation/GVL_HMI.fStartLevel', value: 60 })).json.error).toMatch(/operator role/)
    expect((await rpc(vera, 'users')).json.error).toMatch(/admin role/)
    expect((await rpc(admin, 'write', { path: 'PumpStation/GVL_HMI.fStartLevel', value: 61 })).json.ok).toBe(true)
    const audit = (await rpc(admin, 'audit')).json.result
    expect(audit.some((e: any) => e.action === 'write' && e.user === 'admin')).toBe(true)
    expect(audit.some((e: any) => e.action === 'sign-in failed')).toBe(true)
    await post('/api/logout', {}, vera)
    expect((await rpc(vera, 'values')).status).toBe(401)
  })

  it('keeps accounts and settings across a restart', async () => {
    await rpc(admin, 'rename', { name: 'North field' })
    await server.close()
    servers.length = 0
    server = await startServer({ gateway: demoGateway(), dataDir, uiDir: join(dataDir, 'no-ui'), port: 0, open: true })
    servers.push(server)
    expect(server.firstPassword).toBeUndefined()
    const me = await (await fetch(base() + '/api/me')).json() as any
    expect(me.gateway).toBe('North field')
    expect(me.user).toEqual({ name: 'guest', role: 'viewer' })       // --open: looking is allowed
    expect((await rpc('', 'status')).json.ok).toBe(true)
    expect((await rpc('', 'write', { path: 'PumpStation/GVL_HMI.bReset', value: true })).json.error).toMatch(/operator role/)
    expect((await post('/api/login', { name: 'vera', password: 'long-enough-1' })).json.ok).toBe(true)
  })
})
