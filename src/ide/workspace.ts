// The project that is open from a folder: what is on disk, what was changed and not saved yet, and how
// the two come together again.

import { importFiles, type ProjectFile } from '../engine/loader'
import { newProjectFiles, newTcFile, plcprojAdd, plcprojRemove, plcprojRename, SaveError, saveTcFile } from '../engine/tcsave'
import { importTcFile, plcprojFiles } from '../engine/tcxml'
import { ChangedOnDisk, dirOf, type Disk, type DiskFile, type Snapshot } from './disk'

/** A file of the project: what is on disk, and the text of it the editor started from. */
export interface Unit {
  name: string
  disk: DiskFile
  text: string
  /** Set while the file was changed on disk under unsaved edits: what is on disk now, or null when it is gone. */
  conflict?: { now: DiskFile | null }
}
export interface Draft { base: string; text: string }
export interface Drafts { load(): Record<string, Draft>; save(d: Record<string, Draft>): void }

export interface Refresh {
  /** Names of files whose text changed on disk and was taken over. */
  reloaded: string[]
  /** Names of files changed on disk while they had unsaved edits. */
  conflicts: string[]
  /** Files were added, removed or renamed, or the project file changed. */
  structure: boolean
}

const isTc = (path: string) => /\.Tc\w+$/i.test(path)
const plain = (raw: string) => raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
const declaresName = /\b(PROGRAM|FUNCTION_BLOCK|FUNCTION|INTERFACE|TYPE)(\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL)\s+)*)([A-Za-z_]\w*)/i

export class Workspace {
  /** All files of the project, in the order they are compiled. The same objects the editor changes. */
  files: ProjectFile[] = []
  units = new Map<string, Unit>()
  notes: string[] = []
  namespace?: string
  /** The .plcproj as it is on disk. */
  proj: DiskFile | null = null

  private constructor(public disk: Disk, public project: string, private drafts: Drafts) {}

  static async open(disk: Disk, project: string, drafts: Drafts): Promise<Workspace> {
    const w = new Workspace(disk, project, drafts)
    w.take(await disk.read(project))
    const kept = drafts.load()
    for (const u of w.units.values()) {
      const d = kept[u.disk.path]
      if (!d || d.text === u.text) continue
      w.file(u.name)!.text = d.text
      if (d.base !== u.disk.version) u.conflict = { now: u.disk }
    }
    return w
  }

