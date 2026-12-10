// FirstScan's own versions of everyday blocks from Beckhoff's Tc2_System and Tc2_Utilities
// libraries: dates and times, text formatting, a ring buffer for strings, a PID controller.
// They have the names, inputs and outputs that Beckhoff documents, so code written for
// TwinCAT compiles and behaves the same here. No Beckhoff code is used.
//
// Written in Structured Text and compiled with a project when the project mentions one of
// these names. The helpers whose names begin with __FS_ are in natives.ts.

/** F_BOOL, F_DINT …: they wrap a value for FB_FormatString. */
const ARG_FUNCTIONS: [string, string, string, string][] = [
  // name, type, kind, size in bytes
  ['F_BOOL', 'BOOL', 'ARGTYPE_BOOL', '1'], ['F_BYTE', 'BYTE', 'ARGTYPE_BYTE', '1'], ['F_WORD', 'WORD', 'ARGTYPE_WORD', '2'],
  ['F_DWORD', 'DWORD', 'ARGTYPE_DWORD', '4'], ['F_LWORD', 'LWORD', 'ARGTYPE_LWORD', '8'],
  ['F_SINT', 'SINT', 'ARGTYPE_SINT', '1'], ['F_INT', 'INT', 'ARGTYPE_INT', '2'], ['F_DINT', 'DINT', 'ARGTYPE_DINT', '4'],
  ['F_LINT', 'LINT', 'ARGTYPE_LARGE', '8'], ['F_USINT', 'USINT', 'ARGTYPE_USINT', '1'], ['F_UINT', 'UINT', 'ARGTYPE_UINT', '2'],
  ['F_UDINT', 'UDINT', 'ARGTYPE_UDINT', '4'], ['F_ULINT', 'ULINT', 'ARGTYPE_ULARGE', '8'],
  ['F_REAL', 'REAL', 'ARGTYPE_REAL', '4'], ['F_LREAL', 'LREAL', 'ARGTYPE_LREAL', '8'],
]

const ARGS10 = Array.from({ length: 10 }, (_, i) => `arg${i + 1}`)

export const UTILITIES = `
TYPE TIMESTRUCT :
STRUCT
    wYear : WORD;
    wMonth : WORD;          // 1 = January
    wDayOfWeek : WORD;      // 0 = Sunday
    wDay : WORD;
    wHour : WORD;
    wMinute : WORD;
    wSecond : WORD;
    wMilliseconds : WORD;
END_STRUCT
END_TYPE

TYPE T_FILETIME :
STRUCT
    dwLowDateTime : DWORD;
    dwHighDateTime : DWORD;
END_STRUCT
END_TYPE

TYPE OTSTRUCT :
STRUCT
    wWeek : WORD;
    wDay : WORD;
    wHour : WORD;
    wMinute : WORD;
    wSecond : WORD;
    wMilliseconds : WORD;
END_STRUCT
END_TYPE

TYPE PROFILERSTRUCT :
STRUCT
    LastExecTime : DWORD;       // microseconds
    MinExecTime : DWORD;
    MaxExecTime : DWORD;
    AverageExecTime : DWORD;
    MeasureCycle : DWORD;       // number of measurements
END_STRUCT
END_TYPE

// The same address as a structure of bytes, as an I/O device gives it (its "AdsAddr").
TYPE AMSADDR :
STRUCT
    netId : T_AmsNetIdArr;
    port : WORD;
END_STRUCT
END_TYPE

TYPE ST_AmsAddr :
STRUCT
    netId : T_AmsNetIdArr;
    port : T_AmsPort;
END_STRUCT
END_TYPE

TYPE T_AmsNetIdArr : ARRAY[0..5] OF BYTE; END_TYPE
TYPE T_IPv4AddrArr : ARRAY[0..3] OF BYTE; END_TYPE

TYPE E_TimeZoneID : (eTimeZoneID_Invalid := -1, eTimeZoneID_Unknown := 0, eTimeZoneID_Standard := 1, eTimeZoneID_Daylight := 2) DINT; END_TYPE

TYPE E_ArgType : (
    ARGTYPE_UNKNOWN := 0, ARGTYPE_BYTE, ARGTYPE_WORD, ARGTYPE_DWORD, ARGTYPE_REAL, ARGTYPE_LREAL, ARGTYPE_SINT, ARGTYPE_INT,
    ARGTYPE_DINT, ARGTYPE_USINT, ARGTYPE_UINT, ARGTYPE_UDINT, ARGTYPE_STRING, ARGTYPE_BOOL, ARGTYPE_BIGTYPE, ARGTYPE_ULARGE,
    ARGTYPE_UHUGE, ARGTYPE_LARGE, ARGTYPE_HUGE, ARGTYPE_LWORD);
END_TYPE

TYPE T_Arg :
STRUCT
    eType : E_ArgType := ARGTYPE_UNKNOWN;
    cbLen : UDINT := 0;
    pData : PVOID := 0;
    {attribute 'hide'} __n : LREAL;          // FirstScan keeps the value itself, not a pointer to it
    {attribute 'hide'} __s : T_MaxString;
END_STRUCT
END_TYPE

VAR_GLOBAL CONSTANT
    EMPTY_ARG_VALUE : T_Arg;
END_VAR

${ARG_FUNCTIONS.map(([name, type, kind, size]) => `
FUNCTION ${name} : T_Arg
VAR_INPUT
    in : ${type};
