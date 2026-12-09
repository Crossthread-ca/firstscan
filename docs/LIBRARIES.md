# Libraries

Code for TwinCAT leans on Beckhoff's libraries: timers, string functions, motion blocks. Those
libraries are closed and compiled, so FirstScan cannot use them. Instead it has **its own versions**
of the blocks listed here, written from the interfaces Beckhoff documents publicly: the same names,
the same inputs and outputs, the same behaviour as far as the documentation describes it. No Beckhoff
code is used.

A project does not have to add a library. Use a name from this page and it is there. A qualified name
works too: `Tc2_MC2.MC_Power`, `Tc2_Utilities.FB_FormatString`.

If a project declares something with the same name as a block on this page, the project's own
version is used.

## Always there: Tc2_Standard, Tc2_System, Tc2_Math

| | |
| --- | --- |
| Timers | `TON`, `TOF`, `TP`, `LTON`, `LTOF`, `LTP` |
| Edges, counters, flip-flops | `R_TRIG`, `F_TRIG`, `CTU`, `CTD`, `CTUD`, `SR`, `RS` |
| Strings | `LEN`, `LEFT`, `RIGHT`, `MID`, `CONCAT`, `INSERT`, `DELETE`, `REPLACE`, `FIND`, `LEN2` |
| Maths | `ABS`, `SQRT`, `LN`, `LOG`, `EXP`, `EXPT`, `SIN`, `COS`, `TAN`, `ASIN`, `ACOS`, `ATAN`, `TRUNC`, `FLOOR`, `FRAC`, `LMOD`, `LTRUNC`, `MODABS`, `MODTURNS` |
| Selection and bits | `MIN`, `MAX`, `LIMIT`, `SEL`, `MUX`, `SHL`, `SHR`, `ROL`, `ROR` |
| Conversions | every `X_TO_Y` and `TO_Y` between the elementary types |
| Numbers as text | `BYTE_`, `WORD_`, `DWORD_` and `LWORD_TO_HEXSTR`, `_DECSTR`, `_BINSTR`, `_OCTSTR`; `LREAL_TO_FMTSTR`; `F_ToUCase`, `F_ToLCase`, `F_LTrim`, `F_RTrim` |
| The task | `_TaskInfo`, `GETCURTASKINDEX`, `GETCURTASKINDEXEX`, `TIME()`, `LTIME()` |
| Messages | `ADSLOGSTR`, `ADSLOGDINT`, `ADSLOGLREAL` (they go to the Messages list) |
| Time stamps | `F_GetSystemTime`, `FILETIME64_TO_DT`, `DT_TO_FILETIME64`, `F_GetActualDcTime64`, `F_GetCurDcTaskTime64` |
| Types and constants | `T_MaxString`, `T_AmsNetId`, `T_AmsPort`, `T_IPv4Addr`, `T_FILETIME64`, `T_DCTIME64`, `PVOID`, `HRESULT`, `PI`, `DEFAULT_ADS_TIMEOUT`, `ADSLOG_MSGTYPE_…` |

## Tc2_Utilities (with a few blocks of Tc2_System and Tc3_Module)

