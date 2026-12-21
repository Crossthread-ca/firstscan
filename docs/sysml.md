# From a SysML v2 model to a PLC program

`firstscan sysml` reads a system model written in SysML v2 text, turns it into Structured Text, and checks the requirements in the model against that program.

```
npx firstscan sysml examples/sysml/pump.sysml            # translate, and say what came out
npx firstscan sysml examples/sysml/pump.sysml --st       # print the Structured Text
npx firstscan sysml examples/sysml/pump.sysml --out plc  # write TwinCAT files
npx firstscan sysml examples/sysml/pump.sysml --check    # try to break the requirements
```

In the playground, the models are at the end of the examples menu, and *Open* takes a `.sysml` file. The Requirements tab shows whether each one is met right now, and *Try to break them* does what `--check` does.

This is a first version. It reads a part of SysML v2, not all of it. What it does not read is an error with the line and the name of the construct, so nothing is left out in silence. Things that are read but have no effect, such as a requirement that no part is said to satisfy, give a note.

## One example

The pump in `examples/sysml/pump.sysml` empties a well. The model says what the pump sees and does, which states it has, and what must always be true:

```
part def Pump {
    in attribute start : Boolean;
    in attribute level : Real;                  // level in the well, in percent
    out attribute run : Boolean := false;

    attribute minLevel : Real = 10.0;
    attribute restartLevel : Real = 20.0;
    attribute dry : Boolean = level < minLevel;

    state control {
        entry; then stopped;
        state stopped;
        accept when start and not stop if level >= restartLevel then running;
        state running {
            entry action { assign run := true; }
            exit action { assign run := false; }
        }
        accept when dry then stopped;
        accept after 3 [s] if not hasFlow then fault;
        ...
    }
}

requirement noDryRun {
    doc /* The pump shall not run when the well is almost empty. */
    subject pump : Pump;
    require constraint { not (pump.run and pump.level < pump.minLevel) }
}

part pump : Pump;
satisfy noDryRun by pump;
```

From this come an enum `E_Pump_Control` with the states, a function block `FB_Pump` with a `CASE` over them and a `TON` for the three seconds, a `GVL_IO` with the inputs and outputs, `PRG_Requirements`, and a `MAIN` that calls it all. The comments of the model come along.

`--check` says that all three requirements of the pump hold, and what it did to find out:

```
Every state the program can reach was visited: 34 states. From each, one scan with each of the
80 combinations of the inputs below was tried (2,720 scans), with 100 ms between scans.
```

`examples/sysml/pump-broken.sysml` is the same pump with a mistake: the start does not look at the level. The check finds it and shows the shortest way there:

```
BROKEN  noDryRun: The pump shall not run when the well is almost empty.
        It takes 2 scans from a cold start:
          scan 1   at 0 ms     set pump.start = FALSE, ..., pump.level = 9.0  =>  pump.control: stopped, ...
          scan 2   at 100 ms   set pump.start = TRUE  =>  pump.control: stopped → running, pump.run: FALSE → TRUE
```

The pump runs dry for one scan before the interlock stops it. `examples/sysml/conveyor.sysml` is a larger model, with two parts, ports, signals, and states inside a state.

## How requirements are checked

A requirement is checked when the model says who satisfies it: `satisfy noDryRun by pump;`. Inside a part, `assert constraint name { ... }` does the same. A requirement is broken when every `assume constraint` is true and a `require constraint` is not, at the end of a scan.

**While the program runs.** `PRG_Requirements` works them out in every scan. The first scan in which one is broken gives an error in the log with its name and the time. This part is ordinary Structured Text, so it goes along to the real PLC.

**All of it, with `--check`.** Starting from a cold start, the generated code is run for one scan with every combination of the inputs. Each new state of its memory is then the start of the same again, until no new state turns up. Then every state the program can reach has been visited, and the answer covers every sequence of inputs, however long.

What the answer does and does not say:

