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

describe('data types the TwinCAT project keeps outside the PLC', () => {
  const XTI = `<?xml version="1.0"?>
<TcSmItem><DataTypes>
  <DataType><Name GUID="{6183495C-7ECB-FF47-A88E-42BA5AE899D3}" AutoDeleteType="true">MDP5001_300_I_1A2B3C4D</Name><BitSize>80</BitSize>
    <SubItem><Name>MDP5001_300_Status Sync error</Name><Type GUID="{18071995-0000-0000-0000-000000000010}">BIT</Type><BitSize>1</BitSize><BitOffs>0</BitOffs></SubItem>
    <SubItem><Name>MDP5001_300_Voltage</Name><Type GUID="{18071995-0000-0000-0000-00000000000D}">REAL</Type><BitSize>32</BitSize><BitOffs>16</BitOffs></SubItem>
    <SubItem><Name>Samples</Name><Type>INT</Type><ArrayInfo><LBound>1</LBound><Elements>3</Elements></ArrayInfo><BitSize>48</BitSize><BitOffs>48</BitOffs></SubItem>
    <SubItem><Name>Raw</Name><Type>UINTARR2</Type><BitSize>32</BitSize><BitOffs>96</BitOffs></SubItem>
  </DataType>
  <DataType><Name GUID="{6183495B-7ECB-FF47-A88E-42BA5AE899D3}">MDP5001_300_1A2B3C4D</Name><BitSize>112</BitSize>
    <SubItem><Name>MDP5001_300_Input</Name><Type GUID="{6183495C-7ECB-FF47-A88E-42BA5AE899D3}">MDP5001_300_I_1A2B3C4D</Type><BitSize>80</BitSize><BitOffs>0</BitOffs></SubItem>
    <SubItem><Name>Mode</Name><Type>E_TerminalMode</Type><BitSize>16</BitSize><BitOffs>80</BitOffs></SubItem>
  </DataType>
  <DataType><Name GUID="{11111111-7ECB-FF47-A88E-42BA5AE899D3}">E_TerminalMode</Name><BitSize>16</BitSize><BaseType>INT</BaseType>
    <EnumInfo><Text>Mode_Off</Text><Enum>0</Enum></EnumInfo><EnumInfo><Text>Mode_Measure</Text><Enum>4</Enum></EnumInfo>
  </DataType>
  <DataType><Name GUID="{22222222-7ECB-FF47-A88E-42BA5AE899D3}">NotUsedAnywhere</Name><BitSize>8</BitSize><SubItem><Name>x</Name><Type>BYTE</Type></SubItem></DataType>
  <DataType><Name GUID="{33333333-7ECB-FF47-A88E-42BA5AE899D3}" Namespace="MC">TON</Name><BitSize>8</BitSize><SubItem><Name>x</Name><Type>BYTE</Type></SubItem></DataType>
</DataTypes></TcSmItem>`

  it('reads the types of terminals from the I/O configuration when the project uses them', () => {
    const top = mkdtempSync(join(tmpdir(), 'firstscan-io-'))
    writeFileSync(join(top, 'Machine.tsproj'), '<?xml version="1.0"?>\n<TcSmProject></TcSmProject>\n')
    mkdirSync(join(top, '_Config', 'IO', 'Device 1 (EtherCAT)'), { recursive: true })
    writeFileSync(join(top, '_Config', 'IO', 'Device 1 (EtherCAT)', 'Term 2 (EL3xxx).xti'), XTI)
    project(top, 'Plc', {
      MAIN: `PROGRAM MAIN
VAR stTerminal AT %I* : MDP5001_300_1A2B3C4D; fVolts : REAL; bSync : BOOL; nLast : INT; nRaw : UINT; bMeasuring : BOOL; t : TON; END_VAR
stTerminal.MDP5001_300_Input.Samples[3] := 12;
fVolts := stTerminal.MDP5001_300_Input.MDP5001_300_Voltage + 1.5;
bSync := stTerminal.MDP5001_300_Input.MDP5001_300_Status_Sync_error;
nLast := stTerminal.MDP5001_300_Input.Samples[3];
nRaw := stTerminal.MDP5001_300_Input.Raw[1];
stTerminal.Mode := Mode_Measure;
bMeasuring := stTerminal.Mode = E_TerminalMode.Mode_Measure;
END_PROGRAM`,
    })
    const r = run('run', join(top, 'Plc'), '--time', '100ms', '--watch', 'MAIN.fVolts,MAIN.nLast,MAIN.bMeasuring')
    expect(r.text).toMatch(/3 data types that the TwinCAT project keeps outside the PLC \(made by terminals and devices\) were read from its I\/O configuration: E_TerminalMode, MDP5001_300_I_1A2B3C4D, MDP5001_300_1A2B3C4D|3 data types that the TwinCAT project keeps outside the PLC \(made by terminals and devices\) were read from its I\/O configuration: MDP5001_300_I_1A2B3C4D, E_TerminalMode, MDP5001_300_1A2B3C4D/)
    expect(r.code).toBe(0)
    expect(r.text).toMatch(/MAIN\.fVolts\s+1\.5/)
    expect(r.text).toMatch(/MAIN\.nLast\s+12/)
    expect(r.text).toMatch(/MAIN\.bMeasuring\s+TRUE/)
  })

  it('leaves a type alone that the project declares itself, and says nothing when none is used', () => {
    const top = mkdtempSync(join(tmpdir(), 'firstscan-io-'))
    writeFileSync(join(top, 'Machine.tsproj'), XTI)
    project(top, 'Plc', {
      E_TerminalMode: `TYPE E_TerminalMode : (Mode_Off := 0, Mode_Own := 9) INT;\nEND_TYPE`,
      MAIN: `PROGRAM MAIN\nVAR e : E_TerminalMode := Mode_Own; n : INT; END_VAR\nn := e;\nEND_PROGRAM`,
    })
    const r = run('run', join(top, 'Plc'), '--time', '50ms', '--watch', 'MAIN.n')
    expect(r.code).toBe(0)
    expect(r.text).not.toMatch(/data type/)
    expect(r.text).toMatch(/MAIN\.n\s+9/)
  })
})