| | |
| --- | --- |
| Formatted text | `FB_FormatString` with `F_BOOL`, `F_BYTE`, `F_WORD`, `F_DWORD`, `F_LWORD`, `F_SINT`, `F_INT`, `F_DINT`, `F_LINT`, `F_USINT`, `F_UINT`, `F_UDINT`, `F_ULINT`, `F_REAL`, `F_LREAL`, `F_STRING`; `T_Arg`, `E_ArgType` |
| The clock | `NT_GetTime`, `FB_LocalSystemTime`, `GETSYSTEMTIME`, `RTC`, `RTC_EX`, `RTC_EX2` |
| Date and time conversions | `SYSTEMTIME_TO_DT`, `DT_TO_SYSTEMTIME`, `SYSTEMTIME_TO_STRING`, `STRING_TO_SYSTEMTIME`, `SYSTEMTIME_TO_FILETIME`, `FILETIME_TO_SYSTEMTIME`, `SYSTEMTIME_TO_FILETIME64`, `FILETIME64_TO_SYSTEMTIME`, `FILETIME_TO_DT`, `DT_TO_FILETIME`, `TIME_TO_OTSTRUCT`, `OTSTRUCT_TO_TIME` |
| The calendar | `F_GetDayOfWeek`, `F_GetWeekOfTheYear`, `F_GetDOYOfYearMonthDay`, `F_GetMaxMonthDays`, `F_YearIsLeapYear` |
| A queue of strings | `FB_StringRingBuffer` (`A_AddTail`, `A_GetHead`, `A_RemoveHead`, `A_Reset`) |
| Control | `FB_BasicPID` |
| Measuring | `PROFILER` |
| Numbers | `BCD_TO_DEC`, `DEC_TO_BCD`, `HOST_TO_BE16`, `HOST_TO_BE32`, `BE16_TO_HOST`, `BE32_TO_HOST`, `DEG_TO_RAD`, `RAD_TO_DEG` |
| Addresses | `F_CreateAmsNetId`, `F_ScanAmsNetIds`, `F_CreateIPv4Addr`, `F_ScanIPv4AddrIds` |
| Results | `SUCCEEDED`, `FAILED` |
| Types | `TIMESTRUCT`, `T_FILETIME`, `OTSTRUCT`, `PROFILERSTRUCT`, `ST_AmsAddr`, `T_AmsNetIdArr`, `T_IPv4AddrArr`, `E_TimeZoneID` |

How these differ from the originals:

- **The clock is the PLC's own.** It starts at the computer's time when the PLC starts and then runs
  with the scans, so a program that is stepped, paused or run faster than real time sees a clock that
  matches. Tests can set the start: `new Plc(files, { startTime, utcOffsetMinutes })`.
- **`F_BOOL`, `F_DINT` and the others take a value.** In TwinCAT they take a variable (`VAR_IN_OUT`),
  so `F_DINT(5)` compiles here and not there.
- **`FB_FormatString`** follows the documented rules, including the error numbers. As in the original,
  `%e` is not available.
- **`FB_StringRingBuffer`** counts bytes the way the original does (the text, one byte for its end,
  four for its size), but it does not write into the buffer you give it. It only checks that there is
  one and how big it is.
- **`PROFILER`** measures time on the computer that runs FirstScan, which says little about a
  controller.
- **`BCD_TO_DEC` and `DEC_TO_BCD`** finish in the scan they are started in.

## Tc2_MC2: motion on a simulated axis

`AXIS_REF`, `MC_Power`, `MC_Reset`, `MC_Home`, `MC_MoveAbsolute`, `MC_MoveRelative`,
`MC_MoveAdditive`, `MC_MoveVelocity`, `MC_Stop`, `MC_Halt`, `MC_Jog`, `MC_SetPosition`,
`MC_ReadActualPosition`, `MC_ReadActualVelocity`, `MC_ReadAxisError`, `MC_ReadStatus`, with their
types (`MC_Direction`, `MC_BufferMode`, `MC_HomingMode`, `E_JogMode`, `MC_AxisStates`,
`ST_AxisStatus`, `NCTOPLC_AXIS_REF`, `PLCTONC_AXIS_REF`, `ST_MoveOptions` and the other option
structures) and `DEFAULT_HOME_POSITION`.

![A move there and back in the playground: the position, and the velocity as a trapezoid](motion.png)

Declare an `AXIS_REF` and it is an axis: no NC, no drive, no mapping. The blocks follow the PLCopen
rules that the Beckhoff library follows: a rising edge of `Execute` starts a command, a new command
takes over from the one before (which then says `CommandAborted`), `MC_Stop` keeps the axis until its
`Execute` drops, an axis in an error needs `MC_Reset`. `Axis.NcToPlc` (`ActPos`, `ActVelo`, `ActAcc`,
`StateDWord` …) is refreshed every scan, `Axis.Status` when `Axis.ReadStatus()` or `MC_ReadStatus` is
called, as in TwinCAT.

