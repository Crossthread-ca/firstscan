// The parts of Tc2_Standard and Tc2_System that FirstScan ships, written in
// Structured Text and compiled together with every project. Timers read the
// PLC clock through TIME(), so they follow the simulated scan time exactly.

export const PRELUDE_NAME = '(Tc2_Standard)'

export const PRELUDE = `
FUNCTION_BLOCK TON
VAR_INPUT
    IN : BOOL;   // starts the timer on a rising edge, resets it on a falling edge
    PT : TIME;   // time to wait before Q is set
END_VAR
VAR_OUTPUT
    Q  : BOOL;   // TRUE once PT has passed
    ET : TIME;   // time passed so far
END_VAR
VAR
    {attribute 'hide'} M : BOOL;
    {attribute 'hide'} StartTime : TIME;
END_VAR
IF IN THEN
    IF NOT M THEN
        M := TRUE;
        StartTime := TIME();
    END_IF
    IF NOT Q THEN
        ET := TIME() - StartTime;
        IF ET >= PT THEN
            Q := TRUE;
            ET := PT;
        END_IF
    END_IF
ELSE
    Q := FALSE;
    ET := T#0S;
    M := FALSE;
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK TOF
VAR_INPUT
    IN : BOOL;   // Q follows IN at once; a falling edge starts the timer
    PT : TIME;   // time Q stays on after IN drops
END_VAR
VAR_OUTPUT
    Q  : BOOL;
    ET : TIME;
END_VAR
VAR
    {attribute 'hide'} M : BOOL;
    {attribute 'hide'} StartTime : TIME;
END_VAR
IF IN THEN
    Q := TRUE;
    ET := T#0S;
    M := TRUE;
ELSE
    IF M THEN
        M := FALSE;
        StartTime := TIME();
    END_IF
    IF Q THEN
        ET := TIME() - StartTime;
        IF ET >= PT THEN
            Q := FALSE;
            ET := PT;
        END_IF
    END_IF
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK TP
VAR_INPUT
    IN : BOOL;   // a rising edge starts the pulse
    PT : TIME;   // length of the pulse
END_VAR
VAR_OUTPUT
    Q  : BOOL;
    ET : TIME;
END_VAR
VAR
    {attribute 'hide'} M : BOOL;
    {attribute 'hide'} StartTime : TIME;
END_VAR
IF Q THEN
    ET := TIME() - StartTime;
    IF ET >= PT THEN
        Q := FALSE;
        ET := PT;
    END_IF
ELSIF IN AND NOT M THEN
    StartTime := TIME();
    ET := T#0S;
    Q := PT > T#0S;
ELSIF NOT IN THEN
    ET := T#0S;
END_IF
M := IN;
END_FUNCTION_BLOCK

FUNCTION_BLOCK LTON
VAR_INPUT IN : BOOL; PT : LTIME; END_VAR
VAR_OUTPUT Q : BOOL; ET : LTIME; END_VAR
VAR {attribute 'hide'} M : BOOL; {attribute 'hide'} StartTime : LTIME; END_VAR
IF IN THEN
    IF NOT M THEN M := TRUE; StartTime := LTIME(); END_IF
    IF NOT Q THEN
        ET := LTIME() - StartTime;
        IF ET >= PT THEN Q := TRUE; ET := PT; END_IF
    END_IF
ELSE
    Q := FALSE; ET := LTIME#0NS; M := FALSE;
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK LTOF
VAR_INPUT IN : BOOL; PT : LTIME; END_VAR
VAR_OUTPUT Q : BOOL; ET : LTIME; END_VAR
VAR {attribute 'hide'} M : BOOL; {attribute 'hide'} StartTime : LTIME; END_VAR
IF IN THEN
    Q := TRUE; ET := LTIME#0NS; M := TRUE;
ELSE
    IF M THEN M := FALSE; StartTime := LTIME(); END_IF
    IF Q THEN
        ET := LTIME() - StartTime;
        IF ET >= PT THEN Q := FALSE; ET := PT; END_IF
    END_IF
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK LTP
VAR_INPUT IN : BOOL; PT : LTIME; END_VAR
VAR_OUTPUT Q : BOOL; ET : LTIME; END_VAR
VAR {attribute 'hide'} M : BOOL; {attribute 'hide'} StartTime : LTIME; END_VAR
IF Q THEN
    ET := LTIME() - StartTime;
    IF ET >= PT THEN Q := FALSE; ET := PT; END_IF
ELSIF IN AND NOT M THEN
    StartTime := LTIME(); ET := LTIME#0NS; Q := PT > LTIME#0NS;
ELSIF NOT IN THEN
    ET := LTIME#0NS;
END_IF
M := IN;
END_FUNCTION_BLOCK

FUNCTION_BLOCK R_TRIG
VAR_INPUT
    CLK : BOOL;  // signal to watch
END_VAR
VAR_OUTPUT
    Q : BOOL;    // TRUE for one cycle when CLK goes from FALSE to TRUE
END_VAR
VAR
    {attribute 'hide'} M : BOOL;
END_VAR
Q := CLK AND NOT M;
M := CLK;
END_FUNCTION_BLOCK

FUNCTION_BLOCK F_TRIG
VAR_INPUT
    CLK : BOOL;  // signal to watch
END_VAR
VAR_OUTPUT
    Q : BOOL;    // TRUE for one cycle when CLK goes from TRUE to FALSE
END_VAR
VAR
    {attribute 'hide'} M : BOOL := TRUE;
END_VAR
Q := NOT CLK AND NOT M;
M := NOT CLK;
END_FUNCTION_BLOCK

FUNCTION_BLOCK CTU
VAR_INPUT
    CU : BOOL;     // counts up on a rising edge
    RESET : BOOL;  // sets CV back to 0
    PV : WORD;     // Q is set when CV reaches this value
END_VAR
VAR_OUTPUT
    Q : BOOL;
    CV : WORD;
END_VAR
VAR
    {attribute 'hide'} M : BOOL;
END_VAR
IF RESET THEN
    CV := 0;
ELSIF CU AND NOT M AND CV < 65535 THEN
    CV := CV + 1;
END_IF
Q := CV >= PV;
M := CU;
END_FUNCTION_BLOCK

FUNCTION_BLOCK CTD
VAR_INPUT
    CD : BOOL;     // counts down on a rising edge
    LOAD : BOOL;   // loads PV into CV
    PV : WORD;
END_VAR
VAR_OUTPUT
    Q : BOOL;      // TRUE when CV has reached 0
    CV : WORD;
END_VAR
VAR
    {attribute 'hide'} M : BOOL;
END_VAR
IF LOAD THEN
    CV := PV;
ELSIF CD AND NOT M AND CV > 0 THEN
    CV := CV - 1;
END_IF
Q := CV = 0;
M := CD;
END_FUNCTION_BLOCK

FUNCTION_BLOCK CTUD
VAR_INPUT
    CU : BOOL;
    CD : BOOL;
    RESET : BOOL;
    LOAD : BOOL;
    PV : WORD;
END_VAR
VAR_OUTPUT
    QU : BOOL;     // TRUE when CV has reached PV
    QD : BOOL;     // TRUE when CV has reached 0
    CV : WORD;
END_VAR
VAR
    {attribute 'hide'} MU : BOOL;
    {attribute 'hide'} MD : BOOL;
END_VAR
IF RESET THEN
    CV := 0;
ELSIF LOAD THEN
    CV := PV;
ELSE
    IF CU AND NOT MU AND CV < 65535 THEN
        CV := CV + 1;
    END_IF
    IF CD AND NOT MD AND CV > 0 THEN
        CV := CV - 1;
    END_IF
END_IF
QU := CV >= PV;
QD := CV = 0;
MU := CU;
MD := CD;
END_FUNCTION_BLOCK

FUNCTION_BLOCK SR
VAR_INPUT
    SET1 : BOOL;   // set wins
    RESET : BOOL;
END_VAR
VAR_OUTPUT
    Q1 : BOOL;
END_VAR
Q1 := SET1 OR (NOT RESET AND Q1);
END_FUNCTION_BLOCK

FUNCTION_BLOCK RS
VAR_INPUT
    SET : BOOL;
    RESET1 : BOOL; // reset wins
END_VAR
VAR_OUTPUT
    Q1 : BOOL;
END_VAR
Q1 := NOT RESET1 AND (SET OR Q1);
END_FUNCTION_BLOCK

TYPE PlcTaskSystemInfo :
STRUCT
    ObjId : UDINT;
    CycleTime : UDINT;           // in units of 100 ns
    Priority : UINT;
    AdsPort : UINT;
    CycleCount : UDINT;
    DcTaskTime : LINT;
    LastExecTime : UDINT;
    FirstCycle : BOOL;           // TRUE during the very first cycle after start
    CycleTimeExceeded : BOOL;
    InCallAfterOutputUpdate : BOOL;
    RTViolation : BOOL;
    TaskName : STRING(63);
END_STRUCT
END_TYPE

FUNCTION GETCURTASKINDEXEX : BYTE
GETCURTASKINDEXEX := 1;
END_FUNCTION

FUNCTION_BLOCK GETCURTASKINDEX
VAR_OUTPUT
    index : BYTE;
END_VAR
index := 1;
END_FUNCTION_BLOCK

TYPE EPlcPersistentStatus : (PS_None, PS_All, PS_Partial); END_TYPE

// What the PLC knows about itself (TwinCAT_SystemInfoVarList._AppInfo).
TYPE PlcAppSystemInfo :
STRUCT
    ObjId : OTCID;
    TaskCnt : UDINT := 1;
    OnlineChangeCnt : UDINT;
    Flags : DWORD;
    AdsPort : UINT := 851;
    BootDataLoaded : BOOL;
    OldBootData : BOOL;
    AppTimestamp : DT;
    KeepOutputsOnBP : BOOL;
    ShutdownInProgress : BOOL;
    LicensesPending : BOOL;
    BSODOccured : BOOL;
    LoggedIn : BOOL;
    PersistentStatus : EPlcPersistentStatus;
    TComSrvPtr : PVOID;
    AppName : STRING(63) := 'Port_851';
    ProjectName : STRING(63) := 'FirstScan';
    ActivePlcForces : BOOL;
    ActiveIoForces : BOOL;
END_STRUCT
END_TYPE

VAR_GLOBAL
    _TaskInfo : ARRAY[1..1] OF PlcTaskSystemInfo;
    _AppInfo : PlcAppSystemInfo;
END_VAR

// The time in units of 100 ns as two halves. It is the PLC's own time: it stands still within a cycle.
FUNCTION_BLOCK GETCPUCOUNTER
VAR_OUTPUT
    cpuCntLoDW : UDINT;
    cpuCntHiDW : UDINT;
END_VAR
VAR
    {attribute 'hide'} _n : ULINT;
END_VAR
_n := TIME_TO_ULINT(TIME()) * 10000;
cpuCntLoDW := ULINT_TO_UDINT(_n MOD 4294967296);
cpuCntHiDW := ULINT_TO_UDINT(_n / 4294967296);
END_FUNCTION_BLOCK

// The same count for the PLC task alone, as one number.
FUNCTION_BLOCK GETCPUACCOUNT
VAR_OUTPUT
    cpuAccountDW : UDINT;
END_VAR
cpuAccountDW := ULINT_TO_UDINT((TIME_TO_ULINT(TIME()) * 10000) MOD 4294967296);
END_FUNCTION_BLOCK

// One character from its code, and back.
FUNCTION F_ToCHR : STRING
VAR_INPUT
    c : BYTE;
END_VAR
F_ToCHR := ' ';
F_ToCHR[0] := c;
END_FUNCTION

FUNCTION F_ToASC : BYTE
VAR_INPUT
    str : STRING;
END_VAR
F_ToASC := str[0];
END_FUNCTION

// The version a library carries, in the constant TwinCAT generates for it: stLibVersion_<library>.
TYPE ST_LibVersion :
STRUCT
    iMajor : UINT;
    iMinor : UINT;
    iBuild : UINT;
    iRevision : UINT;
    nFlags : DWORD;
    sVersion : STRING(23);
END_STRUCT
END_TYPE

// -1: the library is older than asked for, 0: exactly that version, 1: newer
FUNCTION F_CmpLibVersion : DINT
VAR_INPUT
    stVersion : ST_LibVersion;
    iMajor : UINT;
    iMinor : UINT;
    iBuild : UINT;
    iRevision : UINT;
END_VAR
IF stVersion.iMajor <> iMajor THEN F_CmpLibVersion := SEL(stVersion.iMajor > iMajor, -1, 1);
ELSIF stVersion.iMinor <> iMinor THEN F_CmpLibVersion := SEL(stVersion.iMinor > iMinor, -1, 1);
ELSIF stVersion.iBuild <> iBuild THEN F_CmpLibVersion := SEL(stVersion.iBuild > iBuild, -1, 1);
ELSIF stVersion.iRevision <> iRevision THEN F_CmpLibVersion := SEL(stVersion.iRevision > iRevision, -1, 1);
ELSE F_CmpLibVersion := 0;
END_IF
END_FUNCTION

// __SYSTEM: what the compiler itself brings along
{attribute 'qualified_only'}
TYPE TYPE_CLASS : (TYPE_BOOL := 0, TYPE_BIT, TYPE_BYTE, TYPE_WORD, TYPE_DWORD, TYPE_LWORD, TYPE_SINT, TYPE_INT, TYPE_DINT, TYPE_LINT,
    TYPE_USINT, TYPE_UINT, TYPE_UDINT, TYPE_ULINT, TYPE_REAL, TYPE_LREAL, TYPE_STRING, TYPE_WSTRING, TYPE_TIME, TYPE_DATE,
    TYPE_DATEANDTIME, TYPE_TIMEOFDAY, TYPE_POINTER, TYPE_REFERENCE, TYPE_SUBRANGE, TYPE_ENUM, TYPE_ARRAY, TYPE_PARAMS, TYPE_USERDEF, TYPE_NONE,
    TYPE_ANY, TYPE_ANYBIT, TYPE_ANYDATE, TYPE_ANYINT, TYPE_ANYNUM, TYPE_ANYREAL, TYPE_LAZY, TYPE_LTIME, TYPE_BITCONST,
    TYPE_INTERFACE) DWORD;     // TwinCAT has this last one too; its number (39 here) is not in the documentation
END_TYPE

// IBaseLibrary.TypeClass is the same list
TYPE TypeClass : TYPE_CLASS; END_TYPE

// What an input of type ANY holds: where the variable is, what it is and how many bytes it has.
TYPE ANY :
STRUCT
    pValue : POINTER TO BYTE;
    TypeClass : TYPE_CLASS;
    diSize : DINT;
END_STRUCT
END_TYPE

// The same, for an input that takes only some kinds of variable: whole numbers, numbers, bit
// strings, dates and times, strings.
TYPE ANY_INT : STRUCT pValue : POINTER TO BYTE; TypeClass : TYPE_CLASS; diSize : DINT; END_STRUCT END_TYPE
TYPE ANY_REAL : STRUCT pValue : POINTER TO BYTE; TypeClass : TYPE_CLASS; diSize : DINT; END_STRUCT END_TYPE
TYPE ANY_NUM : STRUCT pValue : POINTER TO BYTE; TypeClass : TYPE_CLASS; diSize : DINT; END_STRUCT END_TYPE
TYPE ANY_BIT : STRUCT pValue : POINTER TO BYTE; TypeClass : TYPE_CLASS; diSize : DINT; END_STRUCT END_TYPE
TYPE ANY_DATE : STRUCT pValue : POINTER TO BYTE; TypeClass : TYPE_CLASS; diSize : DINT; END_STRUCT END_TYPE
TYPE ANY_STRING : STRUCT pValue : POINTER TO BYTE; TypeClass : TYPE_CLASS; diSize : DINT; END_STRUCT END_TYPE

// What __VARINFO tells about a variable. The numbers of the memory areas are not in the documentation.
{attribute 'qualified_only'}
TYPE MEMORY_AREA : (MEM_GLOBAL, MEM_LOCAL, MEM_MEMORY, MEM_INPUT, MEM_OUTPUT, MEM_RETAIN); END_TYPE

TYPE VAR_INFO :
STRUCT
    ByteAddress : DWORD;        // a number that stands for the place; FirstScan has no real addresses
    ByteOffset : DWORD;
    Area : DINT;
    BitNo : INT;                // -1 for all but BOOL
    BitSize : INT;
    BitAddress : UDINT;
    TypeClass : TYPE_CLASS;
    TypeName : STRING(79);
    NumElements : UDINT;
    BaseTypeClass : TYPE_CLASS;
    ElemBitSize : UDINT;
    MemoryArea : MEMORY_AREA;
    Symbol : STRING(39);        // the name of the variable
    Comment : STRING(79);
END_STRUCT
END_TYPE

// Tc3_Module: what every TwinCAT object has. Here nothing is counted and nothing is looked up;
// the three methods are there so that blocks written for TwinCAT, which must have them, fit.
TYPE GUID :
STRUCT
    Data1 : DWORD;
    Data2 : WORD;
    Data3 : WORD;
    Data4 : ARRAY[0..7] OF BYTE;
END_STRUCT
END_TYPE
TYPE IID : GUID; END_TYPE
TYPE CLSID : GUID; END_TYPE

INTERFACE ITcUnknown
METHOD TcAddRef : UDINT
END_METHOD
METHOD TcQueryInterface : HRESULT
VAR_INPUT
    iid : REFERENCE TO IID;
    pipItf : POINTER TO PVOID;
END_VAR
END_METHOD
METHOD TcRelease : UDINT
END_METHOD
END_INTERFACE

// Every interface can be asked for another one with __QUERYINTERFACE.
INTERFACE IQueryInterface
END_INTERFACE

VAR_GLOBAL CONSTANT
    ADSLOG_MSGTYPE_HINT : DWORD := 16#01;
    ADSLOG_MSGTYPE_WARN : DWORD := 16#02;
    ADSLOG_MSGTYPE_ERROR : DWORD := 16#04;
    ADSLOG_MSGTYPE_LOG : DWORD := 16#10;
    ADSLOG_MSGTYPE_MSGBOX : DWORD := 16#20;
    ADSLOG_MSGTYPE_RESOURCE : DWORD := 16#40;
    ADSLOG_MSGTYPE_STRING : DWORD := 16#80;
    PI : LREAL := 3.14159265358979323846;
    MAX_STRING_LENGTH : UDINT := 255;
    DEFAULT_ADS_TIMEOUT : TIME := T#5S;
    S_OK : HRESULT := 0;
    S_FALSE : HRESULT := 1;
    E_NOTIMPL : HRESULT := -2147467263;
    E_POINTER : HRESULT := -2147467261;
    E_FAIL : HRESULT := -2147467259;
    E_PENDING : HRESULT := -2147483638;
    E_OUTOFMEMORY : HRESULT := -2147024882;
    E_INVALIDARG : HRESULT := -2147024809;
END_VAR
`

