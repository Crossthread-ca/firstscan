// The gateway as a server: web interface, sign-in with roles, live updates over a
// WebSocket, and settings and history kept in a data folder.

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { call, VERSION, type Gateway, type Role, type Update, type Who } from './core'

export interface ServerOptions {
  gateway: Gateway
  /** Folder for users, settings and history. Created when missing. */
  dataDir: string
  /** Folder with the built web interface. */
  uiDir: string
  port?: number
  host?: string
  /** Let people look without signing in (as viewer). Writing still needs an account. */
  open?: boolean
  log?: (line: string) => void
}
export interface RunningServer { port: number; host: string; firstPassword?: string; close(): Promise<void> }

interface User { name: string; role: Role; salt: string; hash: string }
interface Session { name: string; role: Role; expires: number }

const SESSION_MS = 12 * 3600_000
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon',
}

const hashPassword = (password: string, salt: string) => scryptSync(password, salt, 32).toString('hex')

function atomicWrite(file: string, text: string) {
  const tmp = file + '.tmp'
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

export async function startServer(o: ServerOptions): Promise<RunningServer> {
  const gw = o.gateway
  const log = o.log ?? (() => {})
  mkdirSync(o.dataDir, { recursive: true })
  const usersFile = join(o.dataDir, 'users.json'), stateFile = join(o.dataDir, 'state.json')

  // ── users ──
  let users: User[] = []
  let firstPassword: string | undefined
  if (existsSync(usersFile)) { try { users = JSON.parse(readFileSync(usersFile, 'utf8')) } catch { users = [] } }
  const saveUsers = () => atomicWrite(usersFile, JSON.stringify(users, null, 2))
  const setUser = (name: string, role: Role, password?: string) => {
    const old = users.find(u => u.name === name)
    if (!old && !password) throw new Error('A new account needs a password')
    if (password !== undefined && password.length < 8) throw new Error('A password needs at least 8 characters')
    const salt = password ? randomBytes(16).toString('hex') : old!.salt
    const hash = password ? hashPassword(password, salt) : old!.hash
    users = users.filter(u => u.name !== name).concat({ name, role, salt, hash })
    saveUsers()
  }
  if (!users.some(u => u.role === 'admin')) {
    firstPassword = process.env.FIRSTSCAN_ADMIN_PASSWORD || randomBytes(9).toString('base64url')
    setUser('admin', 'admin', firstPassword)
    if (process.env.FIRSTSCAN_ADMIN_PASSWORD) firstPassword = undefined
  }

  // ── settings and history ──
  if (existsSync(stateFile)) { try { gw.load(JSON.parse(readFileSync(stateFile, 'utf8'))) } catch { log('state.json could not be read; starting with default settings') } }
  const saveState = () => { try { atomicWrite(stateFile, JSON.stringify(gw.save())) } catch (e) { log(`Could not save: ${(e as Error).message}`) } }

  // ── sessions ──
  const sessions = new Map<string, Session>()
  const failures = new Map<string, { n: number; until: number }>()
  const cookieOf = (req: IncomingMessage) => /(?:^|;\s*)fs_session=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1]
  const whoIs = (req: IncomingMessage): Who | null => {
    const token = cookieOf(req)
    const s = token ? sessions.get(token) : undefined
    if (s && s.expires > Date.now()) { s.expires = Date.now() + SESSION_MS; return { name: s.name, role: s.role } }
    if (token && s) sessions.delete(token)
    return o.open ? { name: 'guest', role: 'viewer' } : null
  }

  const send = (res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) => {
    const text = JSON.stringify(body)
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers })
    res.end(text)
  }
  const readBody = (req: IncomingMessage) => new Promise<any>((ok, fail) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => { size += c.length; if (size > 1_000_000) { fail(new Error('Request too large')); req.destroy() } else chunks.push(c) })
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) } catch { fail(new Error('The request is not valid JSON')) } })
    req.on('error', fail)
  })

  const uiRoot = resolve(o.uiDir)
  const serveFile = (req: IncomingMessage, res: ServerResponse, url: URL) => {
    let rel = decodeURIComponent(url.pathname)
    if (rel.endsWith('/')) rel += 'index.html'
    let file = normalize(join(uiRoot, rel))
    if (file !== uiRoot && !file.startsWith(uiRoot + sep)) { res.writeHead(403).end(); return }
    if (!existsSync(file) || !statSync(file).isFile()) file = join(uiRoot, 'index.html')
    if (!existsSync(file)) { res.writeHead(503, { 'Content-Type': 'text/plain' }).end('The web interface has not been built. Run: npm run build:gateway'); return }
    const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': /[.-][A-Za-z0-9_-]{8}\.\w+$/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      // blob: is for the 3D view, which unpacks the pictures inside a model file into the page's own memory
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: blob:; frame-ancestors 'none'",
    })
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file))
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x')
      const path = url.pathname.replace(/^.*\/api\//, '/api/')
      if (!path.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
        serveFile(req, res, url)
        return
      }
      const who = whoIs(req)
      if (path === '/api/me' && req.method === 'GET') { send(res, 200, { user: who, gateway: gw.name, version: VERSION, mode: 'server', open: !!o.open }); return }
      // every change must come from our own page: a custom header cannot be sent cross-site without permission
      if (req.method !== 'POST' || req.headers['x-firstscan'] !== '1') { send(res, 400, { ok: false, error: 'Bad request' }); return }
      const body = await readBody(req)
      if (path === '/api/login') {
        const ip = req.socket.remoteAddress ?? '?'
        const f = failures.get(ip)
        if (f && f.n >= 8 && f.until > Date.now()) { send(res, 429, { ok: false, error: 'Too many wrong passwords. Wait ten minutes and try again.' }); return }
        const user = users.find(u => u.name === String(body.name ?? ''))
        const given = Buffer.from(hashPassword(String(body.password ?? ''), user?.salt ?? 'x'.repeat(32)), 'hex')
        const ok = !!user && timingSafeEqual(given, Buffer.from(user.hash, 'hex'))
        if (!ok) {
          failures.set(ip, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 600_000 })
          gw.log(String(body.name ?? '?').slice(0, 40), 'sign-in failed', `from ${ip}`, Date.now())
          setTimeout(() => send(res, 401, { ok: false, error: 'Wrong name or password' }), 400)
          return
        }
        failures.delete(ip)
        const token = randomBytes(32).toString('base64url')
        sessions.set(token, { name: user!.name, role: user!.role, expires: Date.now() + SESSION_MS })
        gw.log(user!.name, 'sign-in', `from ${ip}`, Date.now())
        send(res, 200, { ok: true, result: { name: user!.name, role: user!.role } }, { 'Set-Cookie': `fs_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` })
        return
      }
      if (path === '/api/logout') {
        const token = cookieOf(req)
        if (token) sessions.delete(token)
        send(res, 200, { ok: true }, { 'Set-Cookie': 'fs_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' })
        return
      }
      if (path !== '/api/rpc') { send(res, 404, { ok: false, error: 'Not found' }); return }
      if (!who) { send(res, 401, { ok: false, error: 'Sign in first' }); return }
      const method = String(body.method ?? ''), args = body.args ?? {}
      try {
        let result: unknown
        if (method === 'users' || method === 'setUser' || method === 'removeUser') {
          if (who.role !== 'admin') throw new Error(`You are signed in as ${who.role}. This needs the admin role.`)
          if (method === 'setUser') {
            const name = String(args.name ?? '').trim()
            if (!/^[A-Za-z0-9._-]{2,40}$/.test(name)) throw new Error('A name is 2 to 40 letters, digits, dots, dashes or underscores')
            if (!['viewer', 'operator', 'admin'].includes(args.role)) throw new Error('Unknown role')
            if (name === who.name && args.role !== 'admin') throw new Error('You cannot take the admin role away from yourself')
            setUser(name, args.role, args.password ? String(args.password) : undefined)
            gw.log(who.name, 'user', `set ${name} as ${args.role}`, Date.now())
          } else if (method === 'removeUser') {
            if (args.name === who.name) throw new Error('You cannot remove your own account')
            users = users.filter(u => u.name !== args.name)
            saveUsers()
            for (const [t, s] of sessions) if (s.name === args.name) sessions.delete(t)
            gw.log(who.name, 'user', `removed ${args.name}`, Date.now())
          }
          result = users.map(u => ({ name: u.name, role: u.role }))
        } else if (method === 'password') {
          const user = users.find(u => u.name === who.name)
          if (!user) throw new Error('Guests have no password')
          if (!timingSafeEqual(Buffer.from(hashPassword(String(args.old ?? ''), user.salt), 'hex'), Buffer.from(user.hash, 'hex'))) throw new Error('The current password is wrong')
          setUser(user.name, user.role, String(args.new ?? ''))
          gw.log(who.name, 'user', 'changed own password', Date.now())
          result = true
        } else result = call(gw, who, method, args, Date.now())
        send(res, 200, { ok: true, result })
      } catch (e) {
        send(res, 200, { ok: false, error: (e as Error).message })
      }
    } catch (e) {
      if (!res.headersSent) send(res, 400, { ok: false, error: (e as Error).message })
    }
  })

  // ── live updates ──
  const wss = new WebSocketServer({ noServer: true })
  const clients = new Set<WebSocket>()
  server.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin
    const sameSite = !origin || (() => { try { return new URL(origin).host === req.headers.host } catch { return false } })()
    if (!sameSite || !whoIs(req) || !/\/ws$/.test(new URL(req.url ?? '/', 'http://x').pathname)) { socket.destroy(); return }
    wss.handleUpgrade(req, socket, head, ws => {
      clients.add(ws)
      ws.on('close', () => clients.delete(ws))
      ws.on('error', () => clients.delete(ws))
    })
  })
  let pending: Update = { values: {}, alarms: false, devices: false }
  gw.onUpdate(u => { Object.assign(pending.values, u.values); pending.alarms ||= u.alarms; pending.devices ||= u.devices; if (u.tags) pending.tags = true })
  const tickTimer = setInterval(() => { try { gw.tick(Date.now()) } catch (e) { log(`Gateway error: ${(e as Error).message}`) } }, 100)
  const pushTimer = setInterval(() => {
    if (!clients.size) { pending = { values: {}, alarms: false, devices: false }; return }
    if (!Object.keys(pending.values).length && !pending.alarms && !pending.devices && !pending.tags) return
    const text = JSON.stringify(pending)
    pending = { values: {}, alarms: false, devices: false }
    for (const ws of clients) if (ws.readyState === 1 && ws.bufferedAmount < 4_000_000) ws.send(text)
  }, 250)
  const saveTimer = setInterval(saveState, 30_000)
  const sweep = setInterval(() => { const now = Date.now(); for (const [t, s] of sessions) if (s.expires < now) sessions.delete(t) }, 60_000)

  const host = o.host ?? '127.0.0.1'
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(o.port ?? 8088, host, () => ok()) })
  const port = (server.address() as any).port as number
  return {
    port, host, firstPassword,
    close: () => new Promise<void>(ok => {
      for (const t of [tickTimer, pushTimer, saveTimer, sweep]) clearInterval(t)
      saveState()
      for (const ws of clients) ws.terminate()
      wss.close()
      server.close(() => ok())
      server.closeAllConnections?.()
    }),
  }
}
