// Tc3_PlcTestFramework: the PLC side of Beckhoff's TwinCAT 3 Test Framework (TF1140). A test case
// is a function block that EXTENDS FB_TestCaseBase; its body is the test, and it runs cycle after
// cycle until Succeed() is called, an assert fails or its time runs out. F_CallTestController,
// called once per cycle, runs the test cases one after the other.
//
// The interface is the one in Beckhoff's manual "TF1140 TwinCAT 3 Test Framework". What the manual
// leaves open is decided here and marked as such. In TwinCAT a test client on the PC starts the
// test cases; here they start by themselves, and `firstscan test` prints the results.

import { readAt } from '../bytes'
import type { Compiler } from '../compiler'
import { Ref, strType, T, type Frame } from '../types'
import { fn, type NativeDef } from './natives'

const instance = (p: any): any => (p instanceof Ref ? p.v : p)

const attribute = (attrs: string[] | undefined, name: string): string | undefined => {
  for (const a of attrs ?? []) { const m = new RegExp(`^\\s*attribute\\s+'${name}'\\s*:=\\s*'([^']*)'`, 'i').exec(a); if (m) return m[1] }
  return undefined
}

/** t#20s, T#1m30s, TIME#500ms as milliseconds; -1 when it is not a time. */
function timeMs(text: string): number {
  const m = /^\s*(?:l?time|l?t)#(.+)$/i.exec(text)
  if (!m) return -1
  let total = 0, any = false
  const rest = m[1].replace(/_/g, '').replace(/(\d+(?:\.\d+)?)(ms|us|ns|d|h|m|s)/gi, (_all, n: string, unit: string) => {
    any = true
    total += +n * ({ d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1, us: 0.001, ns: 0.000001 } as Record<string, number>)[unit.toLowerCase()]
    return ''
  })
  return any && rest.trim() === '' ? Math.round(total) : -1
}

/** What an input of type ANY points at, as its bytes and as text. */
function anyValue(c: Compiler, a: any): { cls: number; size: number; bytes: number[]; text: string } {
  const p = a?.pvalue, size = Number(a?.disize) || 0
  const bytes = p instanceof Ref ? readAt(p, size, m => c.fault(m)) : []
  const v = p instanceof Ref ? p.v : undefined
  const text = typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'string' ? `'${v}'` : typeof v === 'number' || typeof v === 'bigint' ? String(v) : `${size} bytes`
  return { cls: Number(a?.typeclass) || 0, size, bytes, text }
}

const CLASS_NAMES = ['BOOL', 'BIT', 'BYTE', 'WORD', 'DWORD', 'LWORD', 'SINT', 'INT', 'DINT', 'LINT', 'USINT', 'UINT', 'UDINT', 'ULINT', 'REAL', 'LREAL', 'STRING', 'WSTRING', 'TIME', 'DATE', 'DT', 'TOD']

export const TESTFW_NATIVES: Record<string, NativeDef> = {
  // an attribute of the function block a test case is: its name in the lists, its owner, its category
  __fs_pt_attr: fn('__FS_PT_ATTR', ['case', 'name'], 'xs', strType(255), (_fr: Frame, _c, p, name: string) => {
    const o = instance(p)
    if (name === '') return o?.$t?.raw ?? ''
    return attribute(o?.$t?.decl?.attrs, name) ?? ''
  }),
  // the Timeout attribute in milliseconds; -1 when there is none or it cannot be read
  __fs_pt_timeout: fn('__FS_PT_TIMEOUT', ['case'], 'x', T.LINT, (_fr: Frame, _c, p) => timeMs(attribute(instance(p)?.$t?.decl?.attrs, 'Timeout') ?? '')),
  // do two inputs of type ANY hold the same: the same kind of variable, the same size, the same bytes
  __fs_pt_same: fn('__FS_PT_SAME', ['a', 'b'], 'xx', T.BOOL, (_fr: Frame, c, a, b) => {
    const x = anyValue(c, a), y = anyValue(c, b)
    if (x.cls !== y.cls) return false
    // two strings are the same when their text is, whatever length they were declared with
    if (x.cls === 16 || x.cls === 17) return x.text === y.text
    return x.size === y.size && x.bytes.every((v, i) => v === y.bytes[i])
  }),
  // "expected 4 but got 5", for the message of a failed assert
  __fs_pt_diff: fn('__FS_PT_DIFF', ['actual', 'expected'], 'xx', strType(255), (_fr: Frame, c, a, b) => {
    const x = anyValue(c, a), y = anyValue(c, b)
    const kind = (v: { cls: number }) => CLASS_NAMES[v.cls] ?? 'a variable'
    if (x.cls !== y.cls) return `expected ${kind(y)} ${y.text} but got ${kind(x)} ${x.text}: the two are not of the same type`
    return `expected ${y.text} but got ${x.text}`
  }),
}

