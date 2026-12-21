import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli } from '../src/cli/main'
import { sysml } from '../src/cli/sysml'
import { importFiles } from '../src/engine/loader'
import { Plc } from '../src/engine/plc'
import { exportUnit } from '../src/engine/tcxml'
import { checkModel, defaultStep, describeCheck } from '../src/sysml/check'
import { translateSysml, type SysmlResult } from '../src/sysml/translate'

const example = (name: string) => readFileSync(join(__dirname, '../examples/sysml', name + '.sysml'), 'utf8')
const LIBS = 'private import ScalarValues::*; private import SI::*; private import ISQ::*;'
const model = (body: string) => `package M { ${LIBS}\n${body}\n}`

function translate(src: string): SysmlResult {
  const r = translateSysml(src)
  expect(r.problems.filter(p => p.severity === 'error')).toEqual([])
  return r
}
function start(r: SysmlResult, cycleMs = 10): Plc {
  const plc = new Plc(r.files.map(f => ({ name: f.name + '.st', text: f.text })), { cycleMs })
  expect(plc.diags.filter(d => d.severity === 'error')).toEqual([])
  return plc
}
const run = (src: string, cycleMs = 10) => start(translate(src), cycleMs)
const get = (plc: Plc, path: string) => { const s = plc.lookup(path); if (!s) throw new Error('no ' + path); return s.get() }
const set = (plc: Plc, path: string, v: any) => plc.lookup(path)!.set!(v)
const errors = (src: string) => translateSysml(src).problems.filter(p => p.severity === 'error').map(p => `${p.line}: ${p.msg}`)
/** A part with one state machine, wrapped in a model that runs it. */
const machine = (attrs: string, states: string) => model(`part def P { ${attrs}\n state s {\n${states}\n} }\npart p : P;`)

