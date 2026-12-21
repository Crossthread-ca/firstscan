import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SaveError } from '../src/engine/tcsave'
import { plcprojFiles } from '../src/engine/tcxml'
import { badPath, ChangedOnDisk, type Disk } from '../src/ide/disk'
import { Folder, startIde, type RunningIde } from '../src/ide/server'
import { Workspace, type Draft } from '../src/ide/workspace'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'firstscan-ide-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A folder on disk with the interface the page uses. */
const diskOf = (root: string): Disk => {
  const f = new Folder(root)
  return {
    kind: 'server', name: 'test', id: 'test',
    projects: async () => f.projects(), read: async p => f.read(p), readFile: async p => f.readFile(p), versions: async p => f.versions(p),
    write: async (p, t, e) => f.write(p, t, e), remove: async (p, e) => f.remove(p, e),
  }
}
const drafts = () => { let kept: Record<string, Draft> = {}; return { load: () => kept, save: (d: Record<string, Draft>) => { kept = d } } }
const at = (p: string) => join(dir, p)
const read = (p: string) => readFileSync(at(p), 'utf8')
async function project(d = drafts()) {
  const disk = diskOf(dir)
  const proj = (await disk.projects())[0] ?? await Workspace.createProject(disk, 'Line')
  return { disk, w: await Workspace.open(disk, proj, d) }
}
const edit = (w: Workspace, name: string, from: string, to: string) => { const f = w.file(name)!; expect(f.text).toContain(from); f.text = f.text.replace(from, () => to) }