const ASSERTS = `
// The condition has to hold. The comparison is the test's own.
METHOD FINAL Assert
VAR_INPUT
    bCondition : BOOL;
    sMessage : STRING(255);
END_VAR
__Check(bCondition, 'the condition is FALSE', sMessage);
END_METHOD

METHOD AssertTrue
VAR_INPUT
    bCondition : BOOL;
    sMessage : STRING(255) := '';
END_VAR
__Check(bCondition, 'expected TRUE but got FALSE', sMessage);
END_METHOD

// Both have to be the same kind of variable with the same value. Give the expected value as a
// variable of the right type, not as a number written in the call.
METHOD AssertEqual
VAR_INPUT
    anyActual : ANY;
    anyExpected : ANY;
    sMessage : STRING(255) := '';
END_VAR
IF __FS_PT_SAME(anyActual, anyExpected) THEN
    __Check(TRUE, '', sMessage);
ELSE
    __Check(FALSE, __FS_PT_DIFF(anyActual, anyExpected), sMessage);
END_IF
END_METHOD

// The two may differ by fTolerance at most.
METHOD AssertAbsEqual
VAR_INPUT
    fActual : LREAL;
    fExpected : LREAL;
    fTolerance : LREAL;
    sMessage : STRING(255) := '';
END_VAR
__Check(ABS(fActual - fExpected) <= ABS(fTolerance), CONCAT(CONCAT(CONCAT('expected ', LREAL_TO_STRING(fExpected)), CONCAT(' but got ', LREAL_TO_STRING(fActual))), CONCAT(', more than the tolerance of ', LREAL_TO_STRING(fTolerance))), sMessage);
END_METHOD

// Are two numbers the same within a relative precision? Numbers below 1E-12 are compared as they are.
METHOD IsRelEqual : BOOL
VAR_INPUT
    fActual : LREAL;
    fExpected : LREAL;
    fPrecision : LREAL;
END_VAR
VAR CONSTANT
    absCompScale : LREAL := 1E-12;
END_VAR
IF ABS(fActual) > absCompScale AND ABS(fExpected) > absCompScale THEN
    IsRelEqual := ABS(fActual - fExpected) <= ABS(fPrecision) * MAX(ABS(fActual), ABS(fExpected));
ELSE
    IsRelEqual := ABS(fActual - fExpected) <= ABS(fPrecision);
END_IF
END_METHOD

METHOD AssertRelEqual
VAR_INPUT
    fActual : LREAL;
    fExpected : LREAL;
    fPrecision : LREAL;
    sMessage : STRING(255) := '';
END_VAR
__Check(IsRelEqual(fActual, fExpected, fPrecision), CONCAT(CONCAT(CONCAT('expected ', LREAL_TO_STRING(fExpected)), CONCAT(' but got ', LREAL_TO_STRING(fActual))), CONCAT(', outside the precision of ', LREAL_TO_STRING(fPrecision))), sMessage);
END_METHOD

// One step on in a sequence of steps written as CASE nCurStep OF.
METHOD IncStep
nCurStep := nCurStep + 1;
END_METHOD
`

const STATE = `
    nCurStep : UDINT;                       // for a test written as a sequence of steps
    bDone : BOOL;
    sFinalMessage : STRING(255);
    {attribute 'hide'} __state : INT;       // 0 not started, 1 running, 2 passed, 3 failed, 4 out of time
    {attribute 'hide'} __asserts : UDINT;
    {attribute 'hide'} __message : STRING(255);`

const CHECK = `
// One assert: counted, and the first one that fails ends the run.
METHOD __Check
VAR_INPUT
    bOk : BOOL;
    sWhat : STRING(255);
    sMessage : STRING(255);
END_VAR
IF __state <> 1 THEN RETURN; END_IF
__asserts := __asserts + 1;
IF bOk THEN RETURN; END_IF
__state := 3;
bDone := TRUE;
bError := TRUE;
IF sMessage = '' THEN __message := sWhat; ELSE __message := CONCAT(CONCAT(sMessage, ' ('), CONCAT(sWhat, ')')); END_IF
sFinalMessage := __message;
END_METHOD
`

