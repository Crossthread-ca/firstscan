// The server behind `firstscan ide`: it shows the editor and lets it read and write one folder.
//
// It writes files, so it is careful about who asks. It listens on this computer only. A page needs the
// key from the address that was printed at the start; it is swapped for a cookie other sites cannot send.
// The Host header is checked (against DNS rebinding), and so are Origin and a header of our own (against
// other pages in the same browser). Paths cannot leave the folder, not through links either.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { loadProjects } from '../cli/main'
import { badPath, ChangedOnDisk, decode, dirOf, filesOf, SKIP_DIR, SOURCE, type DiskFile, type Snapshot } from './disk'

const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 32)

/** Reading and writing the folder. Kept apart from the server, so it can be tested on its own. */
export class Folder {
  root: string
  private seen = new Map<string, { stamp: string; version: string }>()
  constructor(root: string) { this.root = realpathSync(resolve(root)) }

  /** Source files and projects in the folder, paths with forward slashes. Links to folders are not followed. */
  list(): string[] {
    const out: string[] = []
    const walk = (dir: string, prefix: string, depth: number) => {
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (out.length > 20000) return
        if (e.isDirectory()) { if (depth < 16 && !e.name.startsWith('.') && !SKIP_DIR.test(e.name)) walk(join(dir, e.name), prefix + e.name + '/', depth + 1) }
        else if (e.isFile() && (SOURCE.test(e.name) || /\.plcproj$/i.test(e.name))) out.push(prefix + e.name)
      }
    }
    walk(this.root, '', 0)
    return out
  }
  projects() { return this.list().filter(p => /\.plcproj$/i.test(p)) }

  /** The real place of a path, or an error when it would be outside the folder. */
  private place(path: string): string {
    const bad = badPath(path)
    if (bad) throw new Error(bad)
    const full = join(this.root, ...path.split('/'))
    // the deepest folder that is there already must really be inside, whatever links lead to it
    let up = dirname(full)
    while (!existsSync(up)) up = dirname(up)
    const real = realpathSync(up)
    if (real !== this.root && !real.startsWith(this.root + sep)) throw new Error('The path has to be inside the opened folder')
    try { if (!lstatSync(full).isFile()) throw new Error(`${path} is not an ordinary file, so it is left alone`) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    return full
  }
  readFile(path: string): DiskFile | null {
    const full = this.place(path)
    let bytes: Buffer, st
    try { st = statSync(full); bytes = readFileSync(full) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
    const version = hash(bytes)
    this.seen.set(path, { stamp: st.mtimeMs + ':' + st.size, version })
    return decode(path, bytes, version)
  }
  versions(project: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const p of filesOf(project, this.list())) {
      try {
        const st = statSync(join(this.root, p)), known = this.seen.get(p)
        const v = known && known.stamp === st.mtimeMs + ':' + st.size ? known.version : this.readFile(p)?.version
        if (v) out[p] = v
      } catch { /* gone between the two looks */ }
    }
    return out
  }
  read(project: string): Snapshot {
    const all = this.list()
    if (project && !all.includes(project)) throw new Error(`There is no ${project} in this folder any more`)
    const files = filesOf(project, all).map(p => this.readFile(p)).filter((f): f is DiskFile => !!f)
    const out: Snapshot = { project, files, extra: [], notes: [] }
    if (project) {
      const home = join(this.root, dirOf(project))
      const p = loadProjects(home).find(x => resolve(x.root) === resolve(home) && x.name.toLowerCase() === basename(project).replace(/\.plcproj$/i, '').toLowerCase())
      if (p) {
        out.extra = p.files.filter(f => f.library || f.readOnly).map(f => ({ name: f.name, text: f.text, path: f.path, library: f.library, readOnly: true }))
        out.namespace = p.namespace
        // importing the files again on the page gives their own notes; these are about what was added
        out.notes = p.notes.filter(n => /TC_EVENTS|I\/O configuration/.test(n))
        if (p.missing.length) out.notes.push(`Libraries FirstScan has no version of and found no project for: ${p.missing.join(', ')}.`)
      }
    }
    return out
  }
  write(path: string, text: string, expected: string | null): string {
    const full = this.place(path)
    const now = this.readFile(path)
    if ((now?.version ?? null) !== expected) throw new ChangedOnDisk(path, now)
    if (now?.locked) throw new Error(now.locked)
    mkdirSync(dirname(full), { recursive: true })
    const tmp = join(dirname(full), `.${basename(full)}.${randomBytes(4).toString('hex')}.tmp`)
    try {
      writeFileSync(tmp, text, { flag: 'wx', mode: now ? statSync(full).mode : 0o644 })
      if (now) renameSync(tmp, full)
      // a new file must not take the place of one that appeared just now
      else { try { linkSync(tmp, full) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new ChangedOnDisk(path, this.readFile(path)); renameSync(tmp, full) } }
    } finally { try { unlinkSync(tmp) } catch { /* it was moved into place */ } }
    return this.readFile(path)!.version
  }
  remove(path: string, expected: string) {
    const full = this.place(path)
    const now = this.readFile(path)
    if (!now) return
    if (now.version !== expected) throw new ChangedOnDisk(path, now)
    unlinkSync(full)
    this.seen.delete(path)
  }
}

