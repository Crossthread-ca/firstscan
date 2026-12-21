// A folder on disk, as the editor sees it. Two kinds: through `firstscan ide` (a small server on this
// computer) and through the browser's own access to a folder (Chrome and Edge).

import type { ProjectFile } from '../engine/loader'

/** A file exactly as it is on disk, byte order mark and line ends included. */
export interface DiskFile {
  path: string
  text: string
  /** Changes when the contents change. */
  version: string
  /** Set when it can be read but must not be written, with the reason. */
  locked?: string
}

export interface Snapshot {
  /** The .plcproj this was read for, or '' when the folder has none. */
  project: string
  files: DiskFile[]
  /** Files that are there for the compiler only: library projects, event classes, types of the I/O configuration. */
  extra: ProjectFile[]
  notes: string[]
  namespace?: string
}

/** Somebody else changed the file since it was read. */
export class ChangedOnDisk extends Error {
  constructor(public path: string, public now: DiskFile | null) { super(`${path} was changed on disk by something else`) }
}

export interface Disk {
  kind: 'server' | 'browser'
  /** Name of the folder. */
  name: string
  /** Tells folders apart, for unsaved work kept in the browser. */
  id: string
  /** The .plcproj files in the folder. */
  projects(): Promise<string[]>
  read(project: string): Promise<Snapshot>
  readFile(path: string): Promise<DiskFile | null>
  /** Path and version of every file of the project, to notice changes. */
  versions(project: string): Promise<Record<string, string>>
  /** Write a file. `expected` is the version it was read with, or null for a file that must not exist yet. */
  write(path: string, text: string, expected: string | null): Promise<string>
  remove(path: string, expected: string): Promise<void>
}

export const SOURCE = /\.(TcPOU|TcGVL|TcDUT|TcIO|st|exp)$/i
/** What the editor may write: sources, the project file and the task of a new project. */
export const WRITABLE = /\.(TcPOU|TcGVL|TcDUT|TcIO|TcTTO|st|exp|plcproj)$/i
export const SKIP_DIR = /^(\.git|node_modules|_Boot|_CompileInfo|_Libraries|dist|corpus)$/i

/** Why a path given to write to is not acceptable, or null. Slashes only, inside the folder, a file type of ours. */
export function badPath(path: string): string | null {
  if (!path || path.length > 400) return 'The path is empty or too long'
  if (/^[\\/]|^[A-Za-z]:|\\|\0/.test(path)) return 'The path has to be inside the opened folder'
  const parts = path.split('/')
  if (parts.some(p => !p || p === '.' || p === '..')) return 'The path has to be inside the opened folder'
  if (parts.slice(0, -1).some(p => p.startsWith('.') || SKIP_DIR.test(p))) return `Files are not written in ${parts.slice(0, -1).join('/')}`
  if (parts.some(p => /[<>:"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p))) return 'The name has characters Windows does not allow'
  if (!WRITABLE.test(path)) return 'FirstScan only writes TwinCAT sources, .st files and the .plcproj'
  return null
}

const NOT_UTF8 = 'This file is not UTF-8, so FirstScan would damage its special characters by saving it. TwinCAT saves it as UTF-8 when you open and save it there.'

export function decode(path: string, bytes: Uint8Array, version: string): DiskFile {
  try { return { path, version, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } } catch {
    return { path, version, text: new TextDecoder('windows-1252').decode(bytes), locked: NOT_UTF8 }
  }
}

const inFolder = (dir: string, path: string) => !dir || path.startsWith(dir + '/')
export const dirOf = (path: string) => path.replace(/\/?[^/]*$/, '')

/** The files a project is made of: everything under the folder of its .plcproj. Which of them are built, the .plcproj says. */
export function filesOf(project: string, all: string[]): string[] {
  if (!project) return all.filter(p => SOURCE.test(p))
  const dir = dirOf(project)
  return all.filter(p => p === project || (inFolder(dir, p) && SOURCE.test(p)))
}

// ───────── the browser's own folder access ─────────

type Dir = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]>; requestPermission?(o: object): Promise<string>; queryPermission?(o: object): Promise<string> }

export const canPickFolder = () => typeof (globalThis as any).showDirectoryPicker === 'function'

const hash = async (bytes: Uint8Array) => {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
  return Array.from(d.subarray(0, 16), b => b.toString(16).padStart(2, '0')).join('')
}

export class FolderDisk implements Disk {
  kind = 'browser' as const
  name: string
  id: string
  private seen = new Map<string, { stamp: string; version: string }>()
  constructor(private root: Dir) { this.name = root.name; this.id = 'folder:' + root.name }

  static async pick(): Promise<FolderDisk | null> {
    try {
      return new FolderDisk(await (globalThis as any).showDirectoryPicker({ id: 'firstscan', mode: 'readwrite' }))
    } catch (e) {
      if ((e as Error).name === 'AbortError') return null
      throw e
    }
  }

  /** Whether the folder may be read and written, asking if `ask` (only allowed right after a click). */
  async allowed(ask: boolean): Promise<boolean> {
    const mode = { mode: 'readwrite' }
    if ((await this.root.queryPermission?.(mode)) === 'granted') return true
    return ask && (await this.root.requestPermission?.(mode)) === 'granted'
  }
  get handle() { return this.root }

  private async list(): Promise<Map<string, FileSystemFileHandle>> {
    const out = new Map<string, FileSystemFileHandle>()
    const walk = async (dir: Dir, prefix: string, depth: number): Promise<void> => {
      const entries: [string, FileSystemHandle][] = []
      for await (const e of dir.entries()) entries.push(e)
      entries.sort((a, b) => (a[0] < b[0] ? -1 : 1))
      for (const [name, h] of entries) {
        if (out.size > 20000) return
        if (h.kind === 'directory') { if (depth < 16 && !name.startsWith('.') && !SKIP_DIR.test(name)) await walk(h as Dir, prefix + name + '/', depth + 1) }
        else if (SOURCE.test(name) || /\.plcproj$/i.test(name)) out.set(prefix + name, h as FileSystemFileHandle)
      }
    }
    await walk(this.root, '', 0)
    return out
  }

  private async fileHandle(path: string, create = false): Promise<FileSystemFileHandle> {
    const parts = path.split('/')
    let dir: FileSystemDirectoryHandle = this.root
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create })
    return dir.getFileHandle(parts[parts.length - 1], { create })
  }
  private async load(path: string, h: FileSystemFileHandle): Promise<DiskFile> {
    const f = await h.getFile()
    const bytes = new Uint8Array(await f.arrayBuffer())
    const version = await hash(bytes)
    this.seen.set(path, { stamp: f.lastModified + ':' + f.size, version })
    return decode(path, bytes, version)
  }

  async projects() { return [...(await this.list()).keys()].filter(p => /\.plcproj$/i.test(p)) }
  async read(project: string): Promise<Snapshot> {
    const all = await this.list()
    const files: DiskFile[] = []
    for (const p of filesOf(project, [...all.keys()])) files.push(await this.load(p, all.get(p)!))
    return { project, files, extra: [], notes: [] }
  }
  async readFile(path: string): Promise<DiskFile | null> {
    try { return await this.load(path, await this.fileHandle(path)) } catch (e) { if (/NotFound|TypeMismatch/.test((e as Error).name)) return null; throw e }
  }
  async versions(project: string) {
    const all = await this.list(), out: Record<string, string> = {}
    for (const p of filesOf(project, [...all.keys()])) {
      const f = await all.get(p)!.getFile()
      const known = this.seen.get(p)
      out[p] = known && known.stamp === f.lastModified + ':' + f.size ? known.version : (await this.load(p, all.get(p)!)).version
    }
    return out
  }
  async write(path: string, text: string, expected: string | null): Promise<string> {
    const bad = badPath(path)
    if (bad) throw new Error(bad)
    const now = await this.readFile(path)
    if ((now?.version ?? null) !== expected) throw new ChangedOnDisk(path, now)
    const h = await this.fileHandle(path, true)
    // written to a copy first; it takes the place of the file when it is closed
    const w = await h.createWritable()
    await w.write(new TextEncoder().encode(text) as BufferSource)
    await w.close()
    return (await this.load(path, h)).version
  }
  async remove(path: string, expected: string) {
    const bad = badPath(path)
    if (bad) throw new Error(bad)
    const now = await this.readFile(path)
    if (!now) return
    if (now.version !== expected) throw new ChangedOnDisk(path, now)
    const parts = path.split('/')
    let dir: FileSystemDirectoryHandle = this.root
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p)
    await dir.removeEntry(parts[parts.length - 1])
  }
}