export const TESTFW_LIB = `
// The three settings of the library. Beckhoff's manual names them and gives no values: these are FirstScan's.
VAR_GLOBAL CONSTANT
    MaxTestCaseCount : UDINT := 1024;
    DefaultTimeout : TIME := T#30S;
    DefaultOwner : STRING(255) := '';
END_VAR

VAR_GLOBAL
    {attribute 'hide'} __ptCases : ARRAY[1..1024] OF POINTER TO FB_TestCaseBase;
    {attribute 'hide'} __ptCount : UDINT;
    {attribute 'hide'} __ptCurrent : UDINT;         // the test case whose turn it is
    {attribute 'hide'} __ptCalls : UDINT;           // how often the controller was called
END_VAR

// What a preparation step has to be for a test case to take it.
INTERFACE ITcTestPreparation
METHOD __Prep : POINTER TO FB_TestPrepBase
END_METHOD
END_INTERFACE

// ───────── a test case ─────────
FUNCTION_BLOCK FB_TestCaseBase
VAR${STATE}
    bError : BOOL;
    {attribute 'hide'} __name : STRING(255);
    {attribute 'hide'} __owner : STRING(255);
    {attribute 'hide'} __category : STRING(255);
    {attribute 'hide'} __began : TIME;
    {attribute 'hide'} __timeout : TIME;
    {attribute 'hide'} __ipPrep : ITcTestPreparation;
END_VAR

METHOD FB_init : BOOL
VAR_INPUT
    bInitRetains : BOOL;
    bInCopyCode : BOOL;
END_VAR
IF __ptCount < MaxTestCaseCount THEN
    __ptCount := __ptCount + 1;
    __ptCases[__ptCount] := THIS;
END_IF
END_METHOD

METHOD __Start
VAR
    ms : LINT;
END_VAR
__name := __FS_PT_ATTR(THIS, 'Name');
IF __name = '' THEN __name := __FS_PT_ATTR(THIS, ''); END_IF
__owner := __FS_PT_ATTR(THIS, 'Owner');
IF __owner = '' THEN __owner := DefaultOwner; END_IF
__category := __FS_PT_ATTR(THIS, 'Category');
ms := __FS_PT_TIMEOUT(THIS);
IF ms >= 0 THEN __timeout := LINT_TO_TIME(ms); ELSE __timeout := DefaultTimeout; END_IF
__began := TIME();
__state := 1;
END_METHOD

METHOD __OutOfTime
__state := 4;
bDone := TRUE;
bError := TRUE;
__message := CONCAT('did not finish within ', TIME_TO_STRING(__timeout));
sFinalMessage := __message;
END_METHOD

METHOD __Failed
VAR_INPUT
    sWhy : STRING(255);
END_VAR
__state := 3;
bDone := TRUE;
bError := TRUE;
__message := sWhy;
sFinalMessage := sWhy;
END_METHOD
${CHECK}${ASSERTS}
METHOD AssertFalse
VAR_INPUT
    bCondition : BOOL;
    sMessage : STRING(255);
END_VAR
__Check(NOT bCondition, 'expected FALSE but got TRUE', sMessage);
END_METHOD

METHOD AssertNotEqual
VAR_INPUT
    anyActual : ANY;
    anyExpected : ANY;
    sMessage : STRING(255) := '';
END_VAR
__Check(NOT __FS_PT_SAME(anyActual, anyExpected), 'the two are the same', sMessage);
END_METHOD

// The manual's declaration writes the second input sNeddle; its table and its example write
// sNeedle. Both are taken.
METHOD AssertContains
VAR_INPUT
    sHaystack : STRING(255);
    sNeedle : STRING(255);
    sMessage : STRING(255);
    sNeddle : STRING(255);
END_VAR
IF sNeddle <> '' THEN sNeedle := sNeddle; END_IF
__Check(FIND(sHaystack, sNeedle) > 0, CONCAT(CONCAT('"', sNeedle), CONCAT('" is not in "', CONCAT(sHaystack, '"'))), sMessage);
END_METHOD

METHOD AssertIsGreaterThan
VAR_INPUT
    fActual : LREAL;
    fBorder : LREAL;
    sMessage : STRING(255);
END_VAR
__Check(fActual > fBorder, CONCAT(CONCAT(LREAL_TO_STRING(fActual), ' is not greater than '), LREAL_TO_STRING(fBorder)), sMessage);
END_METHOD

METHOD AssertIsGreaterThanOrEqualTo
VAR_INPUT
    fActual : LREAL;
    fBorder : LREAL;
    sMessage : STRING(255);
END_VAR
__Check(fActual >= fBorder, CONCAT(CONCAT(LREAL_TO_STRING(fActual), ' is less than '), LREAL_TO_STRING(fBorder)), sMessage);
END_METHOD

METHOD AssertIsLessThan
VAR_INPUT
    fActual : LREAL;
    fBorder : LREAL;
    sMessage : STRING(255);
END_VAR
__Check(fActual < fBorder, CONCAT(CONCAT(LREAL_TO_STRING(fActual), ' is not less than '), LREAL_TO_STRING(fBorder)), sMessage);
END_METHOD

METHOD AssertIsLessThanOrEqualTo
VAR_INPUT
    fActual : LREAL;
    fBorder : LREAL;
    sMessage : STRING(255);
END_VAR
__Check(fActual <= fBorder, CONCAT(CONCAT(LREAL_TO_STRING(fActual), ' is greater than '), LREAL_TO_STRING(fBorder)), sMessage);
END_METHOD

METHOD AssertIsInRange
VAR_INPUT
    fActual : LREAL;
    fLower : LREAL;
    fUpper : LREAL;
    sMessage : STRING(255);
END_VAR
__Check(fActual >= fLower AND fActual <= fUpper, CONCAT(CONCAT(LREAL_TO_STRING(fActual), ' is not between '), CONCAT(LREAL_TO_STRING(fLower), CONCAT(' and ', LREAL_TO_STRING(fUpper)))), sMessage);
END_METHOD

METHOD AssertIsNull
VAR_INPUT
    fValue : PVOID;
    sMessage : STRING(255);
END_VAR
__Check(fValue = 0, 'the pointer is not 0', sMessage);
END_METHOD

METHOD AssertIsNotNull
VAR_INPUT
    fValue : PVOID;
    sMessage : STRING(255);
END_VAR
__Check(fValue <> 0, 'the pointer is 0', sMessage);
END_METHOD

// The test case is over and has passed, unless an assert failed before.
METHOD Succeed
VAR_INPUT
    sMessage : STRING(255) := '';
END_VAR
IF __state <> 1 THEN RETURN; END_IF
__state := 2;
bDone := TRUE;
sFinalMessage := sMessage;
END_METHOD

// Called when the test case is over. Override it to put back what the test changed.
METHOD CleanUp : BOOL
CleanUp := TRUE;
END_METHOD

METHOD GetCurrentStep : UDINT
GetCurrentStep := nCurStep;
END_METHOD

METHOD GoToStep
VAR_INPUT
    nStep : UDINT;
END_VAR
nCurStep := nStep;
END_METHOD

METHOD IncStepIf
VAR_INPUT
    bCondition : BOOL;
END_VAR
IF bCondition THEN nCurStep := nCurStep + 1; END_IF
END_METHOD
END_FUNCTION_BLOCK

// ───────── the steps that bring a test case to where it starts ─────────
FUNCTION_BLOCK FB_TestPrepBase IMPLEMENTS ITcTestPreparation
VAR${STATE}
    bError : BOOL := TRUE;                  // TRUE until the preparation has succeeded, as in the manual
END_VAR

METHOD __Prep : POINTER TO FB_TestPrepBase
__Prep := THIS;
END_METHOD

METHOD __Begin
__state := 1;
END_METHOD
${CHECK}${ASSERTS}
// The preparation is over and the test case can begin.
METHOD SucceedPreparation
IF __state <> 1 THEN RETURN; END_IF
__state := 2;
bDone := TRUE;
bError := FALSE;
END_METHOD
END_FUNCTION_BLOCK

// A test case with a preparation: fbCase : FB_MyCase(fbPreparation);
FUNCTION_BLOCK FB_TestCaseBasePrep EXTENDS FB_TestCaseBase

METHOD FB_init : BOOL
VAR_INPUT
    bInitRetains : BOOL;
    bInCopyCode : BOOL;
    ipPreparation : ITcTestPreparation;
END_VAR
__ipPrep := ipPreparation;
END_METHOD
END_FUNCTION_BLOCK

// ───────── the test controller ─────────
// Call it once in every cycle. It runs the test cases one after the other, each until it is over.
FUNCTION F_CallTestController : BOOL
VAR
    pCase : POINTER TO FB_TestCaseBase;
    pPrep : POINTER TO FB_TestPrepBase;
    ready : BOOL;
END_VAR
__ptCalls := __ptCalls + 1;
IF __ptCurrent = 0 THEN __ptCurrent := 1; END_IF
IF __ptCurrent > __ptCount THEN F_CallTestController := TRUE; RETURN; END_IF
pCase := __ptCases[__ptCurrent];
IF pCase^.__state = 0 THEN pCase^.__Start(); END_IF
ready := TRUE;
IF pCase^.__ipPrep <> 0 THEN
    pPrep := pCase^.__ipPrep.__Prep();
    IF pPrep^.__state = 0 THEN pPrep^.__Begin(); END_IF
    IF pPrep^.__state = 1 THEN
        pPrep^();
        ready := FALSE;
    END_IF
    IF pPrep^.__state = 3 THEN
        pCase^.__Failed(CONCAT('the preparation failed: ', pPrep^.__message));
    END_IF
END_IF
IF ready AND pCase^.__state = 1 THEN pCase^(); END_IF
IF pCase^.__state = 1 AND_THEN TIME() - pCase^.__began >= pCase^.__timeout THEN pCase^.__OutOfTime(); END_IF
IF pCase^.__state > 1 THEN
    pCase^.CleanUp();
    __ptCurrent := __ptCurrent + 1;
END_IF
END_FUNCTION
`