// ───────── TcUnit ─────────
// A small stand-in for the TcUnit library (https://tcunit.org), enough to run
// test suites written for it: FB_TestSuite, TEST, TEST_ORDERED, TEST_FINISHED,
// TEST_FINISHED_NAMED, RUN and the AssertEquals_* / AssertTrue / AssertFalse
// methods. It is only compiled into projects that mention FB_TestSuite.

export const TCUNIT_NAME = '(TcUnit)'

const ASSERT_TYPES: [string, string][] = [
  ['BOOL', 'BOOL'], ['BYTE', 'BYTE'], ['DATE', 'DATE'], ['DATE_AND_TIME', 'DT'], ['DINT', 'DINT'], ['DWORD', 'DWORD'],
  ['INT', 'INT'], ['LINT', 'LINT'], ['LTIME', 'LTIME'], ['LWORD', 'LWORD'], ['SINT', 'SINT'], ['STRING', 'STRING(255)'],
  ['TIME', 'TIME'], ['TIME_OF_DAY', 'TOD'], ['UDINT', 'UDINT'], ['UINT', 'UINT'], ['ULINT', 'ULINT'], ['USINT', 'USINT'],
  ['WORD', 'WORD'], ['WSTRING', 'WSTRING(255)'],
]

export const TCUNIT = `
TYPE ST_TcUnitTest :
STRUCT
    Name     : STRING(255);
    Finished : BOOL;
    Failed   : BOOL;
    Asserts  : UDINT;
    Message  : STRING(255);
END_STRUCT
END_TYPE

VAR_GLOBAL
    __tcSuites     : ARRAY[1..256] OF POINTER TO FB_TestSuite;
    __tcSuiteCount : INT;
    __tcCurrent    : POINTER TO FB_TestSuite;
    __tcReported   : BOOL;
END_VAR

FUNCTION_BLOCK FB_TestSuite
VAR
    {attribute 'hide'} __tests : ARRAY[1..128] OF ST_TcUnitTest;
    {attribute 'hide'} __count : INT;
    {attribute 'hide'} __cur   : INT;
    {attribute 'hide'} __calls : UDINT;
END_VAR

METHOD FB_init : BOOL
VAR_INPUT
    bInitRetains : BOOL;
    bInCopyCode  : BOOL;
END_VAR
IF __tcSuiteCount < 256 THEN
    __tcSuiteCount := __tcSuiteCount + 1;
    __tcSuites[__tcSuiteCount] := THIS;
END_IF
END_METHOD

METHOD __Find : INT
VAR_INPUT sName : STRING(255); END_VAR
VAR i : INT; END_VAR
FOR i := 1 TO __count DO
    IF __tests[i].Name = sName THEN
        __Find := i;
        RETURN;
    END_IF
END_FOR
IF __count < 128 THEN
    __count := __count + 1;
    __tests[__count].Name := sName;
    __Find := __count;
END_IF
END_METHOD

METHOD __Begin : BOOL
VAR_INPUT sName : STRING(255); bOrdered : BOOL; END_VAR
VAR i, k : INT; END_VAR
i := __Find(sName);
__cur := 0;
IF i = 0 THEN RETURN; END_IF
IF __tests[i].Finished THEN RETURN; END_IF
IF bOrdered THEN
    FOR k := 1 TO i - 1 DO
        IF NOT __tests[k].Finished THEN RETURN; END_IF
    END_FOR
END_IF
__cur := i;
__Begin := TRUE;
END_METHOD

METHOD __End
VAR_INPUT sName : STRING(255); END_VAR
VAR i : INT; END_VAR
IF sName = '' THEN
    i := __cur;
ELSE
    i := __Find(sName);
END_IF
IF i > 0 THEN __tests[i].Finished := TRUE; END_IF
IF i = __cur THEN __cur := 0; END_IF
END_METHOD

METHOD __Check
VAR_INPUT bOk : BOOL; sExpected : STRING(255); sActual : STRING(255); sMessage : STRING(255); END_VAR
IF __cur = 0 THEN RETURN; END_IF
__tests[__cur].Asserts := __tests[__cur].Asserts + 1;
IF NOT bOk AND NOT __tests[__cur].Failed THEN
    __tests[__cur].Failed := TRUE;
    __tests[__cur].Message := CONCAT(CONCAT(CONCAT('expected ', sExpected), CONCAT(' but got ', sActual)), SEL(sMessage = '', CONCAT('. ', sMessage), ''));
END_IF
END_METHOD

METHOD __AfterCall
__calls := __calls + 1;
__cur := 0;
END_METHOD

METHOD __Done : BOOL
VAR i : INT; END_VAR
IF __calls = 0 THEN RETURN; END_IF
FOR i := 1 TO __count DO
    IF NOT __tests[i].Finished THEN RETURN; END_IF
END_FOR
__Done := TRUE;
END_METHOD

METHOD __Report
VAR_OUTPUT nTests : INT; nFailed : INT; END_VAR
VAR i : INT; END_VAR
nTests := __count;
FOR i := 1 TO __count DO
    IF __tests[i].Failed THEN
        nFailed := nFailed + 1;
        ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, 'Test failed: %s', CONCAT(CONCAT(__tests[i].Name, ': '), __tests[i].Message));
    ELSE
        ADSLOGSTR(ADSLOG_MSGTYPE_HINT, 'Test passed: %s', __tests[i].Name);
    END_IF
END_FOR
END_METHOD

METHOD AssertTrue
VAR_INPUT Condition : BOOL; Message : STRING(255); END_VAR
__Check(Condition, 'TRUE', 'FALSE', Message);
END_METHOD

METHOD AssertFalse
VAR_INPUT Condition : BOOL; Message : STRING(255); END_VAR
__Check(NOT Condition, 'FALSE', 'TRUE', Message);
END_METHOD

METHOD AssertEquals_REAL
VAR_INPUT Expected : REAL; Actual : REAL; Delta : REAL; Message : STRING(255); END_VAR
__Check(ABS(Expected - Actual) <= Delta, TO_STRING(Expected), TO_STRING(Actual), Message);
END_METHOD

METHOD AssertEquals_LREAL
VAR_INPUT Expected : LREAL; Actual : LREAL; Delta : LREAL; Message : STRING(255); END_VAR
__Check(ABS(Expected - Actual) <= Delta, TO_STRING(Expected), TO_STRING(Actual), Message);
END_METHOD
${ASSERT_TYPES.map(([name, type]) => `
METHOD AssertEquals_${name}
VAR_INPUT Expected : ${type}; Actual : ${type}; Message : STRING(255); END_VAR
__Check(Expected = Actual, TO_STRING(Expected), TO_STRING(Actual), Message);
END_METHOD
`).join('')}
END_FUNCTION_BLOCK

FUNCTION TEST : BOOL
VAR_INPUT TestName : STRING(255); END_VAR
IF __tcCurrent <> 0 THEN
    TEST := __tcCurrent^.__Begin(TestName, FALSE);
END_IF
END_FUNCTION

FUNCTION TEST_ORDERED : BOOL
VAR_INPUT TestName : STRING(255); END_VAR
IF __tcCurrent <> 0 THEN
    TEST_ORDERED := __tcCurrent^.__Begin(TestName, TRUE);
END_IF
END_FUNCTION

FUNCTION TEST_FINISHED : BOOL
IF __tcCurrent <> 0 THEN
    __tcCurrent^.__End('');
END_IF
END_FUNCTION

FUNCTION TEST_FINISHED_NAMED : BOOL
VAR_INPUT TestName : STRING(255); END_VAR
IF __tcCurrent <> 0 THEN
    __tcCurrent^.__End(TestName);
END_IF
END_FUNCTION

// Calls every test suite once. Put TcUnit.RUN(); in a program, as with the real library.
FUNCTION RUN : BOOL
VAR
    i : INT;
    bAll : BOOL;
    nTests, nFailed, a, b : INT;
END_VAR
bAll := __tcSuiteCount > 0;
FOR i := 1 TO __tcSuiteCount DO
    __tcCurrent := __tcSuites[i];
    __tcSuites[i]^();
    __tcSuites[i]^.__AfterCall();
    IF NOT __tcSuites[i]^.__Done() THEN
        bAll := FALSE;
    END_IF
END_FOR
__tcCurrent := 0;
IF bAll AND NOT __tcReported THEN
    __tcReported := TRUE;
    FOR i := 1 TO __tcSuiteCount DO
        __tcSuites[i]^.__Report(nTests => a, nFailed => b);
        nTests := nTests + a;
        nFailed := nFailed + b;
    END_FOR
    IF nFailed > 0 THEN
        ADSLOGSTR(ADSLOG_MSGTYPE_ERROR, 'Tests finished: %s', CONCAT(CONCAT(INT_TO_STRING(nTests), ' tests, '), CONCAT(INT_TO_STRING(nFailed), ' failed')));
    ELSE
        ADSLOGSTR(ADSLOG_MSGTYPE_HINT, 'Tests finished: %s', CONCAT(INT_TO_STRING(nTests), ' tests, all passed'));
    END_IF
END_IF
RUN := bAll;
END_FUNCTION

FUNCTION RUN_IN_SEQUENCE : BOOL
RUN_IN_SEQUENCE := RUN();
END_FUNCTION
`
