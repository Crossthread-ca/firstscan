import { describe, expect, it } from 'vitest'
import { Plc } from '../src/engine/plc'
import { readTests, runTests } from '../src/engine/tcunit'

const FB = `
FUNCTION_BLOCK FB_Debounce
VAR_INPUT bIn : BOOL; tTime : TIME := T#50MS; END_VAR
VAR_OUTPUT bOut : BOOL; END_VAR
VAR fbOn : TON; END_VAR
fbOn(IN := bIn, PT := tTime);
bOut := fbOn.Q;
END_FUNCTION_BLOCK

FUNCTION F_Clamp : INT
VAR_INPUT n, lo, hi : INT; END_VAR
F_Clamp := LIMIT(lo, n, hi);
END_FUNCTION
`
const SUITE = `
FUNCTION_BLOCK FB_Tests EXTENDS TcUnit.FB_TestSuite
VAR
    fbDebounce : FB_Debounce;
    fbWait : TON;
END_VAR
Clamp_KeepsValuesInRange();
Clamp_Broken();
Debounce_NeedsFiftyMilliseconds();

METHOD Clamp_KeepsValuesInRange
TEST('Clamp_KeepsValuesInRange');
AssertEquals_INT(Expected := 10, Actual := F_Clamp(15, 0, 10), Message := 'upper limit');
AssertEquals_INT(Expected := 0, Actual := F_Clamp(-3, 0, 10), Message := 'lower limit');
AssertTrue(Condition := F_Clamp(5, 0, 10) = 5, Message := 'inside');
TEST_FINISHED();
END_METHOD

METHOD Clamp_Broken
TEST('Clamp_Broken');
AssertEquals_INT(Expected := 99, Actual := F_Clamp(15, 0, 10), Message := 'this one is wrong on purpose');
AssertEquals_REAL(Expected := 1.0, Actual := 1.05, Delta := 0.1, Message := 'close enough');
TEST_FINISHED();
END_METHOD

METHOD Debounce_NeedsFiftyMilliseconds
TEST('Debounce_NeedsFiftyMilliseconds');
fbDebounce(bIn := TRUE);
fbWait(IN := TRUE, PT := T#40MS);
IF NOT fbWait.Q THEN
    AssertFalse(Condition := fbDebounce.bOut, Message := 'too early');
END_IF
IF fbDebounce.bOut THEN
    AssertTrue(Condition := fbWait.Q, Message := 'the output came before 40 ms');
    TEST_FINISHED();
END_IF
END_METHOD
END_FUNCTION_BLOCK

PROGRAM PRG_TEST
VAR
    fbTests : FB_Tests;
END_VAR
TcUnit.RUN();
END_PROGRAM
`

describe('TcUnit-style tests', () => {
  it('runs a suite, across several cycles, and reports each test', () => {
    const plc = new Plc([{ name: 'Lib.st', text: FB }, { name: 'Tests.st', text: SUITE }])
    expect(plc.diags.filter(d => d.severity === 'error')).toEqual([])
    const run = runTests(plc)!
    expect(plc.fault).toBeNull()
    expect(run.done).toBe(true)
    expect(run.suites).toHaveLength(1)
    expect(run.suites[0].name).toBe('FB_Tests')
    const byName = Object.fromEntries(run.suites[0].tests.map(t => [t.name, t]))
    expect(byName.Clamp_KeepsValuesInRange).toMatchObject({ finished: true, failed: false, asserts: 3 })
    expect(byName.Clamp_Broken.failed).toBe(true)
    expect(byName.Clamp_Broken.message).toBe('expected 99 but got 10. this one is wrong on purpose')
    expect(byName.Debounce_NeedsFiftyMilliseconds).toMatchObject({ finished: true, failed: false })
    expect(run.tests).toBe(3)
    expect(run.failed).toBe(1)
    expect(plc.timeMs).toBeGreaterThanOrEqual(50)
    expect(plc.timeMs).toBeLessThan(300)
    // the summary also lands in the message log, as TcUnit prints to the error list
    plc.scan()
    expect(plc.log.map(l => l.msg)).toContain('Tests finished: 3 tests, 1 failed')
    expect(plc.log.some(l => l.level === 'error' && /Clamp_Broken: expected 99 but got 10/.test(l.msg))).toBe(true)
  })

  it('reports a test that never finishes', () => {
    const plc = new Plc([{ name: 'T.st', text: 'FUNCTION_BLOCK FB_T EXTENDS FB_TestSuite\nTEST(\'Stuck\');\nAssertTrue(TRUE, \'\');\nEND_FUNCTION_BLOCK\nPROGRAM MAIN\nVAR t : FB_T; END_VAR\nRUN();\nEND_PROGRAM' }])
    expect(plc.diags.filter(d => d.severity === 'error')).toEqual([])
    const run = runTests(plc, 500)!
    expect(run.done).toBe(false)
    expect(run.unfinished).toBe(1)
  })

  it('runs ordered tests one after the other', () => {
    const src = `FUNCTION_BLOCK FB_T EXTENDS FB_TestSuite
VAR n : INT; first, second : INT; END_VAR
n := n + 1;
IF TEST_ORDERED('First') THEN
    first := n;
    IF n >= 3 THEN TEST_FINISHED(); END_IF
END_IF
IF TEST_ORDERED('Second') THEN
    second := n;
    AssertTrue(first = 3, 'First must be over');
    TEST_FINISHED();
END_IF
END_FUNCTION_BLOCK
PROGRAM MAIN
VAR t : FB_T; END_VAR
RUN();
END_PROGRAM`
    const plc = new Plc([{ name: 'T.st', text: src }])
    expect(plc.diags.filter(d => d.severity === 'error')).toEqual([])
    const run = runTests(plc)!
    expect(run.done).toBe(true)
    expect(run.failed).toBe(0)
    expect(plc.lookup('MAIN.t.first')!.get()).toBe(3)
    expect(plc.lookup('MAIN.t.second')!.get()).toBe(3) // starts in the cycle in which First finished
  })

  it('is absent from projects without test suites, and lets a project use the names RUN and TEST', () => {
    const plc = new Plc([{ name: 'MAIN.st', text: 'FUNCTION RUN : INT\nRUN := 7;\nEND_FUNCTION\nPROGRAM MAIN\nVAR n : INT; TEST : INT; END_VAR\nn := RUN();\nTEST := n;\nEND_PROGRAM' }])
    expect(plc.diags).toEqual([])
    plc.scan()
    expect(plc.lookup('MAIN.TEST')!.get()).toBe(7)
    expect(readTests(plc)).toBeNull()
  })
})