export interface IdeOptions { folder: string; uiDir: string; port?: number }
export interface RunningIde { port: number; url: string; close(): Promise<void> }

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon',
}
const same = (a: string, b: string) => { const x = createHash('sha256').update(a).digest(), y = createHash('sha256').update(b).digest(); return timingSafeEqual(x, y) }

export async function startIde(o: IdeOptions): Promise<RunningIde> {
  const folder = new Folder(o.folder)
  const key = randomBytes(24).toString('base64url'), session = randomBytes(32).toString('base64url')
  const uiRoot = resolve(o.uiDir)
  let port = 0
  const cookieName = () => `firstscan_ide_${port}`   // cookies do not tell ports apart
  const signedIn = (req: IncomingMessage) => (req.headers.cookie ?? '').split(/;\s*/).some(c => { const i = c.indexOf('='); return c.slice(0, i) === cookieName() && same(c.slice(i + 1), session) })
  const ownHost = (h: string | undefined) => h === `127.0.0.1:${port}` || h === `localhost:${port}`

  const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(body)) }
  const readBody = (req: IncomingMessage) => new Promise<any>((ok, fail) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => { size += c.length; if (size > 32_000_000) { fail(new Error('Request too large')); req.destroy() } else chunks.push(c) })
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { fail(new Error('The request is not valid JSON')) } })
    req.on('error', fail)
  })
  const str = (v: unknown, what: string) => { if (typeof v !== 'string') throw new Error(`${what} is missing`); return v }

  const page = (res: ServerResponse, code: number, text: string) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(text) }

  const server = createServer(async (req, res) => {
    try {
      if (!ownHost(req.headers.host)) { page(res, 403, 'Wrong address'); return }
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname === '/api/ide') {
        const origin = req.headers.origin
        if (req.method !== 'POST' || req.headers['x-firstscan'] !== '1' || (origin && !ownHost(origin.replace(/^http:\/\//, '')))) { json(res, 400, { ok: false, error: 'Bad request' }); return }
        if (!signedIn(req)) { json(res, 401, { ok: false, error: 'Open the address that firstscan ide printed, with its key' }); return }
        const { method, args = {} } = await readBody(req)
        try {
          let result: unknown = null
          if (method === 'hello') result = { name: basename(folder.root) || folder.root, id: 'ide:' + folder.root }
          else if (method === 'projects') result = folder.projects()
          else if (method === 'read') result = folder.read(str(args.project, 'The project'))
          else if (method === 'readFile') result = folder.readFile(str(args.path, 'The path'))
          else if (method === 'versions') result = folder.versions(str(args.project, 'The project'))
          else if (method === 'write') result = folder.write(str(args.path, 'The path'), str(args.text, 'The text'), args.expected === null ? null : str(args.expected, 'The version'))
          else if (method === 'remove') folder.remove(str(args.path, 'The path'), str(args.expected, 'The version'))
          else throw new Error('Unknown request')
          json(res, 200, { ok: true, result })
        } catch (e) {
          json(res, 200, { ok: false, error: (e as Error).message, changed: e instanceof ChangedOnDisk ? { path: e.path, now: e.now } : undefined })
        }
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
      const given = url.searchParams.get('key')
      if (given !== null) {
        if (!same(given, key)) { page(res, 403, 'This key is not valid any more. Use the address that firstscan ide printed.'); return }
        res.writeHead(302, { Location: '/', 'Set-Cookie': `${cookieName()}=${session}; HttpOnly; SameSite=Strict; Path=/`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end()
        return
      }
      if (!signedIn(req)) { page(res, 403, 'Open the address that firstscan ide printed, with its key.'); return }
      let rel = decodeURIComponent(url.pathname)
      if (rel.endsWith('/')) rel += 'index.html'
      const file = normalize(join(uiRoot, rel))
      if (!file.startsWith(uiRoot + sep) || !existsSync(file) || !statSync(file).isFile()) { page(res, 404, 'Not found'); return }
      const html = extname(file) === '.html'
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      })
      // the page finds out from this mark that there is a folder behind it
      const body = html ? readFileSync(file, 'utf8').replace('<head>', '<head>\n<meta name="firstscan-ide" content="1">') : readFileSync(file)
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch (e) {
      if (!res.headersSent) json(res, 400, { ok: false, error: (e as Error).message })
    }
  })
  const listen = (p: number) => new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(p, '127.0.0.1', () => { server.off('error', fail); ok() }) })
  try { await listen(o.port ?? 5199) } catch (e) {
    // the usual port is taken, by another project most likely: any free one will do
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE' && o.port === undefined) await listen(0)
    else throw e
  }
  port = (server.address() as { port: number }).port
  return {
    port, url: `http://127.0.0.1:${port}/?key=${key}`,
    close: () => new Promise<void>(ok => { server.close(() => ok()); server.closeAllConnections?.() }),
  }
}