- It is about the model in the FirstScan simulator. It says nothing about the wiring, the sensors, the real controller, or a requirement that nobody wrote down. It is not a safety certificate.
- A number has too many values to try them all. When the model only compares an input with fixed limits, the values at, between and beyond those limits stand for all the others, and the check is complete. When the model calculates with the input, or compares it with something that changes, only the values listed were tried. The output marks that input with `ONLY`, and the requirement with `HOLDS FOR THE VALUES TRIED`.
- Inputs change between scans, never during one, and the time between scans is fixed. By default that is the longest time up to 100 ms that fits every duration in the model. `--step 10ms` changes it. A shorter step gives more states.
- When there are too many states, or it takes longer than a minute, the check stops and says so: `Every sequence of up to 12 scans ... was tried. Longer ones were not.` It never samples without telling. `--limit 5m` gives it more time, `--depth 20` stops it after 20 scans in a row.
- More than 65,536 combinations of the inputs are refused.

## What is supported

| SysML v2 | Structured Text |
| --- | --- |
| `package`, `import` | names are looked up through them |
| `part def`, `part x : Def;`, `part x { ... }`, `:>`, `:>>` | a function block for each kind of part, an instance for each part |
| `attribute` with `Boolean`, `Integer`, `Natural`, `Positive`, `Real`, `Rational`, `String` | `BOOL`, `DINT`, `LREAL`, `STRING` |
| `attribute` with a type from `ISQ`: duration, length, mass, speed, and so on | `TIME` for durations, else `LREAL` in the SI unit |
| `in attribute`, `out attribute` | inputs and outputs |
| `attribute x = 5;` / `= a > b;` / `:= 5;` | a constant / worked out in every scan / a variable with a start value |
| `enum def` | an enum |
| `port def`, `port p : Def;`, `~Def`, `connect`, `bind` | variables, and the assignments between them |
| `state def`, `state` with `entry`, `do`, `exit`, and states inside states | an enum and a `CASE` |
| `accept Signal`, `accept Signal via port` | a rising edge on a `BOOL` input |
| `accept when condition` | the condition, looked at in every scan |
| `accept after 5 [s]` | a `TON` that starts when the state is entered |
| `if guard`, `do effect`, `then target` | the condition, the code, the next state |
| `action` with `assign`, `if ... else`, `perform` of another action | the code, written where it is used |
| `requirement def`, `requirement`, `subject`, `assume`, `require`, `satisfy ... by`, `assert constraint` | `PRG_Requirements` |
| `doc`, `/* */`, `//` | comments |

Units: `s min h`, `m mm cm km`, `m/s`, `kg g`, `K`, `Pa`, `N`, `W kW`, `A`, `V`, `Hz`, `m³ L`. The SI package has no `ms`, so half a second is `0.5 [s]`.

Not supported, each with a message: multiplicities such as `[4]`, `ref`, actions and states with parameters, `parallel` states, `then done`, `send`, `accept at`, `decide`, `merge`, `fork`, `join`, `for` and `while`, `flow`, `calc`, `analysis`, `use case`, `view`, `allocation`, variations, enum values with data, signals with data, and working out new units (a length times a length).

## Choices the language leaves open

- **One transition per scan** in each state machine. A program moves on from its first state in the second scan at the earliest.
- **When several transitions can be taken**, those of the innermost state go first, then the order in which they are written.
- **`do`** runs once, right after `entry`. A `loop { ... }` in it runs one pass per scan while the state is active.
- **`accept when`** is taken at once if the condition is already true when the state is entered.
- **A signal** that comes while no state waits for it is lost.
- **Parts run in the order in which they are written.** A part that reads from a later one sees the value of the scan before.
- **An attribute without a value** starts at 0 or `FALSE` in a PLC. The model does not say that, so there is a note.

The generated files compile in FirstScan. They have not been opened in TwinCAT itself yet.

## From code

```ts
import { translateSysml, checkModel, describeCheck } from './src/sysml'

const model = translateSysml(text)       // { ok, problems, files, inputs, outputs, requirements, machines, ... }
if (model.ok) {
  const words = describeCheck(checkModel(model, { maxMs: 5000 }))   // { ok, found, covered }
}
```