describe("Beckhoff's Tc3_PlcTestFramework: test cases that EXTEND FB_TestCaseBase", () => {
  const load = (src: string) => { const plc = new Plc([{ name: 'MAIN.st', text: src }]); expect(plc.diags.filter(d => d.severity === 'error').map(d => d.msg)).toEqual([]); return plc }
  const MAIN = (decl: string) => `PROGRAM MAIN\nVAR\n${decl}\nEND_VAR\nTc3_PlcTestFramework.F_CallTestController();\nEND_PROGRAM\n`
  const results = (plc: Plc) => readTests(plc)!.suites.flatMap(s => s.tests.map(t => `${s.name} / ${t.name}: ${t.failed ? 'failed' : t.finished ? 'passed' : 'open'} ${t.asserts}${t.message ? ' ' + t.message : ''}`))

  it('runs the test cases one after the other and tells what failed', () => {
    const plc = load(`{attribute 'Name' := 'Adds'}
{ attribute 'Category':='Math/plus' }
{attribute 'Owner' := 'Ada'}
FUNCTION_BLOCK FB_TestAdd EXTENDS FB_TestCaseBase
VAR nResult, nExpected : UINT; END_VAR
nResult := 2 + 2; nExpected := 4;
AssertEqual(anyActual := nResult, anyExpected := nExpected, sMessage := 'the sum is wrong');
Succeed();
END_FUNCTION_BLOCK
{attribute 'Category' := 'Math/plus'}
FUNCTION_BLOCK FB_TestBroken EXTENDS FB_TestCaseBase
VAR nResult, nExpected : UINT; bCleaned : BOOL; END_VAR
nResult := 2 - 2; nExpected := 4;
AssertEqual(anyActual := nResult, anyExpected := nExpected, sMessage := 'the sum is wrong');
AssertTrue(FALSE, 'not counted: the test case is over');
Succeed();
METHOD CleanUp : BOOL
bCleaned := TRUE; CleanUp := TRUE;
END_METHOD
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_TestKinds EXTENDS FB_TestCaseBase
VAR n : INT := 4; u : UINT := 4; END_VAR
AssertEqual(n, u);
Succeed();
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_TestMany EXTENDS FB_TestCaseBase
VAR s : STRING(20) := 'pump station'; s2 : STRING(80) := 'pump station'; p : POINTER TO INT; n : INT; a, b : LREAL; END_VAR
AssertEqual(s, s2);
AssertNotEqual(anyActual := a, anyExpected := b, sMessage := 'same');
AssertContains(sHaystack := s, sNeedle := 'stat', sMessage := '');
AssertContains(sHaystack := s, sNeddle := 'pump', sMessage := '');
AssertAbsEqual(fActual := 1.04, fExpected := 1.0, fTolerance := 0.05);
AssertRelEqual(fActual := 1000.5, fExpected := 1000.0, fPrecision := 0.001);
AssertIsGreaterThan(5.0, 4.0, ''); AssertIsGreaterThanOrEqualTo(5.0, 5.0, ''); AssertIsLessThan(1.0, 2.0, ''); AssertIsLessThanOrEqualTo(2.0, 2.0, '');
AssertIsInRange(fActual := 3.0, fLower := 1.0, fUpper := 3.0, sMessage := '');
AssertIsNull(p, ''); p := ADR(n); AssertIsNotNull(p, '');
AssertFalse(IsRelEqual(1.0, 2.0, 0.1), ''); Assert(TRUE, '');
b := 1.0;
Succeed(sMessage := 'all good');
END_FUNCTION_BLOCK
` + MAIN('a : FB_TestAdd; b : FB_TestBroken; c : FB_TestKinds; d : FB_TestMany;'))
    const run = runTests(plc)!
    expect(results(plc)).toEqual([
      'Math/plus / Adds: passed 1',
      'Math/plus / FB_TestBroken: failed 1 the sum is wrong (expected 4 but got 0)',
      'Test cases / FB_TestKinds: failed 1 expected UINT 4 but got INT 4: the two are not of the same type',
      'Test cases / FB_TestMany: failed 2 same (the two are the same)',
    ])
    expect([run.tests, run.failed, run.unfinished, run.done]).toEqual([4, 3, 0, true])
    expect(run.suites[0].tests[0].owner).toBe('Ada')
    expect(plc.lookup('MAIN.b.bCleaned')!.get()).toBe(true)
    expect(plc.lookup('MAIN.a.bDone')!.get()).toBe(true)
    // one test case per cycle: the fourth was over in the fourth
    expect(plc.cycle).toBeLessThanOrEqual(5)
  })

  it('lets a test case take many cycles, in steps, and stops one that takes too long', () => {
    const plc = load(`FUNCTION_BLOCK FB_TestSteps EXTENDS FB_TestCaseBase
VAR t : TON; n : INT; END_VAR
CASE GetCurrentStep() OF
  0: t(IN := TRUE, PT := T#200MS); IncStepIf(t.Q);
  1: n := n + 1; IncStep();
  2: GoToStep(10);
  10: AssertTrue(n = 1, 'the step ran more than once'); Succeed();
END_CASE
END_FUNCTION_BLOCK
{attribute 'Timeout' := 't#300ms'}
FUNCTION_BLOCK FB_TestHangs EXTENDS FB_TestCaseBase
VAR n : DINT; END_VAR
n := n + 1;
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_TestAfter EXTENDS FB_TestCaseBase
Succeed();
END_FUNCTION_BLOCK
` + MAIN('a : FB_TestSteps; b : FB_TestHangs; c : FB_TestAfter;'))
    const run = runTests(plc, 5000)!
    expect(results(plc)).toEqual(['Test cases / FB_TestSteps: passed 1', 'Test cases / FB_TestHangs: failed 0 did not finish within T#300ms', 'Test cases / FB_TestAfter: passed 0'])
    expect(run.done).toBe(true)
    expect(plc.timeMs).toBeGreaterThanOrEqual(500)
    expect(plc.timeMs).toBeLessThan(700)
  })

  it('runs a preparation before its test case, and fails the test case when the preparation fails', () => {
    const plc = load(`FUNCTION_BLOCK FB_PrepWarmUp EXTENDS FB_TestPrepBase
VAR nTemp : INT; bFail : BOOL; nExpected : INT := 3; END_VAR
nTemp := nTemp + 1;
IF bFail THEN AssertEqual(anyActual := nTemp, anyExpected := nExpected, sMessage := 'not warm'); END_IF
IF nTemp >= 3 THEN SucceedPreparation(); END_IF
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_TestWarm EXTENDS FB_TestCaseBasePrep
VAR nRuns : INT; END_VAR
nRuns := nRuns + 1;
Succeed();
END_FUNCTION_BLOCK
PROGRAM MAIN
VAR
  prepA : FB_PrepWarmUp; prepB : FB_PrepWarmUp := (bFail := TRUE);
  a : FB_TestWarm(prepA); b : FB_TestWarm(prepB);
END_VAR
F_CallTestController();
END_PROGRAM
`)
    runTests(plc)
    expect(results(plc)).toEqual(['Test cases / FB_TestWarm: passed 0', 'Test cases / FB_TestWarm: failed 0 the preparation failed: not warm (expected 3 but got 1)'])
    expect([plc.lookup('MAIN.prepA.nTemp')!.get(), plc.lookup('MAIN.prepA.bError')!.get(), plc.lookup('MAIN.a.nRuns')!.get(), plc.lookup('MAIN.b.nRuns')!.get()]).toEqual([3, false, 1, 0])
  })

  it('says so when the controller is never called', () => {
    const plc = load(`FUNCTION_BLOCK FB_TestIdle EXTENDS FB_TestCaseBase\nSucceed();\nEND_FUNCTION_BLOCK\nPROGRAM MAIN\nVAR a : FB_TestIdle; END_VAR\nEND_PROGRAM\n`)
    const run = runTests(plc, 200)!
    expect([run.tests, run.unfinished, run.done]).toEqual([1, 1, false])
    expect(run.suites[0].tests[0].waiting).toMatch(/F_CallTestController\(\) was not called/)
  })
})