What the simulated axis is, and is not:

- **It is ideal.** The actual position is the set position; there is no following error, no load, no
  inertia.
- **The profile is trapezoidal**: constant acceleration, constant velocity, constant deceleration.
  `Jerk` is accepted and ignored.
- **`BufferMode` is accepted and ignored.** A new command always takes over at once
  (`MC_Aborting`). Buffered and blended moves are not simulated.
- **Homing** takes half a second and puts the axis at the given position. There are no reference
  switches.
- **The NC configuration is in `Axis.Simulation`**, a member that exists only in FirstScan:
  `MaxVelocity` (2000), `Acceleration` and `Deceleration` (1500, used when a block is given 0),
  `JogVelocitySlow` (100), `JogVelocityFast` (600), `HomePosition`, `HomingTime`. Code that reads or
  writes it will not compile in TwinCAT; change it from the watch list or a test instead.
- **To see how your code handles a drive error**, write an error number to `Axis.Simulation.Fault`.
  The axis goes to `ErrorStop` with that number until `MC_Reset`.
- **Error numbers** are the ones Beckhoff documents for these cases: `16#4B09` axis not ready (no
  enable, or the direction is not enabled), `16#4B01` cannot be started (in an error, held by
  `MC_Stop`, homing), `16#4B06` a value is not allowed, `16#4B05` no direction for a continuous
  move, `16#4B0A` homing could not start.

Not there: coupling and cams (`MC_GearIn`, `MC_CamIn` …), `MC_MoveModulo`, `MC_TouchProbe`,
superposition, reading and writing NC parameters, software limits.

## TcUnit

`FB_TestSuite`, `TEST`, `TEST_ORDERED`, `TEST_FINISHED`, `TEST_FINISHED_NAMED`, `RUN`,
`RUN_IN_SEQUENCE`, `AssertTrue`, `AssertFalse` and `AssertEquals_<TYPE>`: enough to run test suites
written for [TcUnit](https://tcunit.org) with `firstscan test`.

## Not included

When a project uses a block FirstScan does not have, the message says which library it belongs to:

```
Unknown type "FB_SocketSend". It belongs to Beckhoff's Tc2_TcpIp (TF6310, TCP/IP) library, which FirstScan does not include
```

The larger ones that are missing: TCP/IP sockets (Tc2_TcpIp), MQTT (Tc3_IotBase), JSON and XML
(Tc3_JsonXml), the event logger (Tc3_EventLogger), the controller toolbox (Tc2_ControllerToolbox),
EtherCAT diagnostics, Modbus, serial communication, OPC UA, files and ADS blocks of Tc2_System
(`FB_FileOpen`, `ADSREAD` …), and the memory buffers of Tc2_Utilities that copy raw bytes
(`FB_MemRingBuffer`).

## Adding to a library

The libraries are in `src/engine/libs/`. Most of each is Structured Text in a string
(`utilities.ts`, `mc2.ts`), compiled together with a project when the project mentions one of the
library's names. What Structured Text cannot do here, such as formatting or the calendar, is in
`natives.ts`.

- Take the interface from Beckhoff's documentation: names, order, types and defaults. Do not copy
  code or descriptions.
- Inside a library, call only its private helpers (names that start with `__FS_`) and the functions
  that are always there. A project may declare its own `F_YearIsLeapYear`, and then every call to
  that name means the project's.
- Add tests to `tests/libs.test.ts`.
- `npx tsx scripts/corpus-missing.ts corpus` lists the names that real projects use and FirstScan
  does not know, most widely used first (`scripts/fetch-corpus.sh` downloads the projects).