describe('SysML v2: from a model to Structured Text', () => {
  it('translates the pump, and the pump works', () => {
    const plc = run(example('pump'))
    const inputs = (o: Record<string, any>) => { for (const [k, v] of Object.entries(o)) set(plc, `GVL_IO.${k}`, v) }
    inputs({ fLevel: 50, bHasFlow: true })
    plc.scan()
    expect(get(plc, 'GVL_IO.bRun')).toBe(false)
    inputs({ bStart: true }); plc.scan(); inputs({ bStart: false })
    expect(get(plc, 'GVL_IO.bRun')).toBe(true)
    for (let i = 0; i < 500; i++) plc.scan()
    expect(get(plc, 'GVL_IO.bRun')).toBe(true)        // with flow it goes on
    inputs({ fLevel: 9.9 }); plc.scan()
    expect(get(plc, 'GVL_IO.bRun')).toBe(false)       // the interlock, in the same scan
    inputs({ fLevel: 15, bStart: true }); plc.scan()
    expect(get(plc, 'GVL_IO.bRun')).toBe(false)       // not enough water to start again
    expect(get(plc, 'PRG_Requirements.bAllMet')).toBe(true)
  })

  it('counts "accept after" from the moment the state is entered', () => {
    const plc = run(example('pump'))
    set(plc, 'GVL_IO.fLevel', 50)
    plc.scan()
    set(plc, 'GVL_IO.bStart', true); plc.scan(); set(plc, 'GVL_IO.bStart', false)
    const entered = plc.timeMs - 10
    while (!get(plc, 'GVL_IO.bAlarm') && plc.timeMs < 9000) plc.scan()
    expect(plc.timeMs - 10 - entered).toBe(3000)
  })

  it('translates the conveyor: ports, signals, an enum, states inside a state, two parts', () => {
    const r = translate(example('conveyor'))
    expect(r.files.map(f => f.name)).toEqual(['E_Lamp', 'E_Belt_Drive', 'E_Gate_Gate', 'GVL_IO', 'FB_Belt', 'FB_Gate', 'FB_Line', 'PRG_Requirements', 'MAIN'])
    expect(r.machines.map(m => [m.label, m.states])).toEqual([['line.belt.drive', ['idle', 'moving.slow', 'moving.quick', 'waiting', 'jammed']], ['line.gate.gate', ['shut', 'opening', 'open']]])
    const plc = start(r)
    const state = () => r.machines[0].states[get(plc, r.machines[0].path)]
    set(plc, 'GVL_IO.bBeltPanelEmergencyStopOk', true)
    set(plc, 'GVL_IO.bBeltPanelStart', true)          // held since before the first scan
    plc.scan(); plc.scan()
    expect(state()).toBe('idle')                      // a signal is the change, not the level
    set(plc, 'GVL_IO.bBeltPanelStart', false); plc.scan()
    set(plc, 'GVL_IO.bBeltPanelStart', true); plc.scan()
    expect(state()).toBe('moving.slow')
    for (let i = 0; i < 200; i++) plc.scan()
    expect([state(), get(plc, 'GVL_IO.bBeltFast')]).toEqual(['moving.quick', true])
    set(plc, 'GVL_IO.bBeltBeam', true); plc.scan()
    expect([state(), get(plc, 'GVL_IO.bBeltFast'), get(plc, 'GVL_IO.bBeltMotor')]).toEqual(['waiting', false, false])
    for (let i = 0; i < 103; i++) plc.scan()          // the gate opens after a second
    expect(state()).toBe('moving.slow')
  })

  it('carries the comments of the model over', () => {
    const r = translate(example('pump'))
    const text = (n: string) => r.files.find(f => f.name === n)!.text
    expect(text('FB_Pump')).toMatch(/^\/\/ Pumps water out of a well, and never runs it dry\.\nFUNCTION_BLOCK FB_Pump/)
    expect(text('GVL_IO')).toContain('bHasFlow AT %I* : BOOL;    // flow switch in the outlet')
    expect(text('PRG_Requirements')).toContain('// noDryRun: The pump shall not run when the well is almost empty.')
  })

  it('makes TwinCAT files that read back as the same program', () => {
    for (const name of ['pump', 'conveyor']) {
      const r = translate(example(name))
      const files = r.files.flatMap(f => exportUnit(f.name, f.text)).map(x => ({ path: x.path, text: x.xml }))
      expect(files.map(f => f.path.replace(/^.*\.|$/g, ''))).toContain('TcPOU')
      const back = importFiles(files)
      expect(back.notes).toEqual([])
      const plc = new Plc(back.files.map(f => ({ name: f.name + '.st', text: f.text })))
      expect(plc.diags.filter(d => d.severity === 'error')).toEqual([])
      expect(plc.scan()).toBe(true)
    }
  })

  it('runs entry, do and exit actions in order, from the outside in and from the inside out', () => {
    const plc = run(machine('in attribute go : Boolean; attribute log : Integer := 0; attribute n : Integer := 0;', `
      entry; then a;
      state a { exit assign log := log * 10 + 1; }
      transition first a accept when go do assign log := log * 10 + 2 then b;
      state b {
        entry assign log := log * 10 + 3;
        do action count { loop { assign n := n + 1; } }
        exit assign log := log * 10 + 7;
        first start then c;
        state c { entry action one { assign log := log * 10 + 4; } do assign log := log * 10 + 5; exit assign log := log * 10 + 6; }
      }
      accept when not go then a;`))
    plc.scan()
    set(plc, 'GVL_IO.bGo', true); plc.scan()
    expect(get(plc, 'MAIN.fbP.nLog')).toBe(12345)
    expect(get(plc, 'MAIN.fbP.nN')).toBe(1)
    plc.scan(); plc.scan()
    expect([get(plc, 'MAIN.fbP.nLog'), get(plc, 'MAIN.fbP.nN')]).toEqual([12345, 3])   // do runs once, a loop in it once per scan
    set(plc, 'GVL_IO.bGo', false); plc.scan()
    expect([get(plc, 'MAIN.fbP.nLog'), get(plc, 'MAIN.fbP.nN')]).toEqual([1234567, 3])
  })

  it('takes one transition per scan: the inner state first, then the order of the model', () => {
    const plc = run(machine('in attribute x : Boolean; out attribute pos : Integer := 0;', `
      entry; then outer;
      state outer { entry; then one; state one; accept when x then two; state two { entry assign pos := 2; } }
      transition first outer accept when x then off;
      state off { entry assign pos := 9; }`))
    plc.scan()
    set(plc, 'GVL_IO.bX', true); plc.scan()
    expect(get(plc, 'GVL_IO.nPos')).toBe(2)
    plc.scan()
    expect(get(plc, 'GVL_IO.nPos')).toBe(9)
  })

  it('inherits, redefines, and gives a part with a body a block of its own', () => {
    const plc = run(model(`
      part def Tank { in attribute level : Real; attribute limit : Real = 80.0; out attribute high : Boolean = level > limit; }
      part def SmallTank :> Tank { :>> limit = 40.0; }
      part line { part a : Tank; part b : SmallTank; part c : Tank { attribute redefines limit = 20.0; } }`))
    for (const t of ['A', 'B', 'C']) set(plc, `GVL_IO.f${t}Level`, 30)
    plc.scan()
    expect(['A', 'B', 'C'].map(t => get(plc, `GVL_IO.b${t}High`))).toEqual([false, false, true])
    for (const t of ['A', 'B', 'C']) set(plc, `GVL_IO.f${t}Level`, 50)
    plc.scan()
    expect(['A', 'B', 'C'].map(t => get(plc, `GVL_IO.b${t}High`))).toEqual([false, true, true])
  })

  it('connects ports, also with a conjugated one', () => {
    const plc = run(model(`
      port def Drive { in attribute run : Boolean; out attribute ready : Boolean; }
      part def Motor { port io : Drive; in attribute power : Boolean; out attribute turning : Boolean = io.run and power; bind io.ready = power; }
      part def Control { port motor : ~Drive; in attribute want : Boolean; attribute go : Boolean = want and motor.ready; bind motor.run = go; }
      part line { part c : Control; part m : Motor; connect c.motor to m.io; }`))
    set(plc, 'GVL_IO.bCWant', true); set(plc, 'GVL_IO.bMPower', true)
    for (let i = 0; i < 4; i++) plc.scan()
    expect(get(plc, 'GVL_IO.bMTurning')).toBe(true)
    set(plc, 'GVL_IO.bCWant', false); plc.scan()
    expect(get(plc, 'GVL_IO.bMTurning')).toBe(false)
  })

  it('calculates as the model says', () => {
    const plc = run(model(`
      attribute twice : Integer = 2;
      part def P {
        in attribute a : Integer; in attribute b : Integer; in attribute len : LengthValue;
        out attribute q : Real = a / b;
        out attribute m : Integer = -a % 5 + twice * 3;
        out attribute safe : Boolean = b != 0 and a / b > 1;
        out attribute big : Integer = if a > b ? a else b;
        out attribute imp : Boolean = a > 0 implies b > 0;
        out attribute long : Boolean = len >= 250 [cm];
        attribute wait : DurationValue = 1.5 [min];
        out attribute prec : Boolean = not (a == 1) or b == 2 and a == 7;
      }
      part p : P;`))
    const values = (a: number, b: number, len: number) => { set(plc, 'GVL_IO.nA', a); set(plc, 'GVL_IO.nB', b); set(plc, 'GVL_IO.fLen', len) }
    values(7, 2, 2.5)
    expect(plc.scan()).toBe(true)
    expect(['fQ', 'nM', 'bSafe', 'nBig', 'bImp', 'bLong', 'bPrec'].map(v => get(plc, 'GVL_IO.' + v))).toEqual([3.5, 4, true, 7, true, true, true])
    values(1, 1, 2.4)
    plc.scan()
    expect(['bSafe', 'bImp', 'bLong', 'bPrec'].map(v => get(plc, 'GVL_IO.' + v))).toEqual([false, true, false, false])
    // "and" does not look at the division when b is 0
    expect(translate(model('part def P { in attribute a : Integer; in attribute b : Integer; out attribute s : Boolean = b != 0 and a / b > 1; } part p : P;')).files.find(f => f.name === 'FB_P')!.text).toContain('AND_THEN')
  })

  it('keeps the do loop of a state going while a transition inside it is taken', () => {
    const plc = run(machine('in attribute x : Boolean; out attribute n : Integer := 0;', `
      entry; then on;
      state on { entry; then a; do action { loop { assign n := n + 1; } } state a; accept when x then b; state b; accept when not x then a; }`))
    for (let i = 1; i < 9; i++) { set(plc, 'GVL_IO.bX', i % 2 === 0); plc.scan(); expect(get(plc, 'GVL_IO.nN')).toBe(i) }
  })

  it('does not divide where the model guards against it', () => {
    expect(errors(model('part def P {\n in attribute a : Integer; out attribute q : Real = if a != 0 ? 1 / a else 0.0;\n}\npart p : P;'))[0]).toMatch(/^3: This divides inside "if/)
  })

  it('reads the two ways to write a transition, and a state machine without a part', () => {
    const long = `state def Lamp { first start then off; state off; transition t1 first off accept On then on; state on; transition t2 first on accept Off then off; }`
    const short = `state def Lamp { entry; then off; state off; accept On then on; state on; accept Off then off; }`
    const text = (s: string) => translate(model(`item def On; item def Off; ${s}`)).files.map(f => f.text.replace(/ {4}\/\/ t\d$/gm, '')).join('\n')
    expect(text(long)).toBe(text(short))
    expect(text(short)).toContain('IF fbOn.Q THEN')
    expect(translate(model('state lamp { entry; then off; state off; }')).problems.map(p => p.msg)).toEqual(['The state machine lamp belongs to no part, so FirstScan runs it in one of its own'])
  })
})

describe('SysML v2: what is not supported is said, with the line', () => {
  it.each([
    ['part def P {\n attribute x : Real;\n state s parallel { state a; }\n}', '4: "parallel" is not supported'],
    ['part def P {\n perform action a;\n}', '3: "perform" is not supported'],
    ['part def P;\npart p : P[4];', '3: "multiplicity [ ]" is not supported'],
    ['calc def Area { in r : Real; }', '2: "calc def" is not supported'],
    ['part def P {\n attribute x : Real = 1.0;\n state s { entry; then a; state a { entry assign x := 2.0; } }\n}\npart p : P;', '4: "x" always equals what its declaration says'],
    ['part def P {\n in attribute x : Boolean;\n state s { entry; then a; state a { entry assign x := true; } }\n}\npart p : P;', '4: "x" is an input, so it cannot be assigned'],
    ['part def P {\n state s { entry; then a; state a; accept at noon then a; }\n}', '3: "accept at" is not supported'],
    ['part def P {\n state s { state a; state b; }\n}\npart p : P;', '3: Which state of "s" comes first? Add: entry; then a;'],
    ['part def P {\n state s { entry; then a; state a; accept when true then c; }\n}\npart p : P;', '3: There is no state called "c" here'],
    ['part def P {\n out attribute x : Boolean = 5;\n}\npart p : P;', '3: "x" is Boolean, and this is a whole number'],
    ['part def P {\n attribute t : DurationValue = 5;\n}\npart p : P;', '3: "t" is a duration, and this is a whole number. Write the unit, for example 5 [s]'],
    ['part def P {\n in attribute l : LengthValue; out attribute x : Boolean = l > 5;\n}\npart p : P;', '3: The other side is a number in m. Write the unit, for example 2 [m]'],
    ['part def P {\n in attribute l : LengthValue; out attribute x : Boolean = l > 5 [kg];\n}\npart p : P;', '3: The other side is a number in m, and this is a number in kg'],
    ['part def P {\n attribute a : Integer = b; attribute b : Integer = a;\n}\npart p : P;', '3: "a" is calculated from itself'],
    ['part def P { part q : P; }\npart p : P;', '2: The part P contains itself'],
    ['part def P {\n in attribute state : Boolean;\n}', "3: \"state\" is a word of the language, so it cannot be the name of the attribute as it is. Write it in quotes: 'state'"],
    ['part def P {\n in attribute x : Boolean\n}', '4: Expected "{" or ";" after "x", found "}"'],
    ['part def P { in attribute x : Boolean; out attribute y : Boolean; }\npart l { part a : P; part b : P; bind a.x = b.x; }', '3: "a.x" and "b.x" both wait for a value'],
    ['part def P { out attribute y : Boolean; }\npart p : P;\nrequirement r { subject s : P; require constraint { s.z } }\nsatisfy r by p;', '4: There is no attribute called "z" in P'],
    ['part def P { out attribute y : Boolean; } part def Q;\npart p : Q;\nrequirement r { subject s : P; require constraint { s.y } }\nsatisfy r by p;', '5: r is about a P, and "p" is a Q'],
  ])('%s', (src, want) => {
    expect(errors(model(src)).join('\n')).toContain(want)
    expect(translateSysml(model(src)).files).toEqual([])
  })

  it('names what is written down but plays no part', () => {
    const notes = translate(model('part def P { out attribute y : Boolean := false; action idle { assign y := true; } }\npart def Unused { state s { entry; then a; state a; } }\nstate def Loose { entry; then a; state a; }\npart p : P;')).problems.map(p => `${p.line}: ${p.msg}`)
    expect(notes).toEqual(['2: The action idle is not used by any part that runs, so it is not translated', '3: The part def Unused is not used by any part that runs, so it is not translated', '4: The state def Loose is not used by any part that runs, so it is not translated'])
  })

  it('checks a constraint that is asserted outside the parts', () => {
    const r = checkModel(translate(model('part def P { in attribute x : Boolean; out attribute y : Boolean = x; }\npart p : P; part q : P;\nassert constraint never { not (p.y and q.y) }')))
    expect(r.broken.map(b => [b.name, b.scans, b.trace[0].inputs])).toEqual([['never', 1, ['p.x = TRUE', 'q.x = TRUE']]])
  })

  it('names the package that a name has to be imported from', () => {
    expect(errors('package M { part def P { attribute x : Boolean; } part p : P; }')).toEqual(['1: "Boolean" is in the library package ScalarValues. Add: private import ScalarValues::*;'])
    expect(errors('package A { part def P; }\npackage B { part p : P; }')).toEqual(['2: "P" is in the package A, which is not imported here. Add: private import A::*;'])
    expect(translateSysml('package A { part def P; }\npackage B { private import A::*; part p : P; }').ok).toBe(true)
  })

  it('shows every problem at once, and says what is not checked', () => {
    expect(errors(model('part def P {\n attribute x : Nope;\n perform y;\n}\ncalc def Z;\npart p : P;')).map(e => e[0])).toEqual(['4', '6'])
    const notes = translate(model('part def P { out attribute y : Boolean := false; }\npart p : P;\nrequirement r { subject s : P; require constraint { not s.y } }\nrequirement w { doc /* words only */ subject s : P; }\nsatisfy w by p;')).problems.map(p => p.msg)
    expect(notes).toEqual(['Nothing in the model says which part satisfies the requirement r, so it is not checked. Add: satisfy r by part;', 'The requirement w has only words, no "require constraint", so there is nothing to check'])
  })
})

describe('SysML v2: checking the requirements', () => {
  it('reports a broken requirement while the program runs, with its name and the time', () => {
    const plc = run(example('pump-broken'))
    set(plc, 'GVL_IO.fLevel', 5)
    for (let i = 0; i < 10; i++) plc.scan()
    set(plc, 'GVL_IO.bStart', true); plc.scan()
    expect(plc.log).toEqual([{ cycle: 10, timeMs: 100, level: 'error', msg: 'Requirement broken: noDryRun. The pump shall not run when the well is almost empty.' }])
    expect([get(plc, 'PRG_Requirements.bNoDryRun'), get(plc, 'PRG_Requirements.bAllMet')]).toEqual([false, false])
  })

  it('visits every state of the pump and finds nothing', () => {
    const r = checkModel(translate(example('pump')))
    expect(r).toMatchObject({ closed: true, combinations: 80, stepMs: 100, broken: [], unreached: [] })
    // stopped, fault, not started yet, and running for 0.1 s to 3 s, or for longer than that
    expect(r.states).toBe(34)
    expect(r.scans).toBe(34 * 80)
    const words = describeCheck(r)
    expect(words.ok).toBe(true)
    expect(words.covered[0]).toBe('Every state the program can reach was visited: 34 states. From each, one scan with each of the 80 combinations of the inputs below was tried (2,720 scans), with 100 ms between scans.')
    expect(words.covered.join('\n')).toContain('pump.level: 9.0, 10.0, 15.0, 20.0, 22.0 (at, between and beyond the limits')
    expect(words.covered[words.covered.length - 1]).toMatch(/simulator.*nothing about the wiring/)
  })

  it('finds the shortest way to break the broken pump', () => {
    const m = translate(example('pump-broken'))
    const r = checkModel(m)
    expect(r.closed).toBe(true)
    expect(r.held.map(h => h.name)).toEqual(['stopWins', 'alarmMeansStopped'])
    expect(r.broken).toHaveLength(1)
    expect(r.broken[0]).toMatchObject({ name: 'noDryRun', scans: 2 })
    expect(r.broken[0].trace[1]).toEqual({ from: 2, to: 2, timeMs: 100, inputs: ['pump.start = TRUE'], changes: ['pump.control: stopped → running', 'pump.run: FALSE → TRUE'] })
    expect(describeCheck(r).ok).toBe(false)
  })

  it('finds what takes a timer to happen, after exactly that time', () => {
    const src = example('pump').replace('part pump : Pump;', 'part pump : Pump;\n requirement never { subject pump : Pump; require constraint { not pump.alarm } }\n satisfy never by pump;')
    const r = checkModel(translate(src))
    // one scan to set up, one to start, and 3 s at 100 ms
    expect(r.broken.map(b => [b.name, b.scans])).toEqual([['never', 32]])
    expect(r.broken[0].trace.find(t => t.to > t.from)).toMatchObject({ inputs: [], changes: [], to: 31 })
    expect(checkModel(translate(src), { stepMs: 10 }).broken[0].scans).toBe(302)
  })

  it('agrees with trying every sequence from a cold start', () => {
    // a lock that opens on the right three inputs in a row: compared with plain brute force
    const m = translate(machine('in attribute a : Boolean; in attribute b : Boolean; out attribute open : Boolean := false; assert constraint shut { not open }', `
      entry; then s0; state s0; accept when a and not b then s1; state s1; accept when a and b then s2; accept when not a then s0;
      state s2; accept when b and not a then s3; accept when not b then s0; state s3 { entry assign open := true; }`))
    const combos = [[false, false], [true, false], [false, true], [true, true]]
    let shortest = 0
    for (let n = 1; !shortest && n < 7; n++) for (let k = 0; k < 4 ** n && !shortest; k++) {
      const plc = start(m)
      for (let i = 0, x = k; i < n; i++, x = Math.floor(x / 4)) { set(plc, 'GVL_IO.bA', combos[x % 4][0]); set(plc, 'GVL_IO.bB', combos[x % 4][1]); plc.scan() }
      if (get(plc, 'GVL_IO.bOpen')) shortest = n
    }
    expect(shortest).toBe(4)
    expect(checkModel(m).broken[0].scans).toBe(shortest)
  })

  it('is not contradicted by long random runs', () => {
    for (const name of ['pump', 'conveyor']) {
      const m = translate(example(name)), r = checkModel(m)
      expect([r.closed, r.broken.length]).toEqual([true, 0])
      const plc = start(m, r.stepMs)
      let seed = 12345
      const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
      for (let i = 0; i < 20000; i++) {
        for (const x of m.inputs) if (rnd(12) === 0) set(plc, x.path, x.values[rnd(x.values.length)].v)
        plc.scan()
      }
      expect(get(plc, 'PRG_Requirements.bAllMet')).toBe(true)
    }
  })

  it('says so when it could not visit everything', () => {
    const src = machine('in attribute up : Boolean; attribute n : Integer := 0; assert constraint small { n < 1000 }', 'entry; then a; state a { do action { loop { if up { assign n := n + 1; } } } }')
    const r = checkModel(translate(src), { maxDepth: 5 })
    expect(r).toMatchObject({ closed: false, depth: 5, broken: [] })
    const words = describeCheck(r)
    expect(words.found).toEqual(['NOT BROKEN SO FAR   small'])
    expect(words.covered[0]).toBe('Not every state was visited: the check stopped because it was told to stop after 5 scans. Every sequence of up to 5 scans (50 ms of PLC time) of the inputs below was tried from a cold start. Longer ones were not.')
    // left alone it gets there: one scan to start, then one up per scan
    expect(checkModel(translate(src)).broken[0]?.scans).toBe(1000)
  })

  it('says which inputs were only sampled', () => {
    const r = checkModel(translate(model('part def P { in attribute x : Real; out attribute y : Boolean = x * x > 4.0; assert constraint c { x * x >= 0.0 } }\npart p : P;')))
    expect(r.inputs[0].complete).toBe(false)
    expect(describeCheck(r).covered.join('\n')).toMatch(/p\.x: 0\.0 ONLY: the model calculates with it[\s\S]*not every value the inputs marked ONLY can have/)
  })

  it('tries whole numbers on both sides of a limit that is not one, and never less than the type allows', () => {
    const values = (type: string, cond: string) => translate(model(`part def P { in attribute x : ${type}; out attribute y : Boolean = ${cond}; } part p : P;`)).inputs[0].values.map(v => v.v)
    expect(values('Integer', 'x > 2.5')).toEqual([2, 3])
    expect(values('Integer', 'x > 3 and x < 9')).toEqual([2, 3, 4, 8, 9, 10])
    expect(values('Natural', 'x > 0')).toEqual([0, 1])
    expect(values('Natural', 'x > -5')).toEqual([0])
    expect(values('DurationValue', 'x > 2 [s]')).toEqual([1999, 2000, 2001])
  })

  it('refuses more combinations than it can try', () => {
    const r = checkModel(translate(model(`part def P { ${Array.from({ length: 17 }, (_, i) => `in attribute x${i} : Boolean;`).join(' ')} assert constraint c { x0 or not x0 } } part p : P;`)))
    expect(describeCheck(r)).toMatchObject({ ok: false, found: [], covered: ['Nothing was checked: the inputs have 131,072 combinations, more than the 65,536 this check can handle.', expect.any(String)] })
  })

  it('names states that can never be reached', () => {
    const r = checkModel(translate(machine('in attribute x : Boolean;', 'entry; then a; state a; accept when x and not x then b; state b;')))
    expect(r.unreached).toEqual(['p.s: b'])
  })

  it('picks a scan time that fits every duration', () => {
    expect(defaultStep([])).toBe(10)
    expect(defaultStep([3000])).toBe(100)
    expect(defaultStep([2000, 250])).toBe(50)
    expect(defaultStep([70, 30])).toBe(10)
  })
})

describe('firstscan sysml', () => {
  const call = (...argv: string[]) => { const lines: string[] = []; const code = sysml(argv, { log: s => lines.push(s), color: false }); return { code, text: lines.join('\n') } }
  const file = (n: string) => join(__dirname, '../examples/sysml', n + '.sysml')

  it('checks a model, and tells good from bad by the exit code', () => {
    expect(call(file('pump'), '--check')).toMatchObject({ code: 0, text: expect.stringContaining('HOLDS   noDryRun') })
    const bad = call(file('pump-broken'), '--check')
    expect(bad.code).toBe(1)
    expect(bad.text).toContain('scan 2         at 100 ms    set pump.start = TRUE  =>  pump.control: stopped → running, pump.run: FALSE → TRUE')
  })

  it('writes TwinCAT files that firstscan check accepts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'firstscan-sysml-'))
    expect(call(file('conveyor'), '--out', dir).code).toBe(0)
    const lines: string[] = []
    expect(cli(['check', dir], { log: s => lines.push(s), color: false })).toBe(0)
    expect(lines.join('\n')).toContain('9 files, 0 errors, 0 warnings')
  })

  it('names file, line and column of an error', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'firstscan-sysml-')), 'm.sysml')
    writeFileSync(f, 'package M {\n  calc def Z;\n}\n')
    expect(call(f)).toEqual({ code: 1, text: `${f}:2:3: error: "calc def" is not supported\n1 error, so nothing was translated` })
    expect(call(f + 'x').code).toBe(2)
    expect(call(file('pump'), '--step', 'fast').code).toBe(2)
  })
})
