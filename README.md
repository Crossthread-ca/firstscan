# FirstScan

Run, check and test TwinCAT-style Structured Text without a PLC.

FirstScan is an open-source engine for IEC 61131-3 Structured Text in the TwinCAT 3 dialect, with three
ways to use it: a playground in the browser, a single HTML file that works offline, and a command-line
tool for build servers. No Windows, no TwinCAT installation, no licence.

**[Try it in your browser](https://crossthread-ca.github.io/firstscan/)** · [Download the single file](https://github.com/Crossthread-ca/firstscan/releases/latest) · [Set it up from source](#set-up)

![The playground: code on the left, a pedestrian crossing controlled by that code and a scope on the right](docs/screenshot.png)

## Three ways to use it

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
`FB_TestSuite`, with `TEST`, `TEST_FINISHED` and the `AssertEquals_*` methods. Every command exits with
code 1 when something is wrong and can print JSON (`--json`), so it fits into any build pipeline.
Time is simulated, so a test that waits ten seconds for a timer finishes in milliseconds.

## Set-up

You need [Node.js](https://nodejs.org) 20.19 or newer.

```sh
git clone https://github.com/Crossthread-ca/firstscan.git
cd firstscan
npm install          # also builds the command-line tool

npm run dev          # the playground on http://localhost:5190
npx firstscan --help # the command line
npm test             # the test suite
```

`npm run build` writes the playground to `dist/` as plain static files that can be hosted anywhere,
in any folder. `npm run build:single` writes `dist-single/firstscan.html`.

The folder `samples/` holds the built-in examples as TwinCAT object files. Try the command line on them,
or add them to a TwinCAT project with *Add > Existing Item*.

## What the engine supports

- Programs, function blocks, functions, methods, properties, actions, interfaces
- `EXTENDS`, `IMPLEMENTS`, `ABSTRACT`, `THIS^`, `SUPER^`, `FB_init`
- Structs, enums, arrays, strings, pointers, references, `VAR_IN_OUT`
- Whole numbers that wrap at their real width; `REAL` at single precision
- `TON`, `TOF`, `TP`, `R_TRIG`, `F_TRIG`, `CTU`, `CTD`, `CTUD`, `SR`, `RS` and their `LTIME` variants
- The standard maths, selection, bit-shift, string and conversion functions
- `ADSLOGSTR`, `_TaskInfo`, `TIME()`
- A TcUnit-compatible test library: `FB_TestSuite`, `TEST`, `TEST_ORDERED`, `TEST_FINISHED`,
  `TEST_FINISHED_NAMED`, `RUN`, `AssertTrue`, `AssertFalse`, `AssertEquals_<TYPE>`

Not supported yet:

- Ladder, function block diagram, SFC and CFC (such objects are read, their bodies left empty)
- Raw memory: `MEMCPY`, pointer arithmetic, a `UNION` that overlays its members
- Beckhoff libraries beyond the basics of Tc2_Standard and Tc2_System: no motion, no fieldbus, no ADS
- `ARRAY[*]`, `ANY`, several tasks
- 64-bit whole numbers are exact only up to 2^53

Measured against real code: the parser accepts 1,851 of the 1,857 Structured Text objects in ten public
TwinCAT projects (Beckhoff's sample repositories, TcUnit, TcOpen). Whole projects mostly fail to compile
for one reason: they use Beckhoff libraries FirstScan does not have. Code that is your own logic
(sequences, state machines, calculations) is where it works today.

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
| `src/engine/` | Lexer, parser, type checker and compiler (to JavaScript closures), the runtime, the built-in libraries (written in Structured Text, see `prelude.ts`), the TwinCAT file reader and writer. No browser needed. |
| `src/cli/` | The `firstscan` command. |
| `src/scenes/` | The virtual machines: a model with the physics, testable without a browser, and an SVG view. |
| `src/ui/` | Editor (CodeMirror 6), watch list, scope, import, export, sharing. |
| `src/examples.ts` | The example projects. Each one that has a machine must solve it in the tests. |
| `tests/` | Unit tests. `scripts/e2e.mjs` is a click-through test in a headless browser. |

## Roadmap

- More of the Beckhoff libraries: Tc2_System, Tc2_Utilities, Tc2_Math
- Simulated motion: Tc2_MC2 function blocks driving virtual axes
- `ARRAY[*]` and the array asserts of TcUnit
- An ADS server, so HMIs, scripts and data loggers can connect to the simulated PLC as if it were real
- An editor extension with error checking as you type
- More machines, and a way to describe your own
- An npm package, so `npx firstscan` works without cloning

Ideas and bug reports are welcome as issues. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE). Use it, change it, build on it.

## Not affiliated with Beckhoff

FirstScan is an independent project by [Crossthread](https://crossthread.ca). It is not affiliated with
or endorsed by Beckhoff Automation. TwinCAT is a registered trademark of Beckhoff Automation GmbH.
TcUnit is a separate open-source project; FirstScan contains its own small stand-in for it and none of
its code.