// ───────── through `firstscan ide` ─────────

export class ServerDisk implements Disk {
  kind = 'server' as const
  constructor(public name: string, public id: string) {}
  static async connect(): Promise<ServerDisk> {
    const r = await rpc('hello', {})
    return new ServerDisk(r.name, r.id)
  }
  projects() { return rpc('projects', {}) }
  read(project: string) { return rpc('read', { project }) }
  readFile(path: string) { return rpc('readFile', { path }) }
  versions(project: string) { return rpc('versions', { project }) }
  write(path: string, text: string, expected: string | null) { return rpc('write', { path, text, expected }) }
  remove(path: string, expected: string) { return rpc('remove', { path, expected }) }
}

async function rpc(method: string, args: object): Promise<any> {
  let res: Response
  try {
    res = await fetch('api/ide', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FirstScan': '1' }, body: JSON.stringify({ method, args }) })
  } catch { throw new Error('FirstScan is not running any more. Start it again with: firstscan ide') }
  const r = await res.json().catch(() => ({ ok: false, error: `The answer could not be read (${res.status})` }))
  if (r.ok) return r.result
  if (r.changed) throw new ChangedOnDisk(r.changed.path, r.changed.now)
  throw new Error(r.error)
}

/** Whether this page was served by `firstscan ide`. */
export const servedByIde = () => !!document.querySelector('meta[name="firstscan-ide"]')

// ───────── remembering the last folder ─────────

const store = (mode: IDBTransactionMode) => new Promise<IDBObjectStore>((ok, fail) => {
  const open = indexedDB.open('firstscan', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('handles')
  open.onerror = () => fail(open.error)
  open.onsuccess = () => ok(open.result.transaction('handles', mode).objectStore('handles'))
})
const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error) })

export async function rememberFolder(d: FolderDisk | null) {
  try { const s = await store('readwrite'); if (d) await done(s.put(d.handle, 'folder')); else await done(s.delete('folder')) } catch { /* private window */ }
}
export async function lastFolder(): Promise<FolderDisk | null> {
  try { const h = await done((await store('readonly')).get('folder')); return h ? new FolderDisk(h) : null } catch { return null }
}
