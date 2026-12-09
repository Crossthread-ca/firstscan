// How the web interface talks to a gateway: over the network to a real one, or,
// when there is none (the demo page), to a gateway running inside this page.

import { call, VERSION, type Gateway, type Update, type Who } from '../core'
import { demoGateway } from '../demo'

export interface Me { user: Who | null; gateway: string; version: string; mode: 'server' | 'demo'; open?: boolean }
export interface Api {
  mode: 'server' | 'demo'
  me(): Promise<Me>
  login(name: string, password: string): Promise<Who>
  logout(): Promise<void>
  rpc<T = any>(method: string, args?: unknown): Promise<T>
  /** Live updates. `onLink` tells whether the connection is up. */
  subscribe(cb: (u: Update) => void, onLink: (up: boolean) => void): () => void
}

class RemoteApi implements Api {
  mode = 'server' as const
  private async post(path: string, body: unknown) {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FirstScan': '1' }, body: JSON.stringify(body), credentials: 'same-origin' })
    const json = await res.json().catch(() => ({ ok: false, error: `The gateway answered with status ${res.status}` }))
    if (res.status === 401 && path.endsWith('rpc')) throw Object.assign(new Error('Sign in first'), { signedOut: true })
    if (!json.ok) throw new Error(json.error ?? 'Request failed')
    return json.result
  }
  async me() { return (await fetch('api/me', { credentials: 'same-origin' })).json() as Promise<Me> }
  login(name: string, password: string) { return this.post('api/login', { name, password }) }
  async logout() { await this.post('api/logout', {}) }
  rpc(method: string, args: unknown = {}) { return this.post('api/rpc', { method, args }) }
  subscribe(cb: (u: Update) => void, onLink: (up: boolean) => void) {
    let ws: WebSocket | null = null
    let closed = false
    let retry = 500
    const open = () => {
      if (closed) return
      const url = new URL('ws', location.href)
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      ws = new WebSocket(url)
      ws.onopen = () => { retry = 500; onLink(true) }
      ws.onmessage = e => { try { cb(JSON.parse(e.data)) } catch { /* ignore a broken frame */ } }
      ws.onclose = () => { onLink(false); if (!closed) setTimeout(open, retry); retry = Math.min(8000, retry * 2) }
    }
    open()
    return () => { closed = true; ws?.close() }
  }
}

class LocalApi implements Api {
  mode = 'demo' as const
  private gw: Gateway
  private who: Who = { name: 'demo', role: 'admin' }
  constructor() {
    this.gw = demoGateway()
    // start with ten minutes of history, so trends are not empty on arrival
    const now = Date.now()
    for (let t = now - 600_000; t < now; t += 100) this.gw.tick(t)
    this.gw.journal = this.gw.journal.filter(e => e.t > now - 600_000)
  }
  async me(): Promise<Me> { return { user: this.who, gateway: this.gw.name, version: VERSION, mode: 'demo' } }
  async login() { return this.who }
  async logout() { /* nothing to sign out of */ }
  async rpc(method: string, args: unknown = {}) {
    if (['users', 'setUser', 'removeUser', 'password'].includes(method)) throw new Error('Accounts exist only on an installed gateway, not in this demo.')
    return call(this.gw, this.who, method, args, Date.now())
  }
  subscribe(cb: (u: Update) => void, onLink: (up: boolean) => void) {
    const off = this.gw.onUpdate(cb)
    const timer = setInterval(() => this.gw.tick(Date.now()), 100)
    onLink(true)
    return () => { off(); clearInterval(timer) }
  }
}

/** A real gateway answers on api/me; anything else means this page was opened on its own. */
export async function connect(): Promise<Api> {
  // the demo build is published as a plain page: there is no gateway to ask
  if (import.meta.env.MODE === 'demo') return new LocalApi()
  try {
    const res = await fetch('api/me', { credentials: 'same-origin' })
    if (res.ok && (res.headers.get('content-type') ?? '').includes('json')) {
      const me = await res.json()
      if (me?.mode === 'server') return new RemoteApi()
    }
  } catch { /* no gateway here */ }
  return new LocalApi()
}