END_VAR
${name}.eType := ${kind};
${name}.cbLen := ${size};
${type === 'BOOL' ? `IF in THEN ${name}.__n := 1.0; END_IF` : `${name}.__n := in;`}
END_FUNCTION
`).join('')}
FUNCTION F_STRING : T_Arg
VAR_INPUT
    in : T_MaxString;
END_VAR
F_STRING.eType := ARGTYPE_STRING;
F_STRING.cbLen := INT_TO_UDINT(LEN(in)) + 1;
F_STRING.__s := in;
END_FUNCTION

FUNCTION_BLOCK FB_FormatString
VAR_INPUT
    sFormat : T_MaxString;      // like C's printf: %d %u %x %X %b %o %f %e %g %s %c, with width and precision
${ARGS10.map(a => `    ${a} : T_Arg;`).join('\n')}
END_VAR
VAR_OUTPUT
    bError : BOOL;
    nErrId : UDINT;
    sOut : T_MaxString;
END_VAR
nErrId := __FS_FORMATERR(sFormat, ${ARGS10.join(', ')});
bError := nErrId <> 0;
sOut := __FS_FORMAT(sFormat, ${ARGS10.join(', ')});
END_FUNCTION_BLOCK

// ───────── dates and times ─────────

FUNCTION __FS_TS : TIMESTRUCT
VAR_INPUT
    ms : LREAL;     // milliseconds since 1970
END_VAR
__FS_TS.wYear := DINT_TO_WORD(__FS_DATEPART(ms, 0));
__FS_TS.wMonth := DINT_TO_WORD(__FS_DATEPART(ms, 1));
__FS_TS.wDay := DINT_TO_WORD(__FS_DATEPART(ms, 2));
__FS_TS.wHour := DINT_TO_WORD(__FS_DATEPART(ms, 3));
__FS_TS.wMinute := DINT_TO_WORD(__FS_DATEPART(ms, 4));
__FS_TS.wSecond := DINT_TO_WORD(__FS_DATEPART(ms, 5));
__FS_TS.wMilliseconds := DINT_TO_WORD(__FS_DATEPART(ms, 6));
__FS_TS.wDayOfWeek := DINT_TO_WORD(__FS_DATEPART(ms, 7));
END_FUNCTION

FUNCTION __FS_MS : LREAL
VAR_INPUT
    ts : TIMESTRUCT;
END_VAR
__FS_MS := __FS_MKMS(ts.wYear, ts.wMonth, ts.wDay, ts.wHour, ts.wMinute, ts.wSecond, ts.wMilliseconds);
END_FUNCTION

FUNCTION __FS_TS_FT64 : T_FILETIME64
VAR_INPUT
    ts : TIMESTRUCT;
END_VAR
__FS_TS_FT64 := LREAL_TO_ULINT((__FS_MS(ts) + 11644473600000.0) * 10000.0);
END_FUNCTION

FUNCTION __FS_FT64_TS : TIMESTRUCT
VAR_INPUT
    ft : T_FILETIME64;
END_VAR
__FS_FT64_TS := __FS_TS(ULINT_TO_LREAL(ft) / 10000.0 - 11644473600000.0);
END_FUNCTION

FUNCTION SYSTEMTIME_TO_DT : DT
VAR_INPUT
    TIMESTR : TIMESTRUCT;
END_VAR
SYSTEMTIME_TO_DT := UDINT_TO_DT(LREAL_TO_UDINT(LTRUNC(__FS_MS(TIMESTR) / 1000.0)));
END_FUNCTION

FUNCTION DT_TO_SYSTEMTIME : TIMESTRUCT
VAR_INPUT
    DTIN : DT;
END_VAR
DT_TO_SYSTEMTIME := __FS_TS(UDINT_TO_LREAL(DT_TO_UDINT(DTIN)) * 1000.0);
END_FUNCTION

FUNCTION SYSTEMTIME_TO_STRING : STRING(24)
VAR_INPUT
    in : TIMESTRUCT;
END_VAR
SYSTEMTIME_TO_STRING := __FS_TSSTR(__FS_MS(in));
END_FUNCTION

FUNCTION STRING_TO_SYSTEMTIME : TIMESTRUCT
VAR_INPUT
    in : STRING(23);
END_VAR
STRING_TO_SYSTEMTIME := __FS_TS(__FS_PARSETS(in));
END_FUNCTION

FUNCTION SYSTEMTIME_TO_FILETIME64 : T_FILETIME64
VAR_INPUT
    systemTime : TIMESTRUCT;
END_VAR
SYSTEMTIME_TO_FILETIME64 := __FS_TS_FT64(systemTime);
END_FUNCTION

FUNCTION FILETIME64_TO_SYSTEMTIME : TIMESTRUCT
VAR_INPUT
    fileTime : T_FILETIME64;
END_VAR
FILETIME64_TO_SYSTEMTIME := __FS_FT64_TS(fileTime);
END_FUNCTION

FUNCTION __FS_FT : T_FILETIME
VAR_INPUT
    ft : T_FILETIME64;
END_VAR
__FS_FT.dwHighDateTime := ULINT_TO_DWORD(ft / 4294967296);
__FS_FT.dwLowDateTime := ULINT_TO_DWORD(ft MOD 4294967296);
END_FUNCTION

FUNCTION __FS_FT64 : T_FILETIME64
VAR_INPUT
    ft : T_FILETIME;
END_VAR
__FS_FT64 := DWORD_TO_ULINT(ft.dwHighDateTime) * 4294967296 + DWORD_TO_ULINT(ft.dwLowDateTime);
END_FUNCTION

FUNCTION SYSTEMTIME_TO_FILETIME : T_FILETIME
VAR_INPUT
    systemTime : TIMESTRUCT;
END_VAR
SYSTEMTIME_TO_FILETIME := __FS_FT(__FS_TS_FT64(systemTime));
END_FUNCTION

FUNCTION FILETIME_TO_SYSTEMTIME : TIMESTRUCT
VAR_INPUT
    fileTime : T_FILETIME;
END_VAR
FILETIME_TO_SYSTEMTIME := __FS_FT64_TS(__FS_FT64(fileTime));
END_FUNCTION

FUNCTION FILETIME_TO_DT : DT
VAR_INPUT
    fileTime : T_FILETIME;
END_VAR
FILETIME_TO_DT := FILETIME64_TO_DT(__FS_FT64(fileTime));
END_FUNCTION

FUNCTION DT_TO_FILETIME : T_FILETIME
VAR_INPUT
    DTIN : DT;
END_VAR
DT_TO_FILETIME := __FS_FT(DT_TO_FILETIME64(DTIN));
END_FUNCTION

FUNCTION TIME_TO_OTSTRUCT : OTSTRUCT
VAR_INPUT
    TIN : TIME;
END_VAR
VAR
    ms : UDINT;
END_VAR
ms := TIME_TO_UDINT(TIN);
TIME_TO_OTSTRUCT.wWeek := UDINT_TO_WORD(ms / 604800000);
TIME_TO_OTSTRUCT.wDay := UDINT_TO_WORD((ms MOD 604800000) / 86400000);
TIME_TO_OTSTRUCT.wHour := UDINT_TO_WORD((ms MOD 86400000) / 3600000);
TIME_TO_OTSTRUCT.wMinute := UDINT_TO_WORD((ms MOD 3600000) / 60000);
TIME_TO_OTSTRUCT.wSecond := UDINT_TO_WORD((ms MOD 60000) / 1000);
TIME_TO_OTSTRUCT.wMilliseconds := UDINT_TO_WORD(ms MOD 1000);
END_FUNCTION

FUNCTION OTSTRUCT_TO_TIME : TIME
VAR_INPUT
    OTIN : OTSTRUCT;
END_VAR
OTSTRUCT_TO_TIME := UDINT_TO_TIME(WORD_TO_UDINT(OTIN.wWeek) * 604800000 + WORD_TO_UDINT(OTIN.wDay) * 86400000
    + WORD_TO_UDINT(OTIN.wHour) * 3600000 + WORD_TO_UDINT(OTIN.wMinute) * 60000 + WORD_TO_UDINT(OTIN.wSecond) * 1000
    + WORD_TO_UDINT(OTIN.wMilliseconds));
END_FUNCTION

FUNCTION __FS_LEAP : BOOL
VAR_INPUT
    wYear : WORD;
END_VAR
__FS_LEAP := (wYear MOD 4 = 0 AND wYear MOD 100 <> 0) OR wYear MOD 400 = 0;
END_FUNCTION

FUNCTION __FS_MONTHDAYS : WORD
VAR_INPUT
    wYear : WORD;
    wMonth : WORD;
END_VAR
CASE wMonth OF
    1, 3, 5, 7, 8, 10, 12: __FS_MONTHDAYS := 31;
    4, 6, 9, 11: __FS_MONTHDAYS := 30;
    2: IF __FS_LEAP(wYear) THEN __FS_MONTHDAYS := 29; ELSE __FS_MONTHDAYS := 28; END_IF
ELSE
    __FS_MONTHDAYS := 0;
END_CASE
END_FUNCTION

FUNCTION F_YearIsLeapYear : BOOL
VAR_INPUT
    wYear : WORD;
END_VAR
F_YearIsLeapYear := __FS_LEAP(wYear);
END_FUNCTION

FUNCTION F_GetMaxMonthDays : WORD
VAR_INPUT
    wYear : WORD;
    wMonth : WORD;
END_VAR
F_GetMaxMonthDays := __FS_MONTHDAYS(wYear, wMonth);
END_FUNCTION

// Monday is 1, Sunday is 7
FUNCTION F_GetDayOfWeek : WORD
VAR_INPUT
    in : DT;
END_VAR
F_GetDayOfWeek := DINT_TO_WORD(__FS_DATEPART(UDINT_TO_LREAL(DT_TO_UDINT(in)) * 1000.0, 7));
IF F_GetDayOfWeek = 0 THEN F_GetDayOfWeek := 7; END_IF
END_FUNCTION

// The calendar week of ISO 8601: weeks start on Monday, and week 1 has the year's first Thursday
FUNCTION F_GetWeekOfTheYear : WORD
VAR_INPUT
    in : DT;
END_VAR
F_GetWeekOfTheYear := DINT_TO_WORD(__FS_DATEPART(UDINT_TO_LREAL(DT_TO_UDINT(in)) * 1000.0, 8));
END_FUNCTION

FUNCTION F_GetDOYOfYearMonthDay : WORD
VAR_INPUT
    wYear : WORD;
    wMonth : WORD;
    wDay : WORD;
END_VAR
VAR
    m : WORD;
END_VAR
F_GetDOYOfYearMonthDay := wDay;
m := 1;
WHILE m < wMonth AND m <= 12 DO
    F_GetDOYOfYearMonthDay := F_GetDOYOfYearMonthDay + __FS_MONTHDAYS(wYear, m);
    m := m + 1;
END_WHILE
END_FUNCTION

FUNCTION_BLOCK NT_GetTime
VAR_INPUT
    NETID : T_AmsNetId;
    START : BOOL;               // a rising edge reads the clock
    TMOUT : TIME := DEFAULT_ADS_TIMEOUT;
END_VAR
VAR_OUTPUT
    BUSY : BOOL;
    ERR : BOOL;
    ERRID : UDINT;
    TIMESTR : TIMESTRUCT;       // local time
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF BUSY THEN
    TIMESTR := __FS_TS(__FS_CLOCK(1));
    BUSY := FALSE;
ELSIF START AND NOT _last THEN
    BUSY := TRUE;
    ERR := FALSE;
    ERRID := 0;
END_IF
_last := START;
END_FUNCTION_BLOCK

// ───────── time zones and setting the clock ─────────
// The simulated PLC keeps a clock and a fixed distance from UTC (see PlcOptions). It has no
// daylight saving rules of its own; the two conversion blocks follow the rules they are given.

TYPE ST_TimeZoneInformation :
STRUCT
    bias : DINT;                    // minutes: UTC = local time + bias
    standardName : STRING(31);
    standardDate : TIMESTRUCT;      // when standard time begins: wMonth, wDayOfWeek, wDay (1..5, 5 = last), wHour; wMonth 0 = no rule
    standardBias : DINT;
    daylightName : STRING(31);
    daylightDate : TIMESTRUCT;      // when daylight saving time begins
    daylightBias : DINT;
END_STRUCT
END_TYPE

FUNCTION __FS_TZ : DINT
VAR_INPUT
    ms : LREAL;
    local : BOOL;
    tz : ST_TimeZoneInformation;
END_VAR
__FS_TZ := __FS_TZPART(ms, local, tz.bias, tz.standardBias, tz.daylightBias,
    tz.standardDate.wMonth, tz.standardDate.wDayOfWeek, tz.standardDate.wDay, tz.standardDate.wHour, tz.standardDate.wMinute,
    tz.daylightDate.wMonth, tz.daylightDate.wDayOfWeek, tz.daylightDate.wDay, tz.daylightDate.wHour, tz.daylightDate.wMinute);
END_FUNCTION

FUNCTION_BLOCK FB_GetTimeZoneInformation
VAR_INPUT
    sNetID : T_AmsNetID;
    bExecute : BOOL;
    tTimeout : TIME := DEFAULT_ADS_TIMEOUT;
END_VAR
VAR_OUTPUT
    bBusy : BOOL;
    bError : BOOL;
    nErrID : UDINT;
    tzID : E_TimeZoneID;
    tzInfo : ST_TimeZoneInformation;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
    {attribute 'hide'} _min : DINT;
END_VAR
IF bBusy THEN
    bBusy := FALSE;
    _min := LREAL_TO_DINT((__FS_CLOCK(1) - __FS_CLOCK(0)) / 60000.0);
    tzInfo.bias := -_min;
    tzInfo.standardName := 'Simulated PLC';
    tzInfo.daylightName := '';
    tzInfo.standardBias := 0;
    tzInfo.daylightBias := 0;
    tzInfo.standardDate.wMonth := 0;
    tzInfo.daylightDate.wMonth := 0;
    tzID := eTimeZoneID_Unknown;
ELSIF bExecute AND NOT _last THEN
    bBusy := TRUE;
    bError := FALSE;
    nErrID := 0;
END_IF
_last := bExecute;
END_FUNCTION_BLOCK

// Sets the simulated PLC's distance from UTC. The changeover rules in tzInfo are not kept.
FUNCTION_BLOCK FB_SetTimeZoneInformation
VAR_INPUT
    sNetID : T_AmsNetID;
    tzInfo : ST_TimeZoneInformation;
    bExecute : BOOL;
    tTimeout : TIME := DEFAULT_ADS_TIMEOUT;
END_VAR
VAR_OUTPUT
    bBusy : BOOL;
    bError : BOOL;
    nErrID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF bBusy THEN
    bBusy := FALSE;
    __FS_SETTZ(-tzInfo.bias);
ELSIF bExecute AND NOT _last THEN
    bBusy := TRUE;
    bError := FALSE;
    nErrID := 0;
END_IF
_last := bExecute;
END_FUNCTION_BLOCK

// Local time into UTC by the rules given. In the hour the clock shows twice, the first pass is
// daylight saving time; bB is TRUE in the second, which the block sees by the clock going back.
FUNCTION_BLOCK FB_TzSpecificLocalTimeToSystemTime
VAR_INPUT
    in : TIMESTRUCT;
    tzInfo : ST_TimeZoneInformation;
END_VAR
VAR_OUTPUT
    out : TIMESTRUCT;
    eTzID : E_TimeZoneID := eTimeZoneID_Unknown;
    bB : BOOL;
END_VAR
VAR
    {attribute 'hide'} _ms : LREAL;
    {attribute 'hide'} _before : LREAL;
    {attribute 'hide'} _part : DINT;
    {attribute 'hide'} _bias : DINT;
END_VAR
_ms := __FS_MS(in);
_part := __FS_TZ(_ms, TRUE, tzInfo);
IF _part = 3 THEN
    IF _before > _ms + 600000.0 THEN bB := TRUE; END_IF
ELSE
    bB := FALSE;
END_IF
_before := _ms;
_bias := tzInfo.bias;
IF _part = 2 OR (_part = 3 AND NOT bB) THEN
    _bias := _bias + tzInfo.daylightBias;
    eTzID := eTimeZoneID_Daylight;
ELSIF _part = 0 THEN
    eTzID := eTimeZoneID_Unknown;
ELSE
    _bias := _bias + tzInfo.standardBias;
    eTzID := eTimeZoneID_Standard;
END_IF
out := __FS_TS(_ms + DINT_TO_LREAL(_bias) * 60000.0);
END_FUNCTION_BLOCK

// UTC into local time by the rules given. bB is TRUE in the second pass through the hour the clock shows twice.
FUNCTION_BLOCK FB_SystemTimeToTzSpecificLocalTime
VAR_INPUT
    in : TIMESTRUCT;
    tzInfo : ST_TimeZoneInformation;
END_VAR
VAR_OUTPUT
    out : TIMESTRUCT;
    eTzID : E_TimeZoneID := eTimeZoneID_Unknown;
    bB : BOOL;
END_VAR
VAR
    {attribute 'hide'} _ms : LREAL;
    {attribute 'hide'} _local : LREAL;
    {attribute 'hide'} _part : DINT;
    {attribute 'hide'} _bias : DINT;
END_VAR
_ms := __FS_MS(in);
_part := __FS_TZ(_ms, FALSE, tzInfo);
_bias := tzInfo.bias;
IF _part = 2 THEN
    _bias := _bias + tzInfo.daylightBias;
    eTzID := eTimeZoneID_Daylight;
ELSIF _part = 0 THEN
    eTzID := eTimeZoneID_Unknown;
ELSE
    _bias := _bias + tzInfo.standardBias;
    eTzID := eTimeZoneID_Standard;
END_IF
_local := _ms - DINT_TO_LREAL(_bias) * 60000.0;
// standard time again, at an hour daylight saving time has just shown
bB := _part = 1 AND __FS_TZ(_local, TRUE, tzInfo) = 3;
out := __FS_TS(_local);
END_FUNCTION_BLOCK

// Sets the simulated PLC's clock (local time).
FUNCTION_BLOCK NT_SetLocalTime
VAR_INPUT
    NETID : T_AmsNetId;
    TIMESTR : TIMESTRUCT;
    START : BOOL;
    TMOUT : TIME := DEFAULT_ADS_TIMEOUT;
END_VAR
VAR_OUTPUT
    BUSY : BOOL;
    ERR : BOOL;
    ERRID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF BUSY THEN
    BUSY := FALSE;
    IF TIMESTR.wMonth < 1 OR TIMESTR.wMonth > 12 OR TIMESTR.wDay < 1 OR TIMESTR.wDay > 31 OR TIMESTR.wYear < 1970 THEN
        ERR := TRUE;
        ERRID := 16#705;        // ADS: parameter size or value not right
    ELSE
        __FS_SETCLOCK(__FS_MS(TIMESTR));
    END_IF
ELSIF START AND NOT _last THEN
    BUSY := TRUE;
    ERR := FALSE;
    ERRID := 0;
END_IF
_last := START;
END_FUNCTION_BLOCK

// The simulated PLC is its own computer: the address is the local one.
FUNCTION_BLOCK FB_GetLocalAmsNetId
VAR_INPUT
    bExecute : BOOL;
    tTimeOut : TIME := DEFAULT_ADS_TIMEOUT;
END_VAR
VAR_OUTPUT
    bBusy : BOOL;
    bError : BOOL;
    nErrId : UDINT;
    AddrString : T_AmsNetId;
    AddrBytes : T_AmsNetIdArr;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF bBusy THEN
    bBusy := FALSE;
    AddrString := '127.0.0.1.1.1';
    AddrBytes[0] := 127; AddrBytes[1] := 0; AddrBytes[2] := 0; AddrBytes[3] := 1; AddrBytes[4] := 1; AddrBytes[5] := 1;
ELSIF bExecute AND NOT _last THEN
    bBusy := TRUE;
    bError := FALSE;
    nErrId := 0;
END_IF
_last := bExecute;
END_FUNCTION_BLOCK

// ───────── distributed clock time: nanoseconds since 1 January 2000 (Tc2_EtherCAT) ─────────
// A number this large keeps about seven digits less than nanoseconds here: good to a fraction of a microsecond.

FUNCTION SYSTEMTIME_TO_DCTIME64 : T_DCTIME64
VAR_INPUT
    in : TIMESTRUCT;
    micro : WORD;       // 0..999
    nano : WORD;        // 0..999
END_VAR
VAR
    ms : LREAL;
END_VAR
ms := __FS_MS(in) - 946684800000.0;
IF ms < 0.0 OR in.wMonth < 1 OR in.wMonth > 12 OR in.wDay < 1 OR micro > 999 OR nano > 999 THEN
    SYSTEMTIME_TO_DCTIME64 := 0;
ELSE
    SYSTEMTIME_TO_DCTIME64 := LREAL_TO_ULINT(ms * 1000000.0 + WORD_TO_LREAL(micro) * 1000.0 + WORD_TO_LREAL(nano));
END_IF
END_FUNCTION

FUNCTION DCTIME64_TO_SYSTEMTIME : TIMESTRUCT
VAR_INPUT
    in : T_DCTIME64;
END_VAR
// the 200 makes up for what the large number cannot hold exactly
DCTIME64_TO_SYSTEMTIME := __FS_TS(ULINT_TO_LREAL(LREAL_TO_ULINT((ULINT_TO_LREAL(in) + 200.0) / 1000000.0 - 0.5)) + 946684800000.0);
END_FUNCTION

FUNCTION F_GetCurDcTickTime64 : T_DCTIME64
F_GetCurDcTickTime64 := F_GetActualDcTime64();
END_FUNCTION

// 'YYYY-MM-DD-hh:mm:ss.nnnnnnnnn'. Of the nine digits the last two or three are not kept (see above).
FUNCTION DCTIME64_TO_STRING : STRING(29)
VAR_INPUT
    in : T_DCTIME64;
END_VAR
VAR
    ms : LREAL;
    rest : LREAL;
    text : STRING(29);
END_VAR
ms := ULINT_TO_LREAL(LREAL_TO_ULINT(ULINT_TO_LREAL(in) / 1000000.0 - 0.5));
rest := ULINT_TO_LREAL(in) - ms * 1000000.0;
IF rest < 0.0 THEN rest := 0.0; END_IF
text := __FS_TSSTR(ms + 946684800000.0);
DCTIME64_TO_STRING := CONCAT(text, RIGHT(CONCAT('000000', ULINT_TO_STRING(LREAL_TO_ULINT(rest))), 6));
END_FUNCTION

FUNCTION STRING_TO_DCTIME64 : T_DCTIME64
VAR_INPUT
    in : STRING(29);
END_VAR
VAR
    ms : LREAL;
    rest : STRING(9);
END_VAR
ms := __FS_PARSETS(LEFT(in, 23)) - 946684800000.0;
IF LEN(in) < 23 OR ms < 0.0 THEN STRING_TO_DCTIME64 := 0; RETURN; END_IF
rest := LEFT(CONCAT(MID(in, 6, 24), '000000'), 6);
STRING_TO_DCTIME64 := LREAL_TO_ULINT(ms * 1000000.0 + UDINT_TO_LREAL(STRING_TO_UDINT(rest)));
END_FUNCTION

// A string as its bytes, and back.
FUNCTION MAXSTRING_TO_BYTEARR : ARRAY[0..MAX_STRING_LENGTH] OF BYTE
VAR_INPUT
    in : T_MaxString;
END_VAR
MEMCPY(ADR(MAXSTRING_TO_BYTEARR), ADR(in), SIZEOF(in));
END_FUNCTION

FUNCTION BYTEARR_TO_MAXSTRING : T_MaxString
VAR_INPUT
    in : ARRAY[0..MAX_STRING_LENGTH] OF BYTE;
END_VAR
MEMCPY(ADR(BYTEARR_TO_MAXSTRING), ADR(in), SIZEOF(in));
END_FUNCTION

FUNCTION_BLOCK FB_LocalSystemTime
VAR_INPUT
    sNetID : T_AmsNetID := '';
    bEnable : BOOL;
    dwCycle : DWORD := 5;
    dwOpt : DWORD := 1;
    tTimeout : TIME := DEFAULT_ADS_TIMEOUT;
END_VAR
VAR_OUTPUT
    bValid : BOOL;
    systemTime : TIMESTRUCT;    // local time
    tzID : E_TimeZoneID := eTimeZoneID_Invalid;
END_VAR
IF bEnable THEN
    bValid := TRUE;
    tzID := eTimeZoneID_Unknown;
END_IF
IF bValid THEN
    systemTime := __FS_TS(__FS_CLOCK(1));
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK GETSYSTEMTIME
VAR_OUTPUT
    timeLoDW : UDINT;
    timeHiDW : UDINT;
END_VAR
VAR
    {attribute 'hide'} _ft : T_FILETIME;
END_VAR
_ft := __FS_FT(F_GetSystemTime());
timeLoDW := _ft.dwLowDateTime;
timeHiDW := _ft.dwHighDateTime;
END_FUNCTION_BLOCK

FUNCTION_BLOCK RTC
VAR_INPUT
    EN : BOOL;      // a rising edge sets the clock to PDT; it runs while EN is TRUE
    PDT : DT;
END_VAR
VAR_OUTPUT
    Q : BOOL;
    CDT : DT;
END_VAR
VAR
    {attribute 'hide'} _m : BOOL;
    {attribute 'hide'} _start : LREAL;
    {attribute 'hide'} _base : DT;
END_VAR
IF EN THEN
    IF NOT _m THEN
        _base := PDT;
        _start := __FS_CLOCK(0);
    END_IF
    CDT := UDINT_TO_DT(DT_TO_UDINT(_base) + LREAL_TO_UDINT(LTRUNC((__FS_CLOCK(0) - _start) / 1000.0)));
ELSE
    CDT := DT#1970-01-01-00:00:00;
END_IF
Q := EN;
_m := EN;
END_FUNCTION_BLOCK

FUNCTION_BLOCK RTC_EX
VAR_INPUT
    EN : BOOL;
    PDT : DT;
    PMSEK : DWORD;
END_VAR
VAR_OUTPUT
    Q : BOOL;
    CDT : DT;
    CMSEK : DWORD;
END_VAR
VAR
    {attribute 'hide'} _m : BOOL;
    {attribute 'hide'} _start : LREAL;
    {attribute 'hide'} _base : LREAL;
    {attribute 'hide'} _now : LREAL;
END_VAR
IF EN THEN
    IF NOT _m THEN
        _base := UDINT_TO_LREAL(DT_TO_UDINT(PDT)) * 1000.0 + DWORD_TO_LREAL(PMSEK);
        _start := __FS_CLOCK(0);
    END_IF
    _now := _base + (__FS_CLOCK(0) - _start);
    CDT := UDINT_TO_DT(LREAL_TO_UDINT(LTRUNC(_now / 1000.0)));
    CMSEK := LREAL_TO_DWORD(LMOD(_now, 1000.0));
ELSE
    CDT := DT#1970-01-01-00:00:00;
    CMSEK := 0;
END_IF
Q := EN;
_m := EN;
END_FUNCTION_BLOCK

FUNCTION_BLOCK RTC_EX2
VAR_INPUT
    EN : BOOL;
    PDT : TIMESTRUCT;
    PMICRO : DWORD;
END_VAR
VAR_OUTPUT
    Q : BOOL;
    CDT : TIMESTRUCT;
    CMICRO : DWORD;
END_VAR
VAR
    {attribute 'hide'} _m : BOOL;
    {attribute 'hide'} _start : LREAL;
    {attribute 'hide'} _base : LREAL;
END_VAR
IF EN THEN
    IF NOT _m THEN
        _base := __FS_MS(PDT);
        _start := __FS_CLOCK(0);
        CMICRO := PMICRO;
    END_IF
    CDT := __FS_TS(_base + (__FS_CLOCK(0) - _start));
END_IF
Q := EN;
_m := EN;
END_FUNCTION_BLOCK

// Measures how long a piece of code takes, between a rising and a falling edge of START.
// Here the time is measured on the computer that runs FirstScan, not on a controller.
FUNCTION_BLOCK PROFILER
VAR_INPUT
    START : BOOL;
    RESET : BOOL;
END_VAR
VAR_OUTPUT
    BUSY : BOOL;
    DATA : PROFILERSTRUCT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
    {attribute 'hide'} _t0 : LREAL;
    {attribute 'hide'} _sum : LREAL;
    {attribute 'hide'} _dt : LREAL;
END_VAR
IF RESET THEN
    DATA.LastExecTime := 0; DATA.MinExecTime := 0; DATA.MaxExecTime := 0; DATA.AverageExecTime := 0; DATA.MeasureCycle := 0;
    _sum := 0.0;
END_IF
IF START AND NOT _last THEN
    _t0 := __FS_CLOCK(2);
ELSIF _last AND NOT START AND NOT RESET THEN
    _dt := MAX(0.0, __FS_CLOCK(2) - _t0);
    DATA.LastExecTime := LREAL_TO_DWORD(_dt);
    IF DATA.MeasureCycle = 0 OR DATA.LastExecTime < DATA.MinExecTime THEN DATA.MinExecTime := DATA.LastExecTime; END_IF
    IF DATA.LastExecTime > DATA.MaxExecTime THEN DATA.MaxExecTime := DATA.LastExecTime; END_IF
    DATA.MeasureCycle := DATA.MeasureCycle + 1;
    _sum := _sum + _dt;
    DATA.AverageExecTime := LREAL_TO_DWORD(_sum / DWORD_TO_LREAL(DATA.MeasureCycle));
END_IF
BUSY := START;
_last := START;
END_FUNCTION_BLOCK

// ───────── numbers ─────────

FUNCTION_BLOCK BCD_TO_DEC
VAR_INPUT
    START : BOOL;
    BIN : BYTE;         // two decimal digits, one in each half of the byte
END_VAR
VAR_OUTPUT
    BUSY : BOOL;
    ERR : BOOL;
    ERRID : UDINT;
    DOUT : BYTE;
END_VAR
BUSY := FALSE;
IF START THEN
    ERR := (BIN / 16) > 9 OR (BIN MOD 16) > 9;
    IF ERR THEN ERRID := 16#0706; ELSE ERRID := 0; DOUT := (BIN / 16) * 10 + (BIN MOD 16); END_IF
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK DEC_TO_BCD
VAR_INPUT
    START : BOOL;
    DIN : BYTE;         // 0 to 99
END_VAR
VAR_OUTPUT
    BUSY : BOOL;
    ERR : BOOL;
    ERRID : UDINT;
    BOUT : BYTE;
END_VAR
BUSY := FALSE;
IF START THEN
    ERR := DIN > 99;
    IF ERR THEN ERRID := 16#0706; ELSE ERRID := 0; BOUT := (DIN / 10) * 16 + (DIN MOD 10); END_IF
END_IF
END_FUNCTION_BLOCK

FUNCTION HOST_TO_BE16 : WORD
VAR_INPUT
    in : WORD;
END_VAR
HOST_TO_BE16 := ROL(in, 8);
END_FUNCTION

FUNCTION BE16_TO_HOST : WORD
VAR_INPUT
    in : WORD;
END_VAR
BE16_TO_HOST := ROL(in, 8);
END_FUNCTION

FUNCTION HOST_TO_BE32 : DWORD
VAR_INPUT
    in : DWORD;
END_VAR
HOST_TO_BE32 := SHL(in AND 16#FF, 24) OR SHL(in AND 16#FF00, 8) OR SHR(in AND 16#FF0000, 8) OR SHR(in, 24);
END_FUNCTION

FUNCTION BE32_TO_HOST : DWORD
VAR_INPUT
    in : DWORD;
END_VAR
BE32_TO_HOST := SHL(in AND 16#FF, 24) OR SHL(in AND 16#FF00, 8) OR SHR(in AND 16#FF0000, 8) OR SHR(in, 24);
END_FUNCTION

FUNCTION DEG_TO_RAD : LREAL
VAR_INPUT
    ANGLE : LREAL;
END_VAR
DEG_TO_RAD := ANGLE * PI / 180.0;
END_FUNCTION

FUNCTION RAD_TO_DEG : LREAL
VAR_INPUT
    ANGLE : LREAL;
END_VAR
RAD_TO_DEG := ANGLE * 180.0 / PI;
END_FUNCTION

// ───────── addresses ─────────

FUNCTION __FS_DOTTED : STRING(23)
VAR_INPUT
    ids : ARRAY[0..5] OF BYTE;
    n : INT;
END_VAR
VAR
    i : INT;
END_VAR
FOR i := 0 TO n - 1 DO
    IF i > 0 THEN __FS_DOTTED := CONCAT(__FS_DOTTED, '.'); END_IF
    __FS_DOTTED := CONCAT(__FS_DOTTED, BYTE_TO_STRING(ids[i]));
END_FOR
END_FUNCTION

FUNCTION __FS_UNDOT : T_AmsNetIdArr
VAR_INPUT
    s : STRING(23);
    n : INT;
END_VAR
VAR
    i : INT;
    p : INT;
    rest : STRING(23);
END_VAR
rest := s;
FOR i := 0 TO n - 1 DO
    p := FIND(rest, '.');
    IF p = 0 THEN
        __FS_UNDOT[i] := STRING_TO_BYTE(rest);
        rest := '';
    ELSE
        __FS_UNDOT[i] := STRING_TO_BYTE(LEFT(rest, p - 1));
        rest := DELETE(rest, p, 1);
    END_IF
END_FOR
END_FUNCTION

FUNCTION F_CreateAmsNetId : T_AmsNetId
VAR_INPUT
    nIds : T_AmsNetIdArr;
END_VAR
F_CreateAmsNetId := __FS_DOTTED(nIds, 6);
END_FUNCTION

FUNCTION F_ScanAmsNetIds : T_AmsNetIdArr
VAR_INPUT
    sNetID : T_AmsNetId;
END_VAR
F_ScanAmsNetIds := __FS_UNDOT(sNetID, 6);
END_FUNCTION

FUNCTION F_CreateIPv4Addr : T_IPv4Addr
VAR_INPUT
    nIds : T_IPv4AddrArr;
END_VAR
VAR
    six : T_AmsNetIdArr;
    i : INT;
END_VAR
FOR i := 0 TO 3 DO six[i] := nIds[i]; END_FOR
F_CreateIPv4Addr := __FS_DOTTED(six, 4);
END_FUNCTION

FUNCTION F_ScanIPv4AddrIds : T_IPv4AddrArr
VAR_INPUT
    sIPv4 : T_IPv4Addr;
END_VAR
VAR
    six : T_AmsNetIdArr;
    i : INT;
END_VAR
six := __FS_UNDOT(sIPv4, 4);
FOR i := 0 TO 3 DO F_ScanIPv4AddrIds[i] := six[i]; END_FOR
END_FUNCTION

FUNCTION SUCCEEDED : BOOL
VAR_INPUT
    hr : HRESULT;
END_VAR
SUCCEEDED := hr >= 0;
END_FUNCTION

FUNCTION FAILED : BOOL
VAR_INPUT
    hr : HRESULT;
END_VAR
FAILED := hr < 0;
END_FUNCTION

// ───────── a queue of strings ─────────
// A_AddTail puts putValue at the end, A_GetHead reads the oldest entry into getValue,
// A_RemoveHead reads and removes it, A_Reset empties the queue. cbBuffer is the room in bytes.

FUNCTION_BLOCK FB_StringRingBuffer
VAR_INPUT
    bOverwrite : BOOL;                  // when full: TRUE drops the oldest entries, FALSE refuses the new one
    putValue : T_MaxString := '';
    pBuffer : POINTER TO BYTE;
    cbBuffer : UDINT;
END_VAR
VAR_OUTPUT
    bOk : BOOL;
    getValue : T_MaxString := '';
    nCount : UDINT := 0;
    cbSize : UDINT := 0;
END_VAR

ACTION A_AddTail:
bOk := FALSE;
IF pBuffer <> 0 AND cbBuffer > 0 THEN
    bOk := __FS_SRB_PUT(putValue, cbBuffer, bOverwrite);
END_IF
nCount := __FS_SRB_COUNT();
cbSize := __FS_SRB_SIZE();
END_ACTION

ACTION A_GetHead:
bOk := __FS_SRB_HEAD(FALSE);
getValue := __FS_SRB_VALUE();
nCount := __FS_SRB_COUNT();
cbSize := __FS_SRB_SIZE();
END_ACTION

ACTION A_RemoveHead:
bOk := __FS_SRB_HEAD(TRUE);
getValue := __FS_SRB_VALUE();
nCount := __FS_SRB_COUNT();
cbSize := __FS_SRB_SIZE();
END_ACTION

ACTION A_Reset:
bOk := __FS_SRB_RESET();
getValue := '';
nCount := 0;
cbSize := 0;
END_ACTION
END_FUNCTION_BLOCK

// ───────── a queue of byte blocks ─────────
// As FB_StringRingBuffer, for any data: A_AddTail takes cbWrite bytes from pWrite, A_GetHead
// and A_RemoveHead put the oldest entry at pRead (which has room for cbRead bytes).

FUNCTION_BLOCK FB_MemRingBuffer
VAR_INPUT
    pWrite : POINTER TO BYTE;
    cbWrite : UDINT;
    pRead : POINTER TO BYTE;
    cbRead : UDINT;
    pBuffer : POINTER TO BYTE;
    cbBuffer : UDINT;
END_VAR
VAR_OUTPUT
    bOk : BOOL;
    nCount : UDINT;
    cbSize : UDINT;
    cbReturn : UDINT;       // the length of the entry that was read, or that would have been
END_VAR
VAR
    {attribute 'hide'} _r : LINT;
END_VAR

ACTION A_AddTail:
bOk := FALSE;
IF pBuffer <> 0 AND cbBuffer > 0 THEN
    bOk := __FS_MRB_PUT(pWrite, cbWrite, cbBuffer);
END_IF
nCount := __FS_MRB_COUNT();
cbSize := __FS_MRB_SIZE();
END_ACTION

ACTION A_GetHead:
_r := __FS_MRB_HEAD(pRead, cbRead, FALSE);
bOk := _r >= 0;
IF _r >= 0 THEN cbReturn := LINT_TO_UDINT(_r); ELSE cbReturn := LINT_TO_UDINT(-_r - 1); END_IF
nCount := __FS_MRB_COUNT();
cbSize := __FS_MRB_SIZE();
END_ACTION

ACTION A_RemoveHead:
_r := __FS_MRB_HEAD(pRead, cbRead, TRUE);
bOk := _r >= 0;
IF _r >= 0 THEN cbReturn := LINT_TO_UDINT(_r); ELSE cbReturn := LINT_TO_UDINT(-_r - 1); END_IF
nCount := __FS_MRB_COUNT();
cbSize := __FS_MRB_SIZE();
END_ACTION

ACTION A_Reset:
bOk := __FS_SRB_RESET();
nCount := 0;
cbSize := 0;
cbReturn := 0;
END_ACTION
END_FUNCTION_BLOCK

TYPE E_EnumCmdType : (eEnumCmd_First := 0, eEnumCmd_Next, eEnumCmd_Abort); END_TYPE

// Hands out a buffer in pieces of at most cbSize bytes: the first with eEnumCmd_First,
// the following ones with eEnumCmd_Next, until bOk is FALSE.
FUNCTION_BLOCK FB_MemBufferSplit
VAR_INPUT
    eCmd : E_EnumCmdType := eEnumCmd_First;
    pBuffer : POINTER TO BYTE;
    cbBuffer : UDINT;
    cbSize : UDINT;
END_VAR
VAR_OUTPUT
    bOk : BOOL;
    pSegment : POINTER TO BYTE;
    cbSegment : UDINT;
    bEOS : BOOL;                // this was the last piece
END_VAR
VAR
    {attribute 'hide'} _off : UDINT;
END_VAR
bOk := FALSE;
IF pBuffer = 0 OR cbBuffer = 0 OR cbSize = 0 OR eCmd = eEnumCmd_Abort THEN
    RETURN;
END_IF
IF eCmd = eEnumCmd_First THEN
    _off := 0;
ELSE
    _off := _off + cbSegment;
END_IF
IF _off >= cbBuffer THEN
    cbSegment := 0;
    bEOS := TRUE;
    RETURN;
END_IF
cbSegment := MIN(cbSize, cbBuffer - _off);
pSegment := pBuffer + _off;
bEOS := _off + cbSegment >= cbBuffer;
bOk := TRUE;
END_FUNCTION_BLOCK

// ───────── a PID controller ─────────
// G(s) = Kp * (1 + 1 / (Tn * s) + Tv * s / (1 + Td * s)). Times are in seconds.
// The I part is off when fTn is 0, the D part when fTv is 0.

FUNCTION_BLOCK FB_BasicPID
VAR_INPUT
    fSetpointValue : LREAL;
    fActualValue : LREAL;
    bReset : BOOL;
    fCtrlCycleTime : LREAL;     // the time between two calls, in seconds
    fKp : LREAL;
    fTn : LREAL;
    fTv : LREAL;
    fTd : LREAL;
END_VAR
VAR_OUTPUT
    fCtrlOutput : LREAL;
    nErrorStatus : UINT;        // 0: fine, 1: a parameter is not allowed, 2: the cycle time is not allowed
END_VAR
VAR
    {attribute 'hide'} _e : LREAL;
    {attribute 'hide'} _eOld : LREAL;
    {attribute 'hide'} _i : LREAL;
    {attribute 'hide'} _d : LREAL;
    {attribute 'hide'} _first : BOOL := TRUE;
END_VAR
IF fCtrlCycleTime <= 0.0 THEN
    nErrorStatus := 2;
ELSIF fTn < 0.0 OR fTv < 0.0 OR fTd < 0.0 THEN
    nErrorStatus := 1;
ELSE
    nErrorStatus := 0;
END_IF
IF bReset OR nErrorStatus <> 0 THEN
    _i := 0.0; _d := 0.0; _eOld := 0.0; _first := TRUE;
    fCtrlOutput := 0.0;
ELSE
    _e := fSetpointValue - fActualValue;
    IF _first THEN _eOld := _e; _first := FALSE; END_IF
    IF fTn > 0.0 THEN
        _i := _i + fKp * fCtrlCycleTime / fTn * (_e + _eOld) / 2.0;
    ELSE
        _i := 0.0;
    END_IF
    IF fTv > 0.0 THEN
        _d := fTd / (fTd + fCtrlCycleTime) * _d + fKp * fTv / (fTd + fCtrlCycleTime) * (_e - _eOld);
    ELSE
        _d := 0.0;
    END_IF
    fCtrlOutput := fKp * _e + _i + _d;
    _eOld := _e;
END_IF
END_FUNCTION_BLOCK
`