describe('a project on disk', () => {
  it('is saved by changing only what was edited', async () => {
    const { w } = await project()
    const before = read('Line/POUs/MAIN.TcPOU')
    expect(w.title).toBe('Line')
    expect(w.dirtyNames()).toEqual([])
    edit(w, 'MAIN', 'nCycles + 1', 'nCycles + 2')
    expect(w.dirtyNames()).toEqual(['MAIN'])
    expect(await w.save('MAIN')).toBe(true)
    expect(w.dirtyNames()).toEqual([])
    expect(read('Line/POUs/MAIN.TcPOU')).toBe(before.replace('nCycles + 1', 'nCycles + 2'))
    expect(await w.save('MAIN')).toBe(false)
    // no temporary files are left behind
    expect(readdirSync(at('Line/POUs'))).toEqual(['MAIN.TcPOU'])
  })

  it('adds, renames and deletes files, and keeps the project file in step', async () => {
    const { w } = await project()
    await w.create('FB_Valve', 'FUNCTION_BLOCK FB_Valve\nVAR\nEND_VAR\nEND_FUNCTION_BLOCK\n')
    await w.create('E_State', 'TYPE E_State :\n(\n    Idle\n);\nEND_TYPE\n')
    await w.create('GVL', 'VAR_GLOBAL\n    n : INT;\nEND_VAR\n')
    const built = () => plcprojFiles(read('Line/Line.plcproj'))
    expect(built()).toEqual(['PlcTask.TcTTO', 'POUs/MAIN.TcPOU', 'POUs/FB_Valve.TcPOU', 'DUTs/E_State.TcDUT', 'GVLs/GVL.TcGVL'].filter(p => built().includes(p)))
    expect(built()).toContain('DUTs/E_State.TcDUT')
    await w.rename('FB_Valve', 'FB_Pump')
    expect(read('Line/POUs/FB_Pump.TcPOU')).toMatch(/<POU Name="FB_Pump"[\s\S]*FUNCTION_BLOCK FB_Pump/)
    expect(readdirSync(at('Line/POUs')).sort()).toEqual(['FB_Pump.TcPOU', 'MAIN.TcPOU'])
    expect(built()).toContain('POUs/FB_Pump.TcPOU')
    await w.rename('GVL', 'GVL_IO')
    expect(read('Line/GVLs/GVL_IO.TcGVL')).toContain('<GVL Name="GVL_IO"')
    await w.remove('FB_Pump')
    expect(built()).not.toContain('POUs/FB_Pump.TcPOU')
    expect(readdirSync(at('Line/POUs'))).toEqual(['MAIN.TcPOU'])
    // what is on disk now is a project that opens the same way
    expect((await project()).w.files.map(f => f.name).sort()).toEqual(['E_State', 'GVL_IO', 'MAIN'])
  })

  it('never writes over a file that exists', async () => {
    const { w } = await project()
    writeFileSync(at('Line/POUs/FB_New.TcPOU'), 'somebody else')
    await expect(w.create('FB_New', 'FUNCTION_BLOCK FB_New\nEND_FUNCTION_BLOCK\n')).rejects.toThrow(ChangedOnDisk)
    expect(read('Line/POUs/FB_New.TcPOU')).toBe('somebody else')
    expect(plcprojFiles(read('Line/Line.plcproj'))).not.toContain('POUs/FB_New.TcPOU')
  })

  it('takes over changes made by something else', async () => {
    const { w } = await project()
    expect(await w.refresh()).toEqual({ reloaded: [], conflicts: [], structure: false })
    writeFileSync(at('Line/POUs/MAIN.TcPOU'), read('Line/POUs/MAIN.TcPOU').replace('nCycles + 1', 'nCycles + 7'))
    expect((await w.refresh())!.reloaded).toEqual(['MAIN'])
    expect(w.file('MAIN')!.text).toContain('nCycles + 7')
    expect(w.dirtyNames()).toEqual([])
  })

  it('keeps unsaved edits when the file changes underneath, and lets the user choose', async () => {
    const outside = () => writeFileSync(at('Line/POUs/MAIN.TcPOU'), read('Line/POUs/MAIN.TcPOU').replace(/nCycles \+ \d+/, 'nCycles + 7'))
    for (const keep of ['mine', 'disk'] as const) {
      const { w } = await project()
      edit(w, 'MAIN', w.file('MAIN')!.text.match(/nCycles \+ \d+/)![0], keep === 'mine' ? 'nCycles + 3' : 'nCycles + 4')
      outside()
      writeFileSync(at('Line/POUs/MAIN.TcPOU'), read('Line/POUs/MAIN.TcPOU').replace('// counts up', `// ${keep}: counts up`))
      expect((await w.refresh())!.conflicts).toEqual(['MAIN'])
      await expect(w.save('MAIN')).rejects.toThrow(ChangedOnDisk)
      expect(read('Line/POUs/MAIN.TcPOU')).toContain('nCycles + 7')
      w.settle('MAIN', keep)
      await w.save('MAIN')
      expect(read('Line/POUs/MAIN.TcPOU')).toContain(keep === 'mine' ? 'nCycles + 3' : 'nCycles + 7')
    }
  })

  it('notices a change at the moment of saving, too', async () => {
    const { w } = await project()
    edit(w, 'MAIN', 'nCycles + 1', 'nCycles + 3')
    writeFileSync(at('Line/POUs/MAIN.TcPOU'), read('Line/POUs/MAIN.TcPOU').replace('nCycles + 1', 'nCycles + 7'))
    await expect(w.save('MAIN')).rejects.toThrow(ChangedOnDisk)
    expect(read('Line/POUs/MAIN.TcPOU')).toContain('nCycles + 7')
  })

  it('keeps work in a file that was deleted by something else', async () => {
    const { w } = await project()
    edit(w, 'MAIN', 'nCycles + 1', 'nCycles + 3')
    unlinkSync(at('Line/POUs/MAIN.TcPOU'))
    expect((await w.refresh())!.conflicts).toEqual(['MAIN'])
    await w.restore('MAIN')
    expect(read('Line/POUs/MAIN.TcPOU')).toContain('nCycles + 3')
  })

  it('sees files that were added to the project by something else', async () => {
    const { w } = await project()
    const other = (await project()).w
    edit(w, 'MAIN', 'nCycles + 1', 'nCycles + 3')
    await other.create('FB_Other', 'FUNCTION_BLOCK FB_Other\nEND_FUNCTION_BLOCK\n')
    const r = (await w.refresh())!
    expect(r.structure).toBe(true)
    expect(w.files.map(f => f.name)).toContain('FB_Other')
    expect(w.file('MAIN')!.text).toContain('nCycles + 3')
    expect(w.dirtyNames()).toEqual(['MAIN'])
    // a stray file that the project does not list is not one of its files, and is looked at once
    writeFileSync(at('Line/POUs/Stray.TcPOU'), read('Line/POUs/FB_Other.TcPOU'))
    expect(await w.refresh()).toEqual({ reloaded: [], conflicts: [], structure: false })
    expect(w.files.map(f => f.name)).not.toContain('Stray')
  })

  it('brings unsaved edits back after the page was closed', async () => {
    const d = drafts()
    const { w } = await project(d)
    edit(w, 'MAIN', 'nCycles + 1', 'nCycles + 3')
    w.keepDrafts()
    const again = (await project(d)).w
    expect(again.dirtyNames()).toEqual(['MAIN'])
    expect(again.units.get('MAIN')!.conflict).toBeUndefined()
    await again.save('MAIN')
    expect((await project(d)).w.dirtyNames()).toEqual([])
  })

  it('refuses text a TwinCAT file has no place for, and leaves the file alone', async () => {
    const { w } = await project()
    const before = read('Line/POUs/MAIN.TcPOU')
    edit(w, 'MAIN', 'END_PROGRAM', 'END_PROGRAM\nPROGRAM P2\nEND_PROGRAM')
    await expect(w.save('MAIN')).rejects.toThrow(SaveError)
    expect(read('Line/POUs/MAIN.TcPOU')).toBe(before)
    expect(w.dirtyNames()).toEqual(['MAIN'])
  })

  it('opens a folder of .st files, and one that is not UTF-8 only to read', async () => {
    writeFileSync(at('a.st'), '\uFEFFPROGRAM A\r\nEND_PROGRAM\r\n')
    writeFileSync(at('b.st'), Buffer.from('// \xe6\nPROGRAM B\nEND_PROGRAM\n', 'latin1'))
    const w = await Workspace.open(diskOf(dir), '', drafts())
    edit(w, 'a', 'PROGRAM A', 'PROGRAM A\n// new')
    await w.save('a')
    expect(read('a.st')).toBe('\uFEFFPROGRAM A\r\n// new\r\nEND_PROGRAM\r\n')
    expect(w.file('b')!.readOnly).toBe(true)
    expect(w.file('b')!.text).toContain('æ')
    w.file('b')!.text += '\n'
    await expect(w.save('b')).rejects.toThrow(/not UTF-8/)
    await w.create('c', 'PROGRAM C\nEND_PROGRAM\n')
    expect(read('c.st')).toBe('PROGRAM C\nEND_PROGRAM\n')
  })
})