describe("firstscan test with Beckhoff's test framework", () => {
  it('prints the test cases under their category and exits with 1 when one fails', () => {
    const top = mkdtempSync(join(tmpdir(), 'firstscan-tf-'))
    project(top, 'UnitTest', {
      FB_TestSum: `{ attribute 'Name':='Sum' }\n{ attribute 'Category':='Math' }\nFUNCTION_BLOCK FB_TestSum EXTENDS FB_TestCaseBase\nVAR nResult, nExpected : UINT; END_VAR\nnResult := 2 + 2; nExpected := 4;\nAssertEqual(anyActual := nResult, anyExpected := nExpected, sMessage := 'wrong sum');\nSucceed();\nEND_FUNCTION_BLOCK`,
      FB_TestDiff: `{ attribute 'Category':='Math' }\nFUNCTION_BLOCK FB_TestDiff EXTENDS FB_TestCaseBase\nVAR nResult, nExpected : UINT; END_VAR\nnResult := 4 - 1; nExpected := 2;\nAssertEqual(anyActual := nResult, anyExpected := nExpected, sMessage := 'wrong difference');\nSucceed();\nEND_FUNCTION_BLOCK`,
      MAIN: `PROGRAM MAIN\nVAR fbT1 : FB_TestSum; fbT2 : FB_TestDiff; END_VAR\nTc3_PlcTestFramework.F_CallTestController();\nEND_PROGRAM`,
    }, ['Tc3_PlcTestFramework'])
    const r = run('test', join(top, 'UnitTest'))
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/Math\n\s+✓ Sum\s+1 assert\n\s+✗ FB_TestDiff\n\s+wrong difference \(expected 2 but got 3\)/)
    expect(r.text).toMatch(/2 tests: 1 passed, 1 failed/)
  })
})

