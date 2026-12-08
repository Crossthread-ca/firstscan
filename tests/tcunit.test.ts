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
