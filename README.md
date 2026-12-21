# FirstScan

Run, check and test TwinCAT-style Structured Text without a PLC.

FirstScan is an open-source engine for IEC 61131-3 Structured Text in the TwinCAT 3 dialect, and the tools
built on it: an editor for your own TwinCAT projects, a playground in the browser, a single HTML file that
works offline, a command-line tool for build servers, and a gateway with live tags, trends and alarms.
No Windows, no TwinCAT installation, no licence.

**[Try the playground](https://crossthread-ca.github.io/firstscan/)** · **[Try the gateway](https://crossthread-ca.github.io/firstscan/gateway/)** · [Download the single file](https://github.com/Crossthread-ca/firstscan/releases/latest) · [Set it up from source](#set-up)

![The playground: code on the left, a pedestrian crossing controlled by that code and a scope on the right](docs/screenshot.png)

[![A six-axis robot stacking boxes on a pallet has stopped because a person stands in the light curtain](docs/robot.jpg)](https://crossthread-ca.github.io/firstscan/#robot)

The [robot cell](https://crossthread-ca.github.io/firstscan/#robot) is one of the examples. Everything the arm does comes from the Structured Text beside it: the joint
angles, the path, following the belt and stopping for a person. Change a line while it runs and watch.

## Your own project

![A TwinCAT project open in the editor: its files on the left, the code with live values, the watch list](docs/ide.png)

FirstScan opens a TwinCAT PLC project from a folder, edits it, runs it, tests it and saves to the same files.

```sh
firstscan ide ./MyPlcProject     # opens in your browser, saves to the folder
firstscan new MyProject          # or start with an empty project
```

In Chrome and Edge the [playground](https://crossthread-ca.github.io/firstscan/) can also open a folder by itself, with nothing installed:
press the project name at the top and choose *Open a folder*. Library projects are only found with
`firstscan ide`, because the page can see no more than the folder it was given.

- **Only what you edit changes.** The code goes back into its own place in the `.TcPOU`, `.TcGVL`, `.TcDUT` or
  `.TcIO` file. Ids, folders, line ends, ladder and CFC drawings and everything FirstScan does not know stay
  as they are, so version control shows the lines you changed and no others. New, renamed and deleted files
  are entered in the `.plcproj`.
- **Nothing is overwritten behind your back.** When TwinCAT, git or another editor changes a file, it is loaded
  again. If you were editing that file, you choose which version stays. Text that a TwinCAT file has no place
  for, or a comment that is never closed, is not saved, and the reason is shown with its line.
- **Finding your way.** Go to a declaration (F12, or Ctrl or Cmd and a click), list every use of a name
  (Shift+F12), go to a file, function block or method by name (Ctrl/Cmd+P), search all files (Ctrl/Cmd+Shift+F).
- **Run and test.** The code runs in the page with live values, as in the playground. Projects with TcUnit tests
  or tests for Beckhoff's framework get a Tests tab.

`firstscan ide` answers on this computer only, to the browser that opened the address with its key, and reads
and writes nothing outside the folder you gave it.

How far this is tested: saving was tried on the 2,051 object files of ten public repositories, with one edit in
each of their 9,916 declarations and bodies and with tens of thousands of random ones. The saved files have not
been opened in TwinCAT itself yet, and neither has a project made with `firstscan new`. Keep your project in
version control, and please open an issue if TwinCAT says anything about a file.

It is not a replacement for TwinCAT XAE: it cannot draw ladder or CFC, set up I/O, or download to a controller.

## From a SysML v2 model

![A SysML v2 model of a pump, its requirements, and the two scans that break one of them](docs/sysml.png)

Write the system as a model in SysML v2 text: its parts, their states, and what must always be true. FirstScan
turns it into Structured Text and tries to break the requirements against the code it made, with every
combination of the inputs from every state the program can reach.

```sh
firstscan sysml pump.sysml --check       # does every requirement hold? If not, how is it broken
firstscan sysml pump.sysml --out plc     # write TwinCAT files
```

In the playground, pick one of the models at the end of the examples menu, or open a `.sysml` file. The code
follows the model as you edit it, and keeps running.

It reads a part of SysML v2, and says so with the line when a model uses something else. The answer is about the
code in the simulator, not about the machine, and it is not a safety certificate. [What is supported, and what
the check covers](docs/sysml.md).

## The playground and the command line

**In the browser.** Write code, press Run, watch the scan cycle. Live values sit next to the code the way
TwinCAT's online view shows them, a watch list lets you change values, a scope draws signals over time,
and small virtual machines (a pedestrian crossing, a conveyor sorter, a batch tank, a motor starter) react
to your outputs. Edit the code while it runs and the values are kept, like an online change. Open
`.TcPOU`, `.TcGVL`, `.TcDUT` and `.TcIO` files, or drop a whole TwinCAT project folder on the page.
A project can be shared as a link.

**As one file.** `firstscan.html` on the [releases page](https://github.com/Crossthread-ca/firstscan/releases/latest) is the whole playground in a single file.
Download it, double-click it, done. It needs no server and no internet connection, so it also works on
an engineering laptop that is kept off the network.

**On the command line.**

```console
$ firstscan check ./MyPlcProject
POUs/FB_CountingPump.TcPOU: FB_CountingPump.Switch (Impl), line 2: error: Unknown name "nStart". Did you mean nStarts?
4 files, 1 error, 0 warnings

$ firstscan run samples/pump-station --time 16s --watch MAIN.nDemand,MAIN.fTotal
MAIN.nDemand  2
MAIN.fTotal   35.0
1600 cycles, 16.000 s of PLC time at 10 ms per cycle

$ firstscan test samples/unit-tests
FB_Tests
  ✓ Clamp_KeepsValuesInRange  3 asserts
  ✓ Debounce_IgnoresShortPulses  5 asserts
2 tests: 2 passed, 0 failed  (0.06 s of PLC time)
```

`check` reports errors the way TwinCAT's error list names them (object, declaration or implementation,
line). `test` runs unit tests written for [TcUnit](https://tcunit.org): function blocks that extend
`FB_TestSuite`, with `TEST`, `TEST_FINISHED` and the `AssertEquals_*` methods. It also runs test
cases written for Beckhoff's own test framework (Tc3_PlcTestFramework): function blocks that extend
`FB_TestCaseBase`. Every command exits with
code 1 when something is wrong and can print JSON (`--json`), so it fits into any build pipeline.
Time is simulated, so a test that waits ten seconds for a timer finishes in milliseconds.

A project that uses libraries which are projects themselves (your own, or open-source ones such as
[TcOpen](https://github.com/TcOpenGroup/TcOpen)) is compiled together with them: the command reads the
library references in the `.plcproj` and finds those projects in the same repository.
[More about that](docs/LIBRARIES.md#library-projects). It also reads the event classes of the TwinCAT
project (from the `.tsproj` and `.tmc` files), so code that sends `TC_EVENTS.<class>.<event>` compiles
and its messages come with their texts.

## Gateway

![The gateway: a pump station with live values, setpoints and controls](docs/gateway.png)

The gateway is the control-room side: one server, opened in a browser, that shows what the controllers
are doing and lets people act on it.

```console
$ firstscan gateway
FirstScan Gateway 0.2.0
  Web interface   http://127.0.0.1:8088/
  Data folder     ./firstscan-data
  Devices         Pump station V-100 (simulated)
```

What it does today:

- **Devices.** A device is a PLC. It can be a simulated one (a Structured Text project executed by the
  FirstScan engine in real time: `firstscan gateway --project ./MyPlcProject`) or a Beckhoff controller
  read over ADS (see below).
- **Tags.** Every variable of the PLC is a tag with a type, a unit, a quality and a time stamp. Search
  them, write to them, pin them to the overview.
- **Trends.** Chosen tags are recorded on change and drawn over the last minutes or hours.
- **Alarms.** A tag that is TRUE, or above or below a limit, raises an alarm with a priority. Alarms are
  acknowledged by a named person and kept in a journal.
- **A process screen** for the built-in demo: a surge drum with duty and standby transfer pumps and a
  high-high level shutdown, controlled by real PLC code (`samples/battery`). Change the setpoints, trip a
  pump, and watch the code react. It comes as a diagram and as a 3D view you can turn and zoom, with the
  liquid level, the flow in the pipes and the state of each pump shown live. In 3D the station stands
  where such a station would: on a fenced gravel lease on the prairie, with its control building, the
  pump jacks of the wells nodding in the distance while oil comes in, and the plant it pumps to on the
  horizon. The light theme shows it by day, the dark theme at dusk with the floodlights on.

![The pump station in 3D: the drum with its level, the pumps, flow in the pipes, on its fenced lease](docs/gateway-3d.png)

![The same station at dusk, in the dark theme: floodlights on, the sun setting behind a pump jack](docs/gateway-3d-dusk.png)
- **Accounts and an audit log.** Viewer, operator and administrator roles. Every write, sign-in and
  change of settings is recorded with who did it.

Safe by default: the gateway listens on this computer only until you start it with `--host 0.0.0.0`,
nothing can be changed without signing in, and the first administrator password is generated and shown
once. `firstscan gateway --help` lists the options.

What it does not do yet, said plainly: screens cannot be built by hand, history lives in memory with a
snapshot on disk rather than in a database, and there is no redundancy. It is a preview to try and to
build on, not something to run a plant with.

### ADS, in both directions

ADS is the protocol Beckhoff controllers speak. FirstScan has it on both sides.

**Reading a controller.** The gateway browses the controller's symbol and data-type tables, turns every
plain value into a tag (members of structs and function blocks included) and reads them all in bulk four
times a second. Writing a tag writes the variable.

```sh
firstscan gateway --ads 192.168.1.20 --ads-net-id 192.168.1.20.1.1
```

The controller must have an ADS route for the computer the gateway runs on, as for any ADS client. By
default the gateway introduces itself with this computer's address followed by `.1.1`; set another AMS
Net ID with `--ads-local-net-id`.

**Being a controller.** With `--serve-ads` the simulated PLC answers on ADS like a TwinCAT runtime on
port 851: symbol upload, reads and writes by name, by handle and by address, bulk reads, notifications,
run and stop. An HMI, a Python script with pyads, a data logger or another SCADA system can be developed
against it with no hardware on the desk.

```sh
firstscan gateway --serve-ads            # the demo plant, also on ADS port 48898
firstscan gateway --project ./MyPlcProject --serve-ads 48899
```

ADS has no sign-in of its own, so the ADS server listens on this computer only unless you start the
gateway with `--host 0.0.0.0`. Do that on a network you trust.

How far this is tested: the server passes a test suite driven by [ads-client](https://github.com/jisotalo/ads-client),
an independent open-source client in everyday use with real controllers, and the gateway's own client is
tested against that server. Neither has been run against a physical TwinCAT controller yet. If you try
it on one, please open an issue with what you see.

## Set-up

You need [Node.js](https://nodejs.org) 20.19 or newer.

```sh
git clone https://github.com/Crossthread-ca/firstscan.git
cd firstscan
npm install            # also builds the command-line tool, the editor and the gateway

npm run dev            # the playground on http://localhost:5190
npx firstscan ide ./MyPlcProject   # the editor, on a project of yours
npx firstscan --help   # the command line
npx firstscan gateway  # the gateway on http://localhost:8088
npm test               # the test suite
```

`npm run build` writes the playground to `dist/` as plain static files that can be hosted anywhere,
in any folder. `npm run build:single` writes `dist-single/firstscan.html`.

The folder `samples/` holds the built-in examples as TwinCAT object files. Try the command line on them,
or add them to a TwinCAT project with *Add > Existing Item*.

## What the engine supports

- Programs, function blocks, functions, methods, properties, actions, interfaces
- `EXTENDS`, `IMPLEMENTS`, `ABSTRACT`, `THIS^`, `SUPER^`, `FB_init`
- Structs, enums, arrays, strings, pointers, references, `VAR_IN_OUT`
- Memory as bytes, laid out as TwinCAT lays it out: `MEMCPY`, `MEMSET`, `MEMCMP`, pointers that step
  through an array or through the bytes of one variable, `__NEW` and `__DELETE`
- `ANY` inputs, `ARRAY[*]`, `__VARINFO`, `__QUERYINTERFACE`, `__QUERYPOINTER`, `__ISVALIDREF`
- Whole numbers that wrap at their real width; `REAL` at single precision
- `TON`, `TOF`, `TP`, `R_TRIG`, `F_TRIG`, `CTU`, `CTD`, `CTUD`, `SR`, `RS` and their `LTIME` variants
- The standard maths, selection, bit-shift, string and conversion functions
- `ADSLOGSTR`, `_TaskInfo`, `TIME()`
- Its own versions of everyday blocks from Beckhoff's libraries, with the same names, inputs and
  outputs ([the full list](docs/LIBRARIES.md)):
  - Tc2_Utilities and Tc2_System: `FB_FormatString`, date and time (`FB_LocalSystemTime`, `NT_GetTime`,
    `RTC`, `TIMESTRUCT` and the conversions), `FB_StringRingBuffer`, `FB_BasicPID`, hexadecimal and
    binary text, Tc2_Math
  - Tc2_MC2: motion on a simulated axis. `MC_Power`, `MC_Home`, `MC_MoveAbsolute`, `MC_MoveRelative`,
    `MC_MoveVelocity`, `MC_Stop`, `MC_Halt`, `MC_Jog` and the reading blocks move an `AXIS_REF` with a
    trapezoidal profile, without a drive or the NC
  - Tc3_JsonXml: JSON and XML. `FB_JsonSaxWriter`, `FB_JsonSaxReader`, `FB_JsonDomParser`,
    `FB_JsonReadWriteDataType` (a structure as JSON and back) and `FB_XmlDomParser`
  - Tc3_IotBase: MQTT 3 and MQTT 5. `FB_IotMqttClient` and `FB_IotMqtt5Client` with their message
    queues, against a broker inside the simulated PLC, so a program can publish and subscribe, ask
    and answer, with no network
  - Tc2_TcpIp: TCP and UDP sockets, also with TLS, on a simulated network that two PLCs, or a test,
    can share
  - Tc2_EtherCAT: slave and master states and CoE parameters on a simulated bus. It runs by default;
    a test can pull a cable and see what the program does
  - Tc3_EventLogger: messages and alarms (`FB_TcMessage`, `FB_TcAlarm`, `FB_TcEventLogger`),
    listeners and filters, with an event log for every simulated PLC
- Library projects: a project is compiled together with the library projects it refers to, each
  under its own namespace

![Motion in the playground: an axis moving there and back, position and velocity in the scope](docs/motion.png)

- A TcUnit-compatible test library: `FB_TestSuite`, `TEST`, `TEST_ORDERED`, `TEST_FINISHED`,
  `TEST_FINISHED_NAMED`, `RUN`, `AssertTrue`, `AssertFalse`, `AssertEquals_<TYPE>`. A repository that
  holds the TcUnit library itself runs the real one
- Beckhoff's test framework (Tc3_PlcTestFramework, TF1140): `FB_TestCaseBase` with its asserts,
  preparation steps, `F_CallTestController`
- Files: the `SysFile` functions on a file system in memory that the code around the PLC can read
  and fill
- OPC UA: the sixteen client blocks of Tc3_PLCopen_OpcUa (connect, read, write, lists, method calls,
  browse, history) against simulated servers, which can be made in code or be another simulated PLC
- The types that terminals and devices generate, read from the TwinCAT project's I/O configuration

Not supported yet:

- Ladder, function block diagram, SFC and CFC (such objects are read, their bodies left empty)
- A `UNION` that overlays its members (they are kept separate), turning a number into a pointer
- Real connections: the MQTT broker, the network of the socket blocks, the EtherCAT bus, the event
  logger and the OPC UA servers are simulated inside the PLC. With TLS and OPC UA security nothing
  is encrypted and no certificate is read
- The controller toolbox, most of the drive library, building automation, Modbus, OPC UA
  subscriptions, the file blocks of Tc2_System (`FB_FileOpen` …) and the ADS blocks. The message for an unknown block says
  which library it belongs to
- In motion: coupling and cams, jerk-limited and blended moves, following error. The torque block
  moves the axis and controls no torque; an NC parameter the simulated axis does not have reads as 0
- Several tasks
- 64-bit whole numbers are exact only up to 2^53

Measured against real code: ten public repositories (Beckhoff's samples, TcUnit, TcOpen) hold 97 PLC
projects. 91 of them compile without an error. 84 of those have a program; 83 run 300 cycles without
a fault, and one stops (see TcUnit below). Among them are Beckhoff's samples for JSON and XML, MQTT 3
and 5, TCP/IP with and without TLS, the event logger, the OPC UA client, the power measurement
terminals and the test framework, compiled as they are. Those that come in pairs were run against
each other: the TCP client and server exchange their messages, the MQTT 5 request gets its response,
the event listener hears what the publisher sends. The twelve programs of the OPC UA client sample
all run to their end against a simulated server. 41 of the 43 projects that build on library projects in their
repository compile, most of them on the TcOpen framework.

TcUnit itself compiles, and so does its verification project, which then runs on the real TcUnit
library. Of the 207 messages TcUnit's verifier program expects or rules out that were checked, 200
come out as expected; the other seven hold 64-bit values above 2^53. One test of that project makes
TcUnit write one byte past a ten-byte buffer. FirstScan stops there with a fault, so the comparison
was made with that one test left out.

The six projects that do not compile: two for building automation (TF8040, about 6,200 errors), an
event logger sample whose event class comes with TwinCAT and is not in the repository, and three
TcOpen projects that are broken as published (two call a method on a type, one has an unfinished
statement). `scripts/corpus-compile.ts` repeats the measurement.

Two deliberate differences from a real controller:

- Where a PLC would silently overwrite memory, for example an array index out of range, FirstScan stops
  and names the line.
- After editing running code, all variables keep their values, except a variable whose start value was
  edited: that one takes the new value at once.

FirstScan is for learning, trying ideas, testing logic and showing running examples. It is not a
replacement for testing on the real controller before a machine moves.

## How it is built

| Path | What it is |
| --- | --- |
| `src/engine/` | Lexer, parser, type checker and compiler (to JavaScript closures), the runtime, the built-in libraries (written in Structured Text, see `prelude.ts` and `libs/`), the TwinCAT file reader and writer. No browser needed. |
| `src/ide/` | Working on a folder: the project and its unsaved edits (`workspace.ts`), reading and writing it (`disk.ts` in the browser, `server.ts` behind `firstscan ide`), finding declarations. Writing into TwinCAT files is `src/engine/tcsave.ts` and `tcsplit.ts`. |
| `src/sysml/` | SysML v2: reading a model (`parser.ts`), making Structured Text of it (`translate.ts`), trying to break its requirements (`check.ts`). |
| `src/cli/` | The `firstscan` command. |
| `src/gateway/` | The gateway: `core.ts` (devices, tags, history, alarms, roles; runs in Node and in the browser), `server.ts` (sign-in, live updates, storage), `ads/` (the ADS protocol: client, server, and the memory image of a simulated PLC), `ui/` (the web interface). |
| `src/scenes/` | The virtual machines: a model with the physics, testable without a browser, and an SVG view. |
| `src/ui/` | Editor (CodeMirror 6), watch list, scope, import, export, sharing. |
| `src/examples.ts` | The example projects. Each one that has a machine must solve it in the tests. |
| `tests/` | Unit tests. `scripts/e2e.mjs` and `scripts/e2e-ide.mjs` are click-through tests in a headless browser. |

## Roadmap

- The event log of a simulated PLC as alarms in the gateway
- More libraries: the controller toolbox, motion parameters and torque, files
- The simulated MQTT broker, network and EtherCAT bus shown in the playground and the gateway, and a
  bridge from the broker and the network to real ones
- Library projects when the browser opens a folder by itself, not only with `firstscan ide`
- The editor: renaming a name everywhere it is used, comparing two versions of a file
- Motion: coupling and cams, jerk-limited profiles, a machine with axes to look at
- A `UNION` that overlays its members, the array asserts of TcUnit in the stand-in
- ADS in the field: testing against physical controllers, adding routes from the gateway, notifications
  instead of polling
- Gateway: screens you build yourself, a database behind the history, MQTT and OPC UA, redundancy
- An editor extension with error checking as you type
- More machines, and a way to describe your own
- An npm package, so `npx firstscan` works without cloning

Ideas and bug reports are welcome as issues, and pull requests are welcome too: fork the repository, make a
branch, open the request. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Pictures and models

The picture behind the gateway's sign-in page is an illustration generated with an image model
(`tools/make_art.py`), not a photograph of a real installation. The equipment in the 3D view (vessel,
shutdown valve, pumps, skid, pipe supports) is drawn from generated 3D models, made from reference
pictures produced the same way; the pipes are drawn by the view itself and laid to wherever the
equipment's nozzles are. To use your own models, replace the files in
`src/gateway/ui/assets/models/` (the folder's README says what the view expects of each).

The place the station stands in has no files behind it. The ground, the sky and its clouds, the
fence, the control building, the pump jacks, the power line and everything out to the horizon are
drawn by the view itself (`src/gateway/ui/site3d.ts`), from simple shapes and from pictures it
paints when it starts. On a computer that draws 3D without a graphics card, such as a remote desktop
or a virtual machine, the view draws a plainer version of the same place so that it stays usable.

## Licence

[MIT](LICENSE). Use it, change it, build on it.

## Not affiliated with Beckhoff

FirstScan is an independent project by [Crossthread](https://crossthread.ca). It is not affiliated with
or endorsed by Beckhoff Automation. TwinCAT is a registered trademark of Beckhoff Automation GmbH.
TcUnit is a separate open-source project; FirstScan contains its own small stand-in for it and none of
its code.