describe('the folder', () => {
  it('cannot be left', () => {
    for (const p of ['../x.st', '/etc/x.st', 'a/../../x.st', 'C:/x.st', 'a\\..\\x.st', '.git/x.st', 'a/node_modules/x.st', 'x.sh', 'x', '', 'a//x.st', 'x.st/']) expect(badPath(p), p).not.toBeNull()
    for (const p of ['x.st', 'POUs/FB_A.TcPOU', 'My line/PLC 1/x.plcproj']) expect(badPath(p), p).toBeNull()
    const inside = at('inside'), outside = at('outside')
    mkdirSync(inside); mkdirSync(outside)
    writeFileSync(join(outside, 'secret.st'), 'secret')
    symlinkSync(outside, join(inside, 'link'))
    symlinkSync(join(outside, 'secret.st'), join(inside, 'file.st'))
    const f = new Folder(inside)
    expect(f.list()).toEqual([])
    expect(() => f.readFile('link/secret.st')).toThrow(/inside the opened folder/)
    expect(() => f.write('link/new.st', 'x', null)).toThrow(/inside the opened folder/)
    expect(() => f.readFile('file.st')).toThrow(/not an ordinary file/)
    expect(() => f.write('file.st', 'x', null)).toThrow(/not an ordinary file/)
    expect(readFileSync(join(outside, 'secret.st'), 'utf8')).toBe('secret')
  })
})