  /** Name of the project, for the title. */
  get title() { return this.project ? this.project.replace(/^.*\//, '').replace(/\.plcproj$/i, '') : this.disk.name }
  /** The folder of the .plcproj, relative to the opened one. */
  get dir() { return dirOf(this.project) }
  /** A path as the .plcproj has it. */
  inProject(path: string) { return this.dir && path.startsWith(this.dir + '/') ? path.slice(this.dir.length + 1) : path }
  file(name: string) { return this.files.find(f => f.name === name && !f.library) }
  unitAt(path: string) { return [...this.units.values()].find(u => u.disk.path === path) }
  dirty(name: string) { const u = this.units.get(name), f = this.file(name); return !!u && !!f && (f.text !== u.text || !!u.conflict) }
  dirtyNames() { return [...this.units.keys()].filter(n => this.dirty(n)) }

  private take(s: Snapshot) {
    this.proj = s.files.find(f => /\.plcproj$/i.test(f.path)) ?? null
    const r = importFiles(s.files.map(f => ({ path: f.path, text: f.text })))
    const byPath = new Map(s.files.map(f => [f.path, f]))
    this.files = []
    this.units.clear()
    for (const f of r.files) {
      const disk = byPath.get(f.path!)!
      this.files.push({ ...f, readOnly: !!disk.locked })
      this.units.set(f.name, { name: f.name, disk, text: f.text })
    }
    this.files.push(...s.extra)
    this.notes = [...s.notes, ...r.notes]
    this.namespace = s.namespace
  }

  /** Keep what is not saved yet in the browser, so that a closed tab loses nothing. */
  keepDrafts() {
    const d: Record<string, Draft> = {}
    for (const n of this.dirtyNames()) {
      const u = this.units.get(n)!, f = this.file(n)!
      // the version the edits were made on: with a conflict that is not the one on disk
      if (f.text !== u.text) d[u.disk.path] = { base: u.conflict ? '' : u.disk.version, text: f.text }
    }
    this.drafts.save(d)
  }

  /** The contents the file would get. Throws a SaveError when the text does not fit in a TwinCAT file. */
  private contents(u: Unit, text: string): string {
    if (isTc(u.disk.path)) return saveTcFile(u.disk.text, text)
    const raw = u.disk.text
    return (raw.startsWith('\uFEFF') ? '\uFEFF' : '') + (raw.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text)
  }

  /** Save one file. Throws SaveError (the text does not fit) or ChangedOnDisk (which marks the conflict). */
  async save(name: string): Promise<boolean> {
    const u = this.units.get(name), f = this.file(name)
    if (!u || !f) return false
    if (u.disk.locked) throw new SaveError(u.disk.locked)
    if (u.conflict) throw new ChangedOnDisk(u.disk.path, u.conflict.now)
    if (f.text === u.text) return false
    const text = f.text   // it may be edited further while it is being written
    const raw = this.contents(u, text)
    try {
      const version = await this.disk.write(u.disk.path, raw, u.disk.version)
      u.disk = { ...u.disk, text: raw, version }
      u.text = text
      f.parts = this.partsOf(u.disk)
    } catch (e) {
      if (e instanceof ChangedOnDisk) u.conflict = { now: e.now }
      throw e
    } finally { this.keepDrafts() }
    return true
  }
  private partsOf(d: DiskFile) { if (!isTc(d.path)) return undefined; const u = importTcFile(d.text); return 'error' in u ? undefined : u.parts }
  private textOf(d: DiskFile): string | null { if (!isTc(d.path)) return plain(d.text); const u = importTcFile(d.text); return 'error' in u ? null : u.text }

  /** End a conflict: go on with my text (it is saved over the other one next time) or with the one on disk. */
  settle(name: string, keep: 'mine' | 'disk') {
    const u = this.units.get(name), f = this.file(name)
    if (!u?.conflict || !f) return
    const now = u.conflict.now
    u.conflict = undefined
    if (now) {
      const text = this.textOf(now)
      if (text !== null) { u.disk = now; u.text = text; if (keep === 'disk') f.text = text }
    }
    this.keepDrafts()
  }
  /** A file that is gone from disk while it had edits: write it again. */
  async restore(name: string) {
    const u = this.units.get(name)!, f = this.file(name)!
    const raw = this.contents(u, f.text)
    u.disk = { ...u.disk, text: raw, version: await this.disk.write(u.disk.path, raw, null) }
    u.text = f.text
    u.conflict = undefined
    this.keepDrafts()
  }

  /** Look at the disk again and take over what changed there. Unsaved edits are never overwritten. */
  async refresh(): Promise<Refresh | null> {
    const before = new Map([...this.units.values()].map(u => [u, u.disk.version]))
    const projBefore = this.proj?.version
    const now = await this.disk.versions(this.project)
    // something was saved from here while the disk was being looked at: what was read is out of date
    if ([...before].some(([u, v]) => u.disk.version !== v) || this.proj?.version !== projBefore) return null
    const out: Refresh = { reloaded: [], conflicts: [], structure: false }
    const known = new Set([...before.keys()].map(u => u.disk.path))
    const built = this.proj ? new Set(plcprojFiles(this.proj.text).map(p => p.toLowerCase())) : null
    const appeared = Object.keys(now).some(p => !known.has(p) && !/\.plcproj$/i.test(p) && (!built || !isTc(p) || built.has(this.inProject(p).toLowerCase())) && !this.ignored.has(p + now[p]))
    if (appeared || (this.proj && now[this.proj.path] !== this.proj.version)) {
      await this.reload(out)
      for (const p of Object.keys(now)) if (!this.unitAt(p)) this.ignored.add(p + now[p])   // it is not a file of the project: do not look again
      return out
    }
    for (const [u, version] of before) {
      const v = now[u.disk.path]
      if (v === version) continue
      if (u.conflict && (u.conflict.now?.version ?? undefined) === v) continue
      const d = v === undefined ? null : await this.disk.readFile(u.disk.path)
      if (u.disk.version !== version) continue
      const f = this.file(u.name)!
      if (f.text !== u.text) { u.conflict = { now: d }; out.conflicts.push(u.name); continue }
      const text = d && this.textOf(d)
      if (!d || text === null) { await this.reload(out); return out }
      u.disk = d; u.text = text!; f.text = text!; f.parts = this.partsOf(d)
      out.reloaded.push(u.name)
    }
    return out
  }
  private ignored = new Set<string>()

  /** Read everything again; edits that were not saved are put back on top. */
  private async reload(out: Refresh) {
    const mine = this.dirtyNames().map(n => ({ unit: this.units.get(n)!, text: this.file(n)!.text }))
    const old = new Map([...this.units.values()].map(u => [u.disk.path, u.disk.version]))
    this.take(await this.disk.read(this.project))
    out.structure = true
    for (const u of this.units.values()) if (old.has(u.disk.path) && old.get(u.disk.path) !== u.disk.version) out.reloaded.push(u.name)
    for (const m of mine) {
      const u = this.unitAt(m.unit.disk.path)
      if (u) {
        this.file(u.name)!.text = m.text
        if (u.disk.version !== m.unit.disk.version && m.text !== u.text) { u.conflict = { now: u.disk }; out.conflicts.push(u.name) }
      } else {
        // gone from the project, but there is unsaved work in it
        const name = m.unit.name
        if (this.units.has(name)) continue
        this.files.push({ name, text: m.text, path: m.unit.disk.path })
        this.units.set(name, { ...m.unit, conflict: { now: null } })
        out.conflicts.push(name)
      }
    }
  }

  private async writeProj(change: (xml: string) => string) {
    if (!this.proj) return
    const next = change(this.proj.text)
    if (next === this.proj.text) return
    this.proj = { ...this.proj, text: next, version: await this.disk.write(this.proj.path, next, this.proj.version) }
  }

  /** Make a new file on disk and list it in the project. Gives its name. */
  async create(name: string, text: string, folder?: string): Promise<string> {
    const dir = this.dir ? this.dir + '/' : ''
    let path: string, raw: string
    if (this.proj || ![...this.units.values()].some(u => !isTc(u.disk.path))) {
      const n = newTcFile(name, text)
      if (n.name.toLowerCase() !== name.toLowerCase()) throw new SaveError(`The code declares ${n.name}, not ${name}`)
      path = `${dir}${folder ?? this.homeOf(n.folder)}/${n.name}.${n.ext}`.replace(/\/{2,}/g, '/').replace(/^\//, '')
      raw = '\uFEFF' + n.xml
    } else { path = `${dir}${folder ? folder + '/' : ''}${name}.st`; raw = text }
    const version = await this.disk.write(path, raw, null)
    try { await this.writeProj(xml => plcprojAdd(xml, this.inProject(path))) } catch (e) {
      await this.disk.remove(path, version).catch(() => {})
      throw e
    }
    const disk: DiskFile = { path, text: raw, version }
    const at = this.files.findIndex(f => f.library || f.readOnly && !this.units.has(f.name))
    const f: ProjectFile = { name, text: this.textOf(disk) ?? text, path, parts: this.partsOf(disk) }
    this.files.splice(at < 0 ? this.files.length : at, 0, f)
    this.units.set(name, { name, disk, text: f.text })
    return name
  }
  /** Where a new object goes: the folder most objects of its kind are in, or the usual one. */
  private homeOf(usual: string): string {
    const ext: Record<string, RegExp> = { POUs: /\.TcPOU$/i, DUTs: /\.TcDUT$/i, GVLs: /\.TcGVL$/i, ITFs: /\.TcIO$/i }
    const top = [...this.units.values()].map(u => this.inProject(u.disk.path)).filter(p => ext[usual]?.test(p)).map(p => (p.includes('/') ? p.split('/')[0] : ''))
    return top.includes(usual) || !top.length ? usual : top.sort((a, b) => top.filter(x => x === b).length - top.filter(x => x === a).length)[0]
  }

  /** Give a file another name: in its declaration, on disk and in the project. */
  async rename(name: string, to: string) {
    const u = this.units.get(name), f = this.file(name)
    if (!u || !f) return
    if (u.disk.locked) throw new SaveError(u.disk.locked)
    if (u.conflict) throw new ChangedOnDisk(u.disk.path, u.conflict.now)
    const text = f.text.replace(declaresName, (all, kw: string, mid: string, n: string) => (n.toLowerCase() === name.toLowerCase() ? kw + mid + to : all))
    let raw = this.contents(u, text)
    // a list of global variables has its name in the file only
    if (/\.TcGVL$/i.test(u.disk.path)) raw = raw.replace(/(<GVL\s[^>]*?Name=")[^"]*"/, (_, a: string) => `${a}${to}"`)
    const path = u.disk.path.replace(/[^/]*(\.\w+)$/, (_, ext: string) => to + ext)
    if (path.toLowerCase() === u.disk.path.toLowerCase()) {
      // only the case differs: on Windows and macOS that is the same file, so it keeps its file name
      const version = await this.disk.write(u.disk.path, raw, u.disk.version)
      u.disk = { ...u.disk, text: raw, version }
    } else {
      const old = u.disk
      const version = await this.disk.write(path, raw, null)
      try { await this.writeProj(xml => plcprojRename(xml, this.inProject(old.path), this.inProject(path))) } catch (e) {
        await this.disk.remove(path, version).catch(() => {})
        throw e
      }
      u.disk = { ...old, path, text: raw, version }
      await this.disk.remove(old.path, old.version)
    }
    u.name = to; u.text = text
    f.name = to; f.text = text; f.path = u.disk.path; f.parts = this.partsOf(u.disk)
    this.units = new Map([...this.units.values()].map(x => [x.name, x]))
    this.keepDrafts()
  }

  /** Delete a file from disk and from the project. */
  async remove(name: string) {
    const u = this.units.get(name)
    if (!u) return
    await this.writeProj(xml => plcprojRemove(xml, this.inProject(u.disk.path)))
    if (!u.conflict || u.conflict.now) await this.disk.remove(u.disk.path, u.conflict?.now?.version ?? u.disk.version)
    this.units.delete(name)
    this.files = this.files.filter(f => f.name !== name || !!f.library)
    this.keepDrafts()
  }

  /** Put a new, empty PLC project into a folder. Gives the path of its .plcproj. */
  static async createProject(disk: Disk, name: string): Promise<string> {
    const files = newProjectFiles(name).map(f => ({ ...f, path: `${name}/${f.path}` }))
    // the project file last: a half-made project is not one
    for (const f of [...files.slice(1), files[0]]) await disk.write(f.path, f.text, null)
    return files[0].path
  }
}