describe('a repository that holds the TcUnit library itself', () => {
  it('runs that library instead of the stand-in and reads the results from what it logs', () => {
    const top = mkdtempSync(join(tmpdir(), 'firstscan-tcu-'))
    mkdirSync(join(top, '.git'))
    // not TcUnit, but shaped like it: its own list GVL_TcUnit, and results written as messages
    project(join(top, 'lib'), 'TcUnit', {
      GVL_TcUnit: `VAR_GLOBAL\n  nCalls : UDINT;\n  nFailed : UINT;\nEND_VAR`,
      FB_TestSuite: `FUNCTION_BLOCK FB_TestSuite\nMETHOD AssertTrue\nVAR_INPUT Condition : BOOL; Message : STRING; END_VAR\nIF NOT Condition AND GVL_TcUnit.nCalls = 1 THEN\n  GVL_TcUnit.nFailed := GVL_TcUnit.nFailed + 1;\n  ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, 'FAILED TEST $'PRG_TEST.Checks@Second$', EXP: TRUE, ACT: FALSE, MSG: %s', Message);\nEND_IF\nEND_METHOD\nEND_FUNCTION_BLOCK`,
      RUN: `FUNCTION RUN : BOOL\nGVL_TcUnit.nCalls := GVL_TcUnit.nCalls + 1;\nIF GVL_TcUnit.nCalls = 3 THEN\n  ADSLOGSTR(ADSLOG_MSGTYPE_HINT, '| Test suite ID=0 $'PRG_TEST.Checks$'', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_HINT, '| Test name=First', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_HINT, '| Test status=PASS, number of asserts=2, duration=0.0', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_HINT, '| Test name=Second', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_HINT, '| Test status=FAIL, number of asserts=1, duration=0.0', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, '| ==========TESTS FINISHED RUNNING==========', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, '| Test suites: 1', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, '| Tests: 2', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, '| Successful tests: 1', '');\n  ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, '| Failed tests: %s', UINT_TO_STRING(GVL_TcUnit.nFailed));\n  ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, '| ======================================', '');\nEND_IF\nEND_FUNCTION`,
    })
    project(top, 'App', {
      FB_Checks: `FUNCTION_BLOCK FB_Checks EXTENDS TcUnit.FB_TestSuite\nAssertTrue(Condition := 1 > 2, Message := 'one is not more than two');\nEND_FUNCTION_BLOCK`,
      PRG_TEST: `PROGRAM PRG_TEST\nVAR Checks : FB_Checks; END_VAR\nChecks();\nTcUnit.RUN();\nEND_PROGRAM`,
    }, ['TcUnit'])
    const r = run('test', join(top, 'App'))
    expect(r.text).toMatch(/library TcUnit/)
    expect(r.text).toMatch(/PRG_TEST\.Checks\n\s+✓ First\s+2 asserts\n\s+✗ Second\n\s+EXP: TRUE, ACT: FALSE, MSG: one is not more than two/)
    expect(r.text).toMatch(/2 tests: 1 passed, 1 failed/)
    expect(r.code).toBe(1)
    // without the library in the repository, the stand-in is used as before
    const alone = mkdtempSync(join(tmpdir(), 'firstscan-tcu-'))
    mkdirSync(join(alone, '.git'))
    project(alone, 'App', {
      FB_Checks: `FUNCTION_BLOCK FB_Checks EXTENDS TcUnit.FB_TestSuite\nTEST('Simple');\nAssertTrue(Condition := 2 > 1, Message := 'two is more');\nTEST_FINISHED();\nEND_FUNCTION_BLOCK`,
      PRG_TEST: `PROGRAM PRG_TEST\nVAR Checks : FB_Checks; END_VAR\nTcUnit.RUN();\nEND_PROGRAM`,
    }, ['TcUnit'])
    const s = run('test', join(alone, 'App'))
    expect(s.text).toMatch(/✓ Simple\s+1 assert/)
    expect(s.code).toBe(0)
  })

  it('says so when the library never reports the end of the run', () => {
    const top = mkdtempSync(join(tmpdir(), 'firstscan-tcu-'))
    mkdirSync(join(top, '.git'))
    project(join(top, 'lib'), 'TcUnit', {
      GVL_TcUnit: `VAR_GLOBAL\n  nCalls : UDINT;\nEND_VAR`,
      FB_TestSuite: `FUNCTION_BLOCK FB_TestSuite\nEND_FUNCTION_BLOCK`,
      RUN: `FUNCTION RUN : BOOL\nGVL_TcUnit.nCalls := GVL_TcUnit.nCalls + 1;\nEND_FUNCTION`,
    })
    project(top, 'App', { PRG_TEST: `PROGRAM PRG_TEST\nVAR s : TcUnit.FB_TestSuite; END_VAR\nTcUnit.RUN();\nEND_PROGRAM` }, ['TcUnit'])
    const r = run('test', join(top, 'App'), '--timeout', '200ms')
    expect(r.text).toMatch(/TcUnit did not report the end of the test run in the time given/)
    expect(r.code).toBe(1)
  })
})