describe('the server', () => {
  let ide: RunningIde
  beforeEach(async () => {
    mkdirSync(at('ui')); writeFileSync(at('ui/index.html'), '<html><head></head></html>')
    mkdirSync(at('work')); writeFileSync(at('work/a.st'), 'PROGRAM A\nEND_PROGRAM\n')
    ide = await startIde({ folder: at('work'), uiDir: at('ui'), port: 0 })
  })
  afterEach(() => ide.close())
  const ask = (path: string, headers: Record<string, string> = {}, body?: object) => new Promise<{ status: number; headers: any; text: string }>((ok, fail) => {
    const r = request({ host: '127.0.0.1', port: ide.port, path, method: body ? 'POST' : 'GET', headers: { Host: `127.0.0.1:${ide.port}`, ...headers } }, res => {
      let text = ''
      res.on('data', c => { text += c }); res.on('end', () => ok({ status: res.statusCode!, headers: res.headers, text }))
    })
    r.on('error', fail)
    r.end(body ? JSON.stringify(body) : undefined)
  })
  const signIn = async () => (await ask(new URL(ide.url).pathname + new URL(ide.url).search)).headers['set-cookie'][0].split(';')[0] as string

  it('answers only to whoever has the key', async () => {
    expect((await ask('/')).status).toBe(403)
    expect((await ask('/?key=wrong')).status).toBe(403)
    const list = { method: 'read', args: { project: '' } }
    expect((await ask('/api/ide', { 'X-FirstScan': '1' }, list)).status).toBe(401)
    const cookie = await signIn()
    const home = await ask('/', { Cookie: cookie })
    expect(home.status).toBe(200)
    expect(home.text).toContain('name="firstscan-ide"')
    expect(JSON.parse((await ask('/api/ide', { Cookie: cookie, 'X-FirstScan': '1' }, list)).text).result.files[0].path).toBe('a.st')
  })

  it('refuses other pages in the same browser', async () => {
    const cookie = await signIn()
    const list = { method: 'projects' }
    expect((await ask('/api/ide', { Cookie: cookie }, list)).status).toBe(400)                                                  // no header of ours
    expect((await ask('/api/ide', { Cookie: cookie, 'X-FirstScan': '1', Origin: 'http://evil.test' }, list)).status).toBe(400)
    expect((await ask('/api/ide', { Cookie: cookie, 'X-FirstScan': '1', Host: `evil.test:${ide.port}` }, list)).status).toBe(403) // DNS rebinding
    expect((await ask('/api/ide', { Cookie: cookie, 'X-FirstScan': '1', Origin: `http://127.0.0.1:${ide.port}` }, list)).status).toBe(200)
  })

  it('writes, and says so when the file was changed by something else', async () => {
    const cookie = await signIn()
    const call = async (method: string, args: object) => JSON.parse((await ask('/api/ide', { Cookie: cookie, 'X-FirstScan': '1' }, { method, args })).text)
    const { version } = (await call('readFile', { path: 'a.st' })).result
    writeFileSync(at('work/a.st'), 'changed')
    const r = await call('write', { path: 'a.st', text: 'mine', expected: version })
    expect(r.ok).toBe(false)
    expect(r.changed.now.text).toBe('changed')
    expect((await call('write', { path: 'a.st', text: 'mine', expected: r.changed.now.version })).ok).toBe(true)
    expect(readFileSync(at('work/a.st'), 'utf8')).toBe('mine')
    expect((await call('write', { path: '../out.st', text: 'x', expected: null })).ok).toBe(false)
    expect((await ask('/../work/a.st', { Cookie: cookie })).status).toBe(404)
  })
})
