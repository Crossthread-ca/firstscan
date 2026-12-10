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

Libraries that are projects themselves, your own or open-source ones such as TcOpen, are a different
matter: FirstScan compiles them together with your project. See [Library projects](#library-projects).

## Always there: Tc2_Standard, Tc2_System, Tc2_Math

| | |
| --- | --- |
| Timers | `TON`, `TOF`, `TP`, `LTON`, `LTOF`, `LTP` |
| Edges, counters, flip-flops | `R_TRIG`, `F_TRIG`, `CTU`, `CTD`, `CTUD`, `SR`, `RS` |
| Strings | `LEN`, `LEFT`, `RIGHT`, `MID`, `CONCAT`, `INSERT`, `DELETE`, `REPLACE`, `FIND`, `LEN2`, and the same for `WSTRING`: `WLEN`, `WLEFT`, `WRIGHT`, `WMID`, `WCONCAT`, `WINSERT`, `WDELETE`, `WREPLACE`, `WFIND` |
| Maths | `ABS`, `SQRT`, `LN`, `LOG`, `EXP`, `EXPT`, `SIN`, `COS`, `TAN`, `ASIN`, `ACOS`, `ATAN`, `TRUNC`, `FLOOR`, `FRAC`, `LMOD`, `LTRUNC`, `MODABS`, `MODTURNS` |
| Selection and bits | `MIN`, `MAX`, `LIMIT`, `SEL`, `MUX`, `SHL`, `SHR`, `ROL`, `ROR` |
| Conversions | every `X_TO_Y` and `TO_Y` between the elementary types |
| Numbers as text | `BYTE_`, `WORD_`, `DWORD_` and `LWORD_TO_HEXSTR`, `_DECSTR`, `_BINSTR`, `_OCTSTR`; `LREAL_TO_FMTSTR`; `F_ToUCase`, `F_ToLCase`, `F_LTrim`, `F_RTrim` |
| The task and the project | `_TaskInfo`, `_AppInfo` (both also as `TwinCAT_SystemInfoVarList.…`), `GETCURTASKINDEX`, `GETCURTASKINDEXEX`, `GETCPUCOUNTER`, `GETCPUACCOUNT`, `TIME()`, `LTIME()`. The counters give the PLC's own time, which stands still within a cycle |
| Messages | `ADSLOGSTR`, `ADSLOGDINT`, `ADSLOGLREAL` (they go to the Messages list) |
| Time stamps | `F_GetSystemTime`, `FILETIME64_TO_DT`, `DT_TO_FILETIME64`, `F_GetActualDcTime64`, `F_GetCurDcTaskTime64` |
| Memory | `MEMCPY`, `MEMSET`, `MEMMOVE`, `MEMCMP`, `ADR`, `SIZEOF`, `__NEW`, `__DELETE` (see [Memory and pointers](#memory-and-pointers)) |
| What the compiler brings | `ANY` inputs with `__SYSTEM.TYPE_CLASS` (also as `IBaseLibrary.TypeClass`), `ANY_INT`, `ANY_REAL`, `ANY_NUM`, `ANY_BIT`, `ANY_DATE` and `ANY_STRING` inputs, the attribute `'instance-path'`, subrange types such as `UINT(1..10)` (a variable starts at the lower limit; the range is not checked while running), `ANY_TO_<type>`, `ARRAY[*]` with `LOWER_BOUND` and `UPPER_BOUND`, `__VARINFO` and `__SYSTEM.VAR_INFO`, `__QUERYINTERFACE`, `__QUERYPOINTER`, `__ISVALIDREF`, `__SYSTEM.IQueryInterface`, `NULL` |
| TwinCAT objects | `ITcUnknown`, `GUID`, `IID`, `CLSID` (the three methods of `ITcUnknown` are there to be implemented; nothing is counted or looked up) |
| Characters | `F_ToCHR`, `F_ToASC` |
| Library versions | `ST_LibVersion`, `F_CmpLibVersion` |
| Types and constants | `T_MaxString`, `T_AmsNetId`, `T_AmsPort`, `T_IPv4Addr`, `T_FILETIME64`, `T_DCTIME64`, `PVOID`, `HRESULT`, `S_OK`, `S_FALSE`, `E_FAIL` and the other common results, `PI`, `DEFAULT_ADS_TIMEOUT`, `ADSLOG_MSGTYPE_…` |

## Tc2_Utilities (with a few blocks of Tc2_System, Tc2_EtherCAT and Tc3_Module)

| | |
| --- | --- |
| Formatted text | `FB_FormatString` with `F_BOOL`, `F_BYTE`, `F_WORD`, `F_DWORD`, `F_LWORD`, `F_SINT`, `F_INT`, `F_DINT`, `F_LINT`, `F_USINT`, `F_UINT`, `F_UDINT`, `F_ULINT`, `F_REAL`, `F_LREAL`, `F_STRING`; `T_Arg`, `E_ArgType` |
| The clock | `NT_GetTime`, `NT_SetLocalTime`, `FB_LocalSystemTime`, `GETSYSTEMTIME`, `RTC`, `RTC_EX`, `RTC_EX2` |
| Time zones | `ST_TimeZoneInformation`, `FB_GetTimeZoneInformation`, `FB_SetTimeZoneInformation`, `FB_TzSpecificLocalTimeToSystemTime`, `FB_SystemTimeToTzSpecificLocalTime` |
| Distributed clock time | `SYSTEMTIME_TO_DCTIME64`, `DCTIME64_TO_SYSTEMTIME`, `DCTIME64_TO_STRING`, `STRING_TO_DCTIME64`, `F_GetCurDcTickTime64` |
| Date and time conversions | `SYSTEMTIME_TO_DT`, `DT_TO_SYSTEMTIME`, `SYSTEMTIME_TO_STRING`, `STRING_TO_SYSTEMTIME`, `SYSTEMTIME_TO_FILETIME`, `FILETIME_TO_SYSTEMTIME`, `SYSTEMTIME_TO_FILETIME64`, `FILETIME64_TO_SYSTEMTIME`, `FILETIME_TO_DT`, `DT_TO_FILETIME`, `TIME_TO_OTSTRUCT`, `OTSTRUCT_TO_TIME` |
| The calendar | `F_GetDayOfWeek`, `F_GetWeekOfTheYear`, `F_GetDOYOfYearMonthDay`, `F_GetMaxMonthDays`, `F_YearIsLeapYear` |
| A queue of strings | `FB_StringRingBuffer` (`A_AddTail`, `A_GetHead`, `A_RemoveHead`, `A_Reset`) |
| Bytes | `FB_MemRingBuffer`, `FB_MemBufferSplit`, `E_EnumCmdType`, `DATA_TO_HEXSTR`, `STRNCPY`, `MAXSTRING_TO_BYTEARR`, `BYTEARR_TO_MAXSTRING`, `WSTRING_TO_STRING2`, `STRING_TO_WSTRING2` |
| Control | `FB_BasicPID` |
| Measuring | `PROFILER` |
| Numbers | `BCD_TO_DEC`, `DEC_TO_BCD`, `HOST_TO_BE16`, `HOST_TO_BE32`, `BE16_TO_HOST`, `BE32_TO_HOST`, `DEG_TO_RAD`, `RAD_TO_DEG` |
| Addresses | `F_CreateAmsNetId`, `F_ScanAmsNetIds`, `F_CreateIPv4Addr`, `F_ScanIPv4AddrIds`, `FB_GetLocalAmsNetId`, `AMSADDR` |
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
- **The simulated PLC has a fixed distance from UTC** and no daylight saving rules of its own.
  `FB_GetTimeZoneInformation` reports that distance without rules, `FB_SetTimeZoneInformation`
  changes it and ignores the rules it is given. The two conversion blocks do follow the rules they
  are given, including the hour that a clock shows twice in autumn. `NT_SetLocalTime` sets the
  simulated clock.
- **`FB_MemRingBuffer`** keeps its entries itself, like the string buffer: it counts the bytes as the
  original does but does not write into the buffer you give it.
- **Distributed clock time** is nanoseconds since 2000 in a 64-bit number. FirstScan keeps such numbers
  exactly only up to 2^53, so these values are right to a fraction of a microsecond, not to the
  nanosecond.

## Tc2_MC2: motion on a simulated axis

`AXIS_REF`, `MC_Power`, `MC_Reset`, `MC_Home`, `MC_MoveAbsolute`, `MC_MoveRelative`,
`MC_MoveAdditive`, `MC_MoveVelocity`, `MC_Stop`, `MC_Halt`, `MC_Jog`, `MC_SetPosition`,
`MC_ReadActualPosition`, `MC_ReadActualVelocity`, `MC_ReadAxisError`, `MC_ReadStatus`,
`MC_MoveModulo`, `MC_TorqueControl`, `MC_ReadParameter`, `MC_ReadBoolParameter`, `MC_WriteParameter`,
`MC_WriteBoolParameter`, `MC_ReadDriveAddress`, and `FB_SoEReset` of Tc2_MC2_Drive, with their
types (`MC_Direction`, `MC_BufferMode`, `MC_HomingMode`, `E_JogMode`, `MC_AxisStates`,
`MC_AxisParameter`, `E_ReadMode`, `ST_DriveAddress`, `ST_TorqueControlOptions`,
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

- **`MC_MoveModulo`** takes one turn as 360 and follows the examples in Beckhoff's notes on modulo
  positioning: the positive or negative way round, full turns on top for a target of 360 or more,
  the shortest way, no motion when the axis is there already. There is no modulo tolerance window,
  and the turn cannot be set to another length.
- **Axis parameters.** `MC_ReadParameter` answers for what the simulated axis has: positions,
  velocities, the limits in `Axis.Simulation`. A parameter that was written with `MC_WriteParameter`
  reads back as written. Every other parameter reads as 0: there is no NC behind it.
- **`MC_TorqueControl` does not control a torque.** The simulated axis has no load and no motor. The
  axis runs at the velocity limit in the direction of the torque, and `InTorque` comes after the
  time the ramp would take. It is there so that code which uses the block compiles and moves.
- **`FB_SoEReset`** does to the simulated axis what `MC_Reset` does. `MC_ReadDriveAddress` reports
  a simulated encoder on a continuous axis.

Not there: coupling and cams (`MC_GearIn`, `MC_CamIn` …), `MC_TouchProbe`, superposition, software
limits, and the rest of Tc2_MC2_Drive.

## Tc3_JsonXml: JSON and XML

| | |
| --- | --- |
| Writing | `FB_JsonSaxWriter` and `FB_JsonSaxPrettyWriter`: `StartObject`, `AddKey`, `AddKeyNumber`, `AddKeyString`, `AddDint`, `AddLreal`, `AddBool`, `AddDateTime`, `AddBase64`, `AddRawObject`, `GetDocument`, `CopyDocument`, `ResetDocument` and the rest of the documented methods |
| Reading and changing | `FB_JsonDomParser` and `FB_JsonDynDomParser`: `ParseDocument`, `FindMember`, `FindMemberPath`, `HasMember`, `GetArraySize`, `GetArrayValueByIdx`, the member and array iterators, every `Is…`, `Get…`, `Set…`, `Add…Member` and `Pushback…Value`, `RemoveMemberByName`, `GetJson`, `CopyJson` |
| A structure as JSON | `FB_JsonReadWriteDataType`: `AddJsonValueFromSymbol`, `AddJsonKeyValueFromSymbol`, `AddJsonKeyPropertiesFromSymbol`, `GetJsonStringFromSymbol`, `CopyJsonStringFromSymbol`, `SetSymbolFromJson`, `GetDataTypeNameByAddress`, `GetSymbolNameByAddress`, `CopySymbolNameByAddress` |
| Reading piece by piece | `FB_JsonSaxReader`: `Parse` calls an `ITcJsonSaxHandler` for every piece of a document (`OnStartObject`, `OnKey`, `OnString`, `OnDint`, `OnUdint`, `OnLreal` …); `DecodeBase64`, `DecodeHexBinary`, `DecodeDateTime`, `DecodeDcTime`, `DecodeFileTime` and the `Is…` checks |
| XML | `FB_XmlDomParser` with all 95 documented methods: `ParseDocument`, `GetDocumentNode`, `GetRootNode`, `ChildByName`, `ChildByAttribute`, `FirstNodeByPath`, the iterators (`Begin`, `Children`, `ChildrenByName`, `Attributes`, `Next`, `IsEnd`, `Node`), `NodeText`, `NodeAs…`, `Attribute`, `AttributeAs…`, `AppendNode`, `AppendChild`, `AppendChildAs…`, `AppendAttribute`, `AppendAttributeAs…`, `Insert…`, `Set…`, `AppendCopy`, `RemoveChild`, `CopyDocument`, `CopyNodeXml` |

The two samples in Beckhoff's manual produce the output the manual shows. A structure is written by
its type: members in declaration order, `REAL` at single precision, dates as ISO 8601 text, arrays as
JSON arrays, and the `Unit` and `DisplayName` attributes of a member as its properties.

How these behave:

- **The JSON reader** tells the handler a whole number without a sign as `OnUdint` (or `OnUlint`
  when it needs 64 bits) and one below zero as `OnDint` (or `OnLint`), as Beckhoff's sample expects.
  A handler method that does not return `S_OK` stops the reading.
- **The XML reader** takes elements, attributes, text, CDATA and the usual entities, and passes over
  comments, the XML declaration and a DOCTYPE. Text that is not well-formed gives no document (0).
- **The XML writer** writes without line breaks or indentation, and an element without content as
  `<Name />`. Beckhoff's manual does not show what the original writes, so compare before relying
  on the exact text. Numbers are written with the digits the original's underlying library uses:
  17 for `LREAL`, so `0.1` is `0.10000000000000001`.
- A node, an attribute and an iterator are handles that mean something only to the block that gave
  them out; 0 is none.

Not there: `ParseValues` with `ITcJsonSaxValues`, `GetJsonFromSymbol`, and loading or saving a
document as a file (those methods always report failure).

## Tc3_IotBase: MQTT against a broker inside the PLC

`FB_IotMqttClient` (`Execute`, `Publish`, `Subscribe`, `Unsubscribe`, the `OnMqttMessage` callback),
`FB_IotMqttMessageQueue`, `FB_IotMqttMessage`, `TcIotMqttQos`, `ETcIotMqttClientState`,
`ST_IotMqttWill`, `ST_IotMqttTls`.

There is no network. Every simulated PLC has a small MQTT broker of its own, and every
`FB_IotMqttClient` in the program connects to it, whatever host name it is given. So one client can
publish what another subscribes to, and Beckhoff's publish-and-subscribe sample runs as it is. The
broker matches topics with `+` and `#` and keeps retained messages.

![The playground running the JSON over MQTT example: a level, the value read back from the JSON once a second, and the count of messages](telemetry.png)

The playground has this as an example (*JSON over MQTT*): a structure goes out as JSON once a second
and the program reads the level back out of what arrives.

Whoever runs the PLC is on the same broker:

```ts
const plc = new Plc(files)
plc.mqtt.onPublish(m => console.log(m.topic, m.text))     // what the program sends
plc.mqtt.publish('plant/TK-202/reading', '{"fLevel":12.5}')   // something for it to receive
```

What it is not: a connection is always there at once and never drops, so the last will is never
sent and the reconnect settings do nothing; quality of service is kept with a message but every
message arrives exactly once anyway; TLS settings are accepted and ignored.

**MQTT 5** is there too: `FB_IotMqtt5Client` (`Execute`, `Publish`, `Subscribe`, `Unsubscribe`,
`Request`, `Response`) with its built-in `fbMessageQueue`, `fbConnAckProps` and `fbDisconnectProps`,
`FB_IotMqtt5Message` (`GetUserPropertyByIdx`, `GetUserPropertyValueByName`, `GetCorrelationData`,
`GetResponseTopic`, `GetSubIds`, `sContentType` …), and the property blocks
`FB_IotMqtt5PublishProperties`, `FB_IotMqtt5SubscribeProperties`, `FB_IotMqtt5UnsubscribeProperties`
and `FB_IotMqtt5UserProperties`. The broker carries user properties, the content type, the response
topic with its correlation data and subscription identifiers, keeps a client from getting its own
messages back when it asks for that (`bNoLocal`), and sends retained messages on subscribing as
`nRetainHandling` says. Beckhoff's five MQTT 5 samples run as they are; the request and the
response sample talk to each other when the two PLCs are given the same broker:

```ts
const mqtt = new Broker()                                 // from src/engine/libs/mqtt
const asker = new Plc(requestFiles, { mqtt }), answerer = new Plc(responseFiles, { mqtt })
```

Not there in MQTT 5: `FB_IotMqtt5ClientBase` with its callbacks, topic aliases (accepted, not
used), message expiry (carried, never applied), and at most 32 user properties per message.

## Tc2_TcpIp: sockets on a simulated network

`FB_SocketConnect`, `FB_SocketClose`, `FB_SocketCloseAll`, `FB_SocketListen`, `FB_SocketAccept`,
`FB_SocketSend`, `FB_SocketReceive`, `FB_SocketUdpCreate`, `FB_SocketUdpSendTo`,
`FB_SocketUdpReceiveFrom`, `FB_SocketUdpAddMulticastAddress`, `FB_SocketUdpDropMulticastAddress`,
the helpers `FB_ClientServerConnection`, `FB_ServerClientConnection`, `FB_ConnectionlessSocket` and
`F_CreateServerHnd`, `HSOCKET_TO_STRING`, `HSOCKET_TO_STRINGEX`, `SOCKETADDR_TO_STRING`, with
`T_HSOCKET`, `T_HSERVER`, `ST_SockAddr` and the documented error numbers.

Again there is no real network. A PLC has a network of its own on which a port is the address: a
listener on port 200 is reached by whatever connects to port 200, and host names are not looked at.
A client and a server in one program reach each other. Two PLCs reach each other when they are
given the same network, and whoever runs a PLC can play the other side:

```ts
const net = new Net()                                    // from src/engine/libs/tcpip
const server = new Plc(serverFiles, { net }), client = new Plc(clientFiles, { net })

const conn = plc.net.hostConnect(200)                    // or: be the client yourself
conn.send('hello\0'); plc.scan(); console.log(conn.readText())
```

Beckhoff's TCP sample (a client project and a server project) runs this way without changes.

How it differs: a block has its answer one call after it was started; data that is sent has arrived
at once and whole; nothing is lost or delayed; a connection to a port nobody listens on is refused
at once (`16#8007274D`) instead of timing out. The UDP buffer is 8192 bytes, as the library ships.

**TLS**: `FB_TlsSocketCreate`, `FB_TlsSocketAddCa`, `FB_TlsSocketAddCrl`, `FB_TlsSocketSetCert`,
`FB_TlsSocketSetPsk`, `FB_TlsSocketConnect`, `FB_TlsSocketListen`, with `ST_TlsConnectFlags`,
`ST_TlsListenFlags` and the `TCPADSERROR_TLS_…` numbers. Nothing is encrypted and no certificate
file is read. What is kept is what decides whether two sides can talk at all:

- a TLS client reaches only a TLS listener, and a plain client does not reach a TLS listener;
- with a shared secret (`FB_TlsSocketSetPsk`), identity and key must be the same on both sides;
- with certificates, the server must have been given one, the client a CA certificate (unless
  `bNoServerCertCheck`), and a certificate of its own when the server asks for one;
- an empty path is "not found"; any other path is taken as a good file;
- a setting after the connection was made is refused (`TCPADSERROR_TLS_INVALID_STATE`).

Beckhoff's two TLS samples (shared secret, and certificates) run as they are. The host connects
with `plc.net.hostConnect(8883, { identity: 'line1', key: 's3cret' })`.

## Tc2_EtherCAT: states and parameters on a simulated bus

`FB_EcGetSlaveState`, `FB_EcSetSlaveState`, `FB_EcReqSlaveState`, `FB_EcGetMasterState`,
`FB_EcSetMasterState`, `FB_EcReqMasterState`, `FB_EcGetSlaveCount`, `FB_EcGetAllSlaveStates`,
`FB_EcGetConfSlaves`, `FB_EcGetSlaveIdentity`, `FB_EcGetSlaveCrcError`, `FB_EcGetAllSlaveCrcErrors`,
`FB_EcCoeSdoRead`, `FB_EcCoeSdoReadEx`, `FB_EcCoeSdoWrite`, `FB_EcCoeSdoWriteEx`, `F_CheckVendorId`,
`F_ConvStateToString`, `F_ConvSlaveStateToString`, `F_ConvProductCodeToString` (EL, EK and EP
terminals by name, others as a number), with `ST_EcSlaveState`, `ST_EcSlaveIdentity`, `ST_EcSlaveConfigData`, `ST_EcCrcError`,
`EC_MAX_SLAVES` and the `EC_DEVICE_STATE_…` and `EC_LINK_STATE_…` constants.

There is no fieldbus. Every simulated PLC has a bus that is the way a program hopes to find it: the
master is in OP, and a slave that is asked about is there, in OP, with a good link. Whoever runs the
PLC changes that, to see what the program does about it:

```ts
plc.ethercat.slave(1002, { name: 'EL3064', type: 'EL3064' })   // describe a slave
plc.ethercat.slave(1002, { state: EC_STATE.INIT, link: EC_LINK.NOT_PRESENT })   // a cable is pulled
plc.ethercat.object(1002, 0x1018, 1, [2, 0, 0, 0])             // a parameter the program can read
plc.ethercat.assumePresent = false                             // only described slaves exist
```

A parameter can be read when the host gave it or the program wrote it before; any other read fails
with "not found" (`16#70C`), and so does asking about a slave that is not there. A state that is
asked for is taken at once. Emergency messages, process data, FoE, SoE and the topology blocks are
not there.

## Tc3_EventLogger: messages and alarms

`FB_TcMessage`, `FB_TcAlarm`, `FB_TcEventLogger`, `FB_TcSourceInfo`, `FB_TcArguments`,
`FB_ListenerBase2`, `FB_TcEvent`, `FB_TcEventFilter`, `FB_RequestEventText`,
`FB_RequestEventClassName`, `FB_AsyncStrResult`, `F_GetEventText`, `F_GetEventClassName`,
`FB_TcClearLoggedEventsSettings`, `FB_TcEventCsvExportSettings`, the interfaces `I_TcMessage`,
`I_TcEventBase`, `I_TcArguments`, `I_TcSourceInfo`, and `TcEventEntry`, `TcEventSeverity`,
`TcEventConfirmationState`, `TcLcid`.

On a controller, events go to the TwinCAT event logger. Here every simulated PLC has an event log:

```ts
plc.events.onEvent(e => console.log(e.kind, e.source, e.text))   // message, raised, cleared, confirmed
plc.events.logged            // what was sent, oldest first (the last 1000)
plc.events.activeAlarms()    // raised, or still waiting for their confirmation
```

Every event is also written to the PLC's messages, where `ADSLOGSTR` output is, so it shows in the
playground and in `firstscan run`. Two PLCs given the same log (`new Plc(files, { events })`) are
like two PLC projects on one controller: a listener in one hears what the other sends. Beckhoff's
publisher and listener samples run that way.

**Event classes.** PLC code names its events as `TC_EVENTS.<class>.<event>`. TwinCAT generates that
from the event classes of the project, which are kept in the `.tsproj` and in `.tmc` files. The
`firstscan` command reads them from the folder of the PLC project and the one above it, so the
names, the severities and the texts with their `{0}` arguments are those of the project. In the
playground there is no TwinCAT project: declare a `TcEventEntry` constant yourself, and its text is
then "Event" and its number.

How it differs from the original:

- **Texts come at once and in one language.** `RequestEventText` and `FB_RequestEventText` are done
  in the call that asks; the language number is accepted and ignored.
- **An alarm** is known by its class, its number and its source. Raising one that is raised, or
  clearing one that is not, changes nothing and returns `S_FALSE`.
- **Filters**: `IsMessage`, `IsAlarm`, `AND_OP`, `OR_OP` (AND first), `NOT_OP`, `FilterExpression`,
  and the conditions `EventClass`, `EventId`, `Severity`, `TimeRaised`, `Source.Name`. Of the
  comparisons, Beckhoff's manual and samples show `EqualTo`, `GreaterThan` and `Like`; `NotEqualTo`
  and `LessThan` are here on the assumption that they are called so. `EtherCATDevice` is accepted
  and never true.
- **Exporting** needs files, which are not there: `ExportLoggedEvents` is done at once with an error.

Not there: the remote event logger, cause and remedy texts, translations, the `AdsErr` conversions,
and the system's own event classes (`TC_EVENTS.Win32EventClass` unless the project file defines it).

## Tc3_PLCopen_OpcUa: the OPC UA client against simulated servers

`UA_Connect`, `UA_Disconnect`, `UA_ConnectGetStatus`, `UA_GetNamespaceIndex`, `UA_NodeGetHandle`,
`UA_NodeGetHandleList`, `UA_NodeReleaseHandle`, `UA_NodeReleaseHandleList`, `UA_Read`, `UA_ReadList`,
`UA_Write`, `UA_MethodGetHandle`, `UA_MethodCall`, `UA_MethodReleaseHandle`, `UA_Browse`,
`UA_HistoryUpdate`, `UAHADataValue`, with the enumerations and structures of the library
(`ST_UASessionConnectInfo`, `ST_UANodeID`, `ST_UANodeAdditionalInfo`, `ST_UAIndexRange`,
`ST_UAMethodArgInfo`, `ST_UABrowseDescription`, `ST_UAReferenceDescription` …) and its error
numbers (`16#E4DD0110` server not found, `16#E4DD0113` node unknown …).

No connection leaves the computer. A server exists because the code around the PLC made one:

```ts
const server = plc.opcua.server('opc.tcp://localhost:4840')
const ns = server.namespace('urn:my:plant')
server.variable(`ns=${ns};s=Tank.Level`, 'Double', 42.5)
server.variable(`ns=${ns};s=Tank.Counts`, 'Int32', [10, 20, 30])
server.method(`ns=${ns};s=Tank`, `ns=${ns};s=Tank.Fill`, ['Int16'], ['Int32'], ([n]) => [n * 2])
server.value(`ns=${ns};s=Tank.Level`)            // what the PLC wrote
```

or because another simulated PLC is the server, as with TwinCAT's own OPC UA server: its variables
marked `{attribute 'OPC.UA.DA' := '1'}`, and what is inside them, are nodes named by their path
(`MAIN.stPump.nSpeed`) in the namespace `urn:BeckhoffAutomation:Ua:PLC1`.

```ts
const world = new OpcUa()
world.server('opc.tcp://localhost:4840').expose(stationPlc)
const client = new Plc(files, { opcua: world })
```

- A block has its answer on the call after the one that started it. `Done`, `Error` and `ErrorID`
  stay until the next rising edge of `Execute`.
- **Values travel as bytes.** A node's value has to fit the variable it is read into, and a write
  has to have the node's size (a text may be shorter). One index range, for an array with one
  dimension, is supported.
- **Method calls** use the memory layout of the manual: the inputs as descriptions and bytes, the
  outputs as a count, four free bytes, a description for each and then the values without gaps.
  Declare that structure with `{attribute 'pack_mode' := '1'}`, as Beckhoff's sample does.
- **Security is a yes or a no.** A server can ask for a user name and password (`server.users`)
  and can refuse sessions that neither sign nor encrypt (`server.requireSecurity`). Nothing is
  signed or encrypted, and there are no certificates.
- **`UA_HistoryUpdate`** puts the values into `server.history`; nothing reads them back over OPC UA.
- `server.running = false` switches a server off: nobody can connect, and open sessions get errors.
- Not there: subscriptions, attributes other than the value, methods of an exposed PLC
  (`TcRpcEnable`), several index ranges.
- Three things are not in the manual and are FirstScan's reading: the value of `nMaxIndexRange`
  (3), the number of `eUASecurityPolicy_Basic256Sha256` (5, the sample uses the name), and the
  members of `ST_UAReadListReturnInfo` (the sample declares it and reads none of them).

Beckhoff's client sample compiles as it is, and each of its twelve programs runs to its end without
an error against a simulated server that has the nodes the sample asks for.

## Memory and pointers

A controller has memory with addresses; FirstScan has variables. It lays a variable out in bytes when
a program asks for bytes, the way TwinCAT does on a PC: little-endian, each member aligned to its own
size.

- `MEMCPY`, `MEMSET`, `MEMMOVE` and `MEMCMP` work between any two variables, so a structure can be
  copied into an array of bytes and back.
- A pointer can be moved: from element to element of an array (`p + SIZEOF(INT)`, `p[i]`), and byte
  by byte through one string, number or structure (`pByte := ADR(sText) + 3`).
- `{attribute 'pack_mode' := '1'}` on a structure removes the gaps between its members (2, 4 and 8
  limit them), as in TwinCAT.
- A pointer to a structure can be used as a pointer to a structure that lies inside it: the one it
  begins with, or the next of several that lie one after the other (`p + SIZEOF(ST_Unit)`). What is
  written through it lands in that member.
- `ADR(x)` can be kept in a `ULINT` or `PVOID` to tell two things apart. The number is not a real
  address, and a number cannot be turned back into a pointer.
- `__NEW` and `__DELETE` make and free elementary values, structures and arrays of them, not function
  blocks.

Where a controller would read or overwrite whatever lies behind a variable, FirstScan stops and
says how many bytes were asked for and how many there are. A `UNION` still keeps its members
separate.

## Library projects

A TwinCAT project names the libraries it uses in its `.plcproj`. For those on this page nothing is
needed. For any other, `firstscan check`, `run` and `test` look for a PLC project with that name in
the same repository (the folder with `.git`, or else the folder you gave) and compile it together
with your project, and the libraries that one refers to as well:

```console
$ firstscan check ./Line1
library Conveyors  ../libs/Conveyors/Conveyors.plcproj, 14 files
library Core  ../libs/Core/Core.plcproj, 31 files
  2 problems in parts of it that this project does not use (not counted)
12 files, 0 errors, 0 warnings
```

- **Each library has its namespace.** `Core.FB_Timer` and `FB_Timer` both work, a library and the
  project may declare the same name (each sees its own first), and a library's own `MAIN` does not
  run.
- **What the project does not use is left out.** A part of a library that nothing refers to is
  neither set up nor run, and a problem in it does not stop the project; `--libraries` lists those
  problems. This follows TwinCAT, where an object that nothing refers to is not built unless it is
  marked [`{attribute 'linkalways'}`](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/2529686923.html).
  FirstScan honours that attribute: a part that carries it always counts as used.
- **A problem in a part the project does use** is reported under the library's name and stops the
  project, like one of its own.
- `--no-libraries` turns the search off.

This is how projects built on [TcOpen](https://github.com/TcOpenGroup/TcOpen) compile and run. In the
playground only one project is read; library projects are a feature of the command line.

## Data types of the TwinCAT project

Some types a PLC project uses are declared nowhere in it: the structure a terminal generated
(`MDP5001_300_C38DD20B`), the structures of an OPC UA client device. TwinCAT keeps them in the I/O
configuration, in the `.xti` files and the `.tsproj`. `firstscan check`, `run` and `test` read them
from there, from the folder with the `.tsproj` (the PLC project's own, or up to two above it), and
add the ones the project mentions and does not declare:

```console
$ firstscan check ./PLC
3 data types that the TwinCAT project keeps outside the PLC (made by terminals and devices) were read from its I/O configuration: …
```

A member that is one `BIT` in TwinCAT is a `BOOL` here, so such a structure has the right members
and not the right size in bytes. Types that carry a library's namespace, function blocks and event
classes are not read this way.

## Tests: TcUnit and Tc3_PlcTestFramework

`firstscan test` runs both kinds.

**TcUnit.** `FB_TestSuite`, `TEST`, `TEST_ORDERED`, `TEST_FINISHED`, `TEST_FINISHED_NAMED`, `RUN`,
`RUN_IN_SEQUENCE`, `AssertTrue`, `AssertFalse` and `AssertEquals_<TYPE>`: a stand-in with enough
to run test suites written for [TcUnit](https://tcunit.org).

A repository that holds the TcUnit library itself, as a library project, gets the real one: it is
compiled like any other [library project](#library-projects), it reports as it does in TwinCAT, and
`firstscan test` reads the results from its messages. TcUnit's own verification project runs this
way. Of the 207 messages its verifier program expects or rules out that were checked, 200 come out
as expected; the other seven hold 64-bit values above 2^53, which FirstScan does not keep exactly.
One of its tests fills a ten-byte buffer and TcUnit then writes one byte past it; FirstScan stops
there with a fault, where a real PLC overwrites what lies behind the buffer.

**Tc3_PlcTestFramework** (Beckhoff's TwinCAT 3 Test Framework, TF1140). `FB_TestCaseBase` with
`Assert`, `AssertTrue`, `AssertFalse`, `AssertEqual`, `AssertNotEqual`, `AssertAbsEqual`,
`AssertRelEqual`, `AssertContains`, `AssertIsGreaterThan`, `AssertIsGreaterThanOrEqualTo`,
`AssertIsLessThan`, `AssertIsLessThanOrEqualTo`, `AssertIsInRange`, `AssertIsNull`,
`AssertIsNotNull`, `Succeed`, `CleanUp`, `GetCurrentStep`, `GoToStep`, `IncStep`, `IncStepIf`,
`IsRelEqual`; `FB_TestCaseBasePrep` and `FB_TestPrepBase` for preparation steps; and
`F_CallTestController`.

- A test case runs cycle after cycle until `Succeed()`, a failed assert or its time-out. The test
  cases run one after the other, in the order they are declared.
- The attributes `Name`, `Timeout`, `Owner` and `Category` are read; test cases are listed under
  their category.
- In TwinCAT a test client on the PC starts the test cases and collects the results. Here they
  start by themselves and `firstscan test` prints the results. There are no JUnit or HTML reports.
- The manual names the library's three settings (`MaxTestCaseCount`, `DefaultTimeout`,
  `DefaultOwner`) and gives no values. FirstScan's are 1024, 30 seconds and an empty owner.
- `AssertEqual` compares two variables of any type, so both have to be of the same type: an `INT`
  4 and a `UINT` 4 are not equal.

## SysFile: files in memory

`SysFileOpen`, `SysFileClose`, `SysFileRead`, `SysFileWrite`, `SysFileDelete`, `SysFileRename`,
`SysFileCopy`, `SysFileGetSize`, `SysFileGetSizeByHandle`, `SysFileGetPos`, `SysFileSetPos`,
`SysFileEOF`, `SysFileFlush`, `SysFileTruncate`, `ACCESS_MODE`, the types `RTS_IEC_HANDLE`,
`RTS_IEC_RESULT`, `RTS_IEC_SIZE`, `RTS_INVALID_HANDLE`, and the general error numbers of CmpErrors
(`ERR_OK`, `ERR_FAILED`, `ERR_NO_OBJECT`, `ERR_INVALID_HANDLE` …). The interface is the one in the
public CODESYS library documentation.

- **The files are not on your disk.** Each PLC has a small file system in memory. From TypeScript it
  is `plc.disk`: `plc.disk.write('recipe.txt', 'speed=40')` before a run, `plc.disk.text('log.csv')`
  after it, `plc.disk.list()`. Two PLCs given the same `new Files()` share their files.
- The files stay through a reset of the PLC, as on a disk; what was open is closed.
- A handle and a size are numbers here. CODESYS declares both as `POINTER TO BYTE`.
- `SysDir` is known as a name (`SysDir.CmpErrors.Errors.ERR_OK`); its directory functions are not
  there. Every path is just a name: a file can be written to `logs/a.csv` without the folder.
- The file blocks of Tc2_System (`FB_FileOpen` …) are a different interface and are not there yet.

## Not included

When a project uses a block FirstScan does not have, the message says which library it belongs to:

```
Unknown type "FB_CTRL_PID". It belongs to Beckhoff's Tc2_ControllerToolbox (TF4100, controller toolbox) library, which FirstScan does not include
```

The larger ones that are missing: the controller toolbox (Tc2_ControllerToolbox), most of the drive
library (Tc2_MC2_Drive), building automation (TF8040), Modbus, serial communication, and the file
and ADS blocks of Tc2_System (`FB_FileOpen`, `ADSREAD` …).

## Adding to a library

The libraries are in `src/engine/libs/`. Most of each is Structured Text in a string
(`utilities.ts`, `mc2.ts`, `json.ts`, `xml.ts`, `mqtt.ts`, `tcpip.ts`, `ethercat.ts`,
`eventlogger.ts`, `testframework.ts`, `sysfile.ts`, `opcua.ts`), compiled together with a project when
the project mentions one of the library's names. What Structured Text cannot do here, such as
formatting, the calendar, a JSON parser or the simulated broker and network, is TypeScript next to
it (`natives.ts` and the same files).

- Take the interface from Beckhoff's documentation: names, order, types and defaults. Do not copy
  code or descriptions.
- Inside a library, call only its private helpers (names that start with `__FS_`) and the functions
  that are always there. A project may declare its own `F_YearIsLeapYear`, and then every call to
  that name means the project's.
- Add tests to `tests/libs.test.ts`.
- `npx tsx scripts/corpus-missing.ts corpus` lists the names that real projects use and FirstScan
  does not know, most widely used first (`scripts/fetch-corpus.sh` downloads the projects).
