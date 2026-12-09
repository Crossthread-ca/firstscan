import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli } from '../src/cli/main'
import { EXAMPLES, exampleFiles } from '../src/examples'
import { exportTwinCat } from '../src/ui/project'
import { exportUnit } from '../src/engine/tcxml'

/** Write a TwinCAT PLC project: its objects and the .plcproj that lists them and the libraries it refers to. */
function project(top: string, name: string, units: Record<string, string>, refs: string[] = [], title = name): string {
  const dir = join(top, name)
  const listed: string[] = []
  for (const [unit, text] of Object.entries(units)) {
    for (const f of exportUnit(unit, text)) {
      mkdirSync(join(dir, f.path.split('/')[0]), { recursive: true })
      writeFileSync(join(dir, f.path), f.xml)
      listed.push(f.path.replace(/\//g, '\\'))
    }
  }
  writeFileSync(join(dir, `${name}.plcproj`), `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup>
    <Name>${name}</Name>
    <Title>${title}</Title>
    <DefaultNamespace>${title}</DefaultNamespace>
  </PropertyGroup>
  <ItemGroup>
${listed.map(f => `    <Compile Include="${f}">\n      <SubType>Code</SubType>\n    </Compile>`).join('\n')}
  </ItemGroup>
  <ItemGroup>
    <PlaceholderReference Include="Tc2_Standard">
      <DefaultResolution>Tc2_Standard, * (Beckhoff Automation GmbH)</DefaultResolution>
      <Namespace>Tc2_Standard</Namespace>
    </PlaceholderReference>
${refs.map(r => `    <PlaceholderReference Include="${r}">\n      <DefaultResolution>${r}, * (Somebody)</DefaultResolution>\n      <Namespace>${r}</Namespace>\n    </PlaceholderReference>`).join('\n')}
  </ItemGroup>
</Project>
`)
  return dir
}

/** A line with two conveyors: the application, a library of its own, and the library that one builds on. */
function workspace(edit: { core?: string; refs?: string[]; git?: boolean } = {}): string {
  const top = mkdtempSync(join(tmpdir(), 'firstscan-ws-'))
  if (edit.git !== false) mkdirSync(join(top, '.git'))
  project(join(top, 'libs'), 'Core', {
    FB_Timer2: `FUNCTION_BLOCK FB_Timer2\nVAR_INPUT bRun : BOOL; END_VAR\nVAR_OUTPUT nTicks : DINT; END_VAR\nIF bRun THEN nTicks := nTicks + Param.TICK; END_IF\nEND_FUNCTION_BLOCK`,
    Param: `VAR_GLOBAL CONSTANT\n  TICK : DINT := ${edit.core ?? '1'};\nEND_VAR`,
    MAIN: `PROGRAM MAIN\nVAR n : INT; END_VAR\nn := n + 1;\nEND_PROGRAM`,
  })
  project(join(top, 'libs'), 'ConveyorsPlc', {
    FB_Conveyor: `FUNCTION_BLOCK FB_Conveyor\nVAR_INPUT bStart : BOOL; END_VAR\nVAR_OUTPUT nRunTime : DINT; END_VAR\nVAR fbTimer : Core.FB_Timer2; END_VAR\nfbTimer(bRun := bStart);\nnRunTime := fbTimer.nTicks;\nEND_FUNCTION_BLOCK`,
    MAIN: `PROGRAM MAIN\nEND_PROGRAM`,
  }, ['Core'], 'Conveyors')
  project(top, 'App', {
    MAIN: `PROGRAM MAIN\nVAR a : Conveyors.FB_Conveyor; b : FB_Conveyor; nTotal : DINT; END_VAR\na(bStart := TRUE); b(bStart := a.nRunTime > 5);\nnTotal := a.nRunTime + b.nRunTime;\nEND_PROGRAM`,
  }, edit.refs ?? ['Conveyors'])
  return top
}

/** Write an example to a temporary folder as TwinCAT object files, the way a project keeps them. */
function sample(id: string, edit?: (path: string, xml: string) => string): string {
  const ex = EXAMPLES.find(e => e.id === id)!
  const dir = mkdtempSync(join(tmpdir(), 'firstscan-'))
  for (const f of exportTwinCat(exampleFiles(ex))) {
    mkdirSync(join(dir, f.path.split('/')[0]), { recursive: true })
    writeFileSync(join(dir, f.path), edit ? edit(f.path, f.xml) : f.xml)
  }
  return dir
}
function run(...argv: string[]) {
  const lines: string[] = []
  const code = cli(argv, { log: s => lines.push(s), color: false })
  return { code, text: lines.join('\n') }
}

describe('the firstscan command', () => {
  it('checks a clean TwinCAT project', () => {
    const r = run('check', sample('tank'))
    expect(r.code).toBe(0)
    expect(r.text).toMatch(/4 files, 0 errors, 0 warnings/)
  })

  it('names the object, the part and the line of an error, as TwinCAT does', () => {
    const dir = sample('pumps', (path, xml) => path.endsWith('FB_CountingPump.TcPOU') ? xml.replace('nStarts := nStarts + 1;', 'nStarts := nStart + 1;') : xml)
    const r = run('check', dir)
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/POUs\/FB_CountingPump\.TcPOU: FB_CountingPump\.Switch \(Impl\), line 2: error: Unknown name "nStart"\. Did you mean nStarts\?/)
    expect(r.text).toMatch(/1 error/)
  })

  it('runs a project and prints the values asked for', () => {
    const r = run('run', sample('blinker'), '--time', '5s', '--watch', 'MAIN.nBlinks,MAIN.tHalf')
    expect(r.code).toBe(0)
    expect(r.text).toMatch(/MAIN\.nBlinks\s+5/)
    expect(r.text).toMatch(/MAIN\.tHalf\s+T#500ms/)
    expect(r.text).toMatch(/500 cycles, 5\.000 s of PLC time/)
  })

  it('reports a fault with its place and exits with 1', () => {
    const r = run('run', sample('bugs'))
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/MAIN \(Impl\), line \d+: fault: This FOR loop never ends/)
  })

  it('runs TcUnit-style tests', () => {
    const ok = run('test', sample('tests'))
    expect(ok.text).toMatch(/✓ Clamp_KeepsValuesInRange  3 asserts/)
    expect(ok.text).toMatch(/2 tests: 2 passed, 0 failed/)
    expect(ok.code).toBe(0)
    const bad = run('test', sample('tests', (path, xml) => xml.replace('Expected := 10, Actual := F_Clamp(15, 0, 10)', 'Expected := 11, Actual := F_Clamp(15, 0, 10)')))
    expect(bad.code).toBe(1)
    expect(bad.text).toMatch(/✗ Clamp_KeepsValuesInRange\n\s+expected 11 but got 10\. above the range/)
    expect(bad.text).toMatch(/2 tests: 1 passed, 1 failed/)
  })

  it('gives JSON for build servers', () => {
    const r = run('test', sample('tests'), '--json')
    const j = JSON.parse(r.text)
    expect(j).toMatchObject({ errors: 0, tests: 2, failed: 0, unfinished: 0 })
    expect(j.suites[0].tests[0]).toMatchObject({ name: 'Clamp_KeepsValuesInRange', finished: true, failed: false })
  })

  it('explains itself on bad input', () => {
    expect(run().code).toBe(2)
    expect(run('check', '/no/such/folder').text).toMatch(/No such file or folder/)
    expect(run('frobnicate', '.').text).toMatch(/Unknown command/)
    expect(run('run', sample('blinker'), '--time', 'soon').text).toMatch(/not a duration/)
  })
})

describe('library projects next to the project', () => {
  it('compiles the libraries a project refers to, and those they refer to, and runs with them', () => {
    const top = workspace()
    const r = run('run', join(top, 'App'), '--cycles', '10', '--watch', 'MAIN.nTotal,MAIN.a.nRunTime')
    expect(r.text).toMatch(/library Conveyors {2}\.\.\/libs\/ConveyorsPlc\/ConveyorsPlc\.plcproj, 2 files/)
    expect(r.text).toMatch(/library Core {2}\.\.\/libs\/Core\/Core\.plcproj, 3 files/)
    expect(r.text).toMatch(/MAIN\.nTotal +15\n/)          // 10 from the first conveyor, 5 from the second
    expect(r.text).toMatch(/MAIN\.a\.nRunTime +10/)
    expect(r.code).toBe(0)
    const c = run('check', join(top, 'App'))
    expect(c.text).toMatch(/1 file, 0 errors, 0 warnings$/)
    expect(c.code).toBe(0)
  })

  it('reports what is wrong inside a library apart from the project itself', () => {
    const top = workspace({ core: 'nNoSuchThing' })
    const r = run('check', join(top, 'App'))
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/library Core {2}\.\.\/libs\/Core\/Core\.plcproj, 3 files {2}1 error inside it/)
    expect(r.text).toMatch(/ {2}\.\.\/libs\/Core\/GVLs\/Param\.TcGVL: Param \(Decl\), line 2: error: Unknown name "nNoSuchThing"/)
    expect(r.text).toMatch(/1 file, 0 errors, 0 warnings, 1 error in libraries$/)
    const j = JSON.parse(run('check', join(top, 'App'), '--json').text)
    expect(j.errors).toBe(0)
    expect(j.libraries.map((l: any) => [l.name, l.namespace, l.files, l.errors])).toEqual([['Conveyors', 'Conveyors', 2, 0], ['Core', 'Core', 3, 1]])
    expect(j.libraryProblems[0].library).toBe('Core')
  })

  it('can be told not to look for them, and says which libraries it could not find', () => {
    const top = workspace({ refs: ['Conveyors', 'Tc3_Something', 'Tc2_Utilities'] })
    const off = run('check', join(top, 'App'), '--no-libraries')
    expect(off.code).toBe(1)
    expect(off.text).toMatch(/Unknown type "FB_Conveyor"/)
    expect(off.text).not.toMatch(/library Conveyors/)
    // a library that is not there only matters when something fails
    expect(run('check', join(top, 'App')).text).not.toMatch(/Tc3_Something/)
    const broken = workspace({ refs: ['Tc3_Something'] })
    const r = run('check', join(broken, 'App'))
    expect(r.text).toMatch(/note: the project refers to a library FirstScan has no version of and found no project for: Tc3_Something/)
  })

  it('looks in the folder it was given when there is no repository', () => {
    const top = workspace({ git: false })
    // the whole folder: the libraries are found in it
    const all = run('check', top)
    expect(all.code).toBe(0)
    expect(all.text.match(/library Core/g)?.length).toBe(2)
    // only the project's own folder: its libraries lie outside what was given
    const one = run('check', join(top, 'App'))
    expect(one.code).toBe(1)
    expect(one.text).toMatch(/Unknown type "FB_Conveyor"/)
    expect(one.text).toMatch(/found no project for: Conveyors/)
  })

  it('checks every project of a folder, each with its own libraries', () => {
    const top = workspace()
    const r = run('check', top)
    expect(r.code).toBe(0)
    expect(r.text.match(/0 errors, 0 warnings/g)?.length).toBe(3)
    // the library that builds on Core gets Core; Core itself needs nothing
    expect(r.text.match(/library Core/g)?.length).toBe(2)
  })
})
