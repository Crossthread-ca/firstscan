import { describe, expect, it } from 'vitest'
import { Plc } from '../src/engine/plc'
import { formatValue } from '../src/engine/types'

/** Compile one or more files and run n cycles. */
function run(src: string | Record<string, string>, cycles = 1, cycleMs = 10) {
  const files = typeof src === 'string' ? [{ name: 'MAIN.st', text: src }] : Object.entries(src).map(([name, text]) => ({ name, text }))
  const plc = new Plc(files, { cycleMs })
  if (plc.ok) for (let i = 0; i < cycles; i++) if (!plc.scan()) break
  return plc
}
const errors = (plc: Plc) => plc.diags.filter(d => d.severity === 'error').map(d => d.msg)
const warnings = (plc: Plc) => plc.diags.filter(d => d.severity === 'warning').map(d => d.msg)
const v = (plc: Plc, path: string) => {
  const s = plc.lookup(path)
  if (!s) throw new Error(`no symbol ${path}`)
  return s.get()
}
/** Wrap statements in PROGRAM MAIN with the given declarations. */
const prog = (decl: string, body: string) => `PROGRAM MAIN\nVAR\n${decl}\nEND_VAR\n${body}\nEND_PROGRAM\n`
/** Run and expect no errors and no fault. */
function good(src: string | Record<string, string>, cycles = 1) {
  const plc = run(src, cycles)
  expect(errors(plc)).toEqual([])
  expect(plc.fault).toBeNull()
  return plc
}

describe('basics', () => {
  it('counts once per cycle', () => {
    const plc = good(prog('n : INT;', 'n := n + 1;'), 25)
    expect(v(plc, 'MAIN.n')).toBe(25)
    expect(plc.cycle).toBe(25)
    expect(plc.timeMs).toBe(250)
  })

  it('accepts a program without PROGRAM header or END_PROGRAM', () => {
    const plc = good('VAR\n  x : INT := 5;\nEND_VAR\nx := x * 2;', 2)
    expect(v(plc, 'MAIN.x')).toBe(20)
  })

  it('is case-insensitive', () => {
    const plc = good('program main\nvar\n  MyVar : int;\nend_var\nMYVAR := myvar + 2;\nIf myVar > 0 Then myVar := MyVar + 1; End_If\nend_program', 1)
    expect(v(plc, 'MAIN.MyVar')).toBe(3)
  })

  it('runs IF / ELSIF / ELSE', () => {
    const plc = good(prog('n : INT; r : INT;', 'n := n + 1;\nIF n < 2 THEN r := 1; ELSIF n < 4 THEN r := 2; ELSE r := 3; END_IF'), 3)
    expect(v(plc, 'MAIN.r')).toBe(2)
    plc.scan()
    expect(v(plc, 'MAIN.r')).toBe(3)
  })

  it('runs CASE with lists, ranges, enums and ELSE', () => {
    const src = `
TYPE E_Mode : (Off, Manual, Auto); END_TYPE
PROGRAM MAIN
VAR
  n : INT; a : INT; e : E_Mode := E_Mode.Auto; b : INT;
END_VAR
n := n + 1;
CASE n OF
  1: a := 10;
  2, 3: a := 20;
  4..6: a := 30;
ELSE
  a := 99;
END_CASE
CASE e OF
  E_Mode.Off: b := 1;
  Manual: b := 2;
  E_Mode.Auto: b := 3;
END_CASE
END_PROGRAM`
    const plc = good(src, 1)
    expect(v(plc, 'MAIN.a')).toBe(10)
    plc.scan(); expect(v(plc, 'MAIN.a')).toBe(20)
    plc.scan(); expect(v(plc, 'MAIN.a')).toBe(20)
    plc.scan(); expect(v(plc, 'MAIN.a')).toBe(30)
    plc.scan(); plc.scan(); plc.scan()
    expect(v(plc, 'MAIN.a')).toBe(99)
    expect(v(plc, 'MAIN.b')).toBe(3)
  })

  it('runs FOR with BY, EXIT and CONTINUE, and leaves the counter one past the end', () => {
    const plc = good(prog('i : INT; sum : INT; down : INT; ex : INT; co : INT;', `
FOR i := 1 TO 10 DO sum := sum + i; END_FOR
FOR i := 10 TO 2 BY -2 DO down := down + i; END_FOR
FOR i := 1 TO 100 DO IF i > 5 THEN EXIT; END_IF ex := ex + 1; END_FOR
FOR i := 1 TO 10 DO IF i MOD 2 = 0 THEN CONTINUE; END_IF co := co + 1; END_FOR`))
    expect(v(plc, 'MAIN.sum')).toBe(55)
    expect(v(plc, 'MAIN.down')).toBe(30)
    expect(v(plc, 'MAIN.ex')).toBe(5)
    expect(v(plc, 'MAIN.co')).toBe(5)
    expect(v(plc, 'MAIN.i')).toBe(11)
  })

  it('runs WHILE and REPEAT', () => {
    const plc = good(prog('a : INT; b : INT;', 'WHILE a < 7 DO a := a + 1; END_WHILE\nREPEAT b := b + 3; UNTIL b >= 10 END_REPEAT'))
    expect(v(plc, 'MAIN.a')).toBe(7)
    expect(v(plc, 'MAIN.b')).toBe(12)
  })

  it('supports S= and R= and chained assignment', () => {
    const plc = good(prog('a, b, c : BOOL; x, y : INT;', 'a S= TRUE; b S= FALSE; c := TRUE; c R= a; x := y := 7;'))
    expect(v(plc, 'MAIN.a')).toBe(true)
    expect(v(plc, 'MAIN.b')).toBe(false)
    expect(v(plc, 'MAIN.c')).toBe(false)
    expect(v(plc, 'MAIN.x')).toBe(7)
  })

  it('RETURN leaves the program for this cycle', () => {
    const plc = good(prog('a : INT; b : INT;', 'a := a + 1; IF a > 1 THEN RETURN; END_IF b := b + 1;'), 5)
    expect(v(plc, 'MAIN.a')).toBe(5)
    expect(v(plc, 'MAIN.b')).toBe(1)
  })
})

describe('numbers', () => {
  it('wraps integers at the width of the variable', () => {
    const plc = good(prog('i : INT := 32767; u : USINT := 255; s : SINT := -128; d : DINT := 2147483647; w : WORD := 65535; ud : UDINT := 4294967295;',
      'i := i + 1; u := u + 1; s := s - 1; d := d + 1; w := w + 1; ud := ud + 1;'))
    expect(v(plc, 'MAIN.i')).toBe(-32768)
    expect(v(plc, 'MAIN.u')).toBe(0)
    expect(v(plc, 'MAIN.s')).toBe(127)
    expect(v(plc, 'MAIN.d')).toBe(-2147483648)
    expect(v(plc, 'MAIN.w')).toBe(0)
    expect(v(plc, 'MAIN.ud')).toBe(0)
  })

  it('divides whole numbers by cutting off, and MOD keeps the sign of the left side', () => {
    const plc = good(prog('a, b, c, d : INT; r : REAL;', 'a := 7 / 2; b := -7 / 2; c := 7 MOD 3; d := -7 MOD 3; r := 7 / 2;'))
    expect(v(plc, 'MAIN.a')).toBe(3)
    expect(v(plc, 'MAIN.b')).toBe(-3)
    expect(v(plc, 'MAIN.c')).toBe(1)
    expect(v(plc, 'MAIN.d')).toBe(-1)
    expect(v(plc, 'MAIN.r')).toBe(3) // integer division happens first, as in TwinCAT
  })

  it('keeps REAL at single precision and LREAL at double', () => {
    const plc = good(prog('r : REAL; l : LREAL;', 'r := 0.1; l := 0.1; r := r + 0.2; l := l + 0.2;'))
    expect(v(plc, 'MAIN.r')).toBe(Math.fround(Math.fround(0.1) + Math.fround(0.2)))
    expect(v(plc, 'MAIN.l')).toBe(0.1 + 0.2)
    expect(formatValue(plc.lookup('MAIN.r')!.type, v(plc, 'MAIN.r'))).toBe('0.3')
  })

  it('mixes integers and reals', () => {
    const plc = good(prog('n : INT := 3; r : REAL; l : LREAL;', 'r := n * 1.5; l := n / 2.0; '))
    expect(v(plc, 'MAIN.r')).toBe(4.5)
    expect(v(plc, 'MAIN.l')).toBe(1.5)
  })

  it('handles based and typed literals', () => {
    const plc = good(prog('a : WORD; b : BYTE; c : INT; d : DINT; e : UINT;', 'a := 16#FFFF; b := 2#1010_0101; c := INT#-5; d := 1_000_000; e := 8#17;'))
    expect(v(plc, 'MAIN.a')).toBe(65535)
    expect(v(plc, 'MAIN.b')).toBe(165)
    expect(v(plc, 'MAIN.c')).toBe(-5)
    expect(v(plc, 'MAIN.d')).toBe(1000000)
    expect(v(plc, 'MAIN.e')).toBe(15)
  })

  it('does bitwise logic, shifts and bit access', () => {
    const plc = good(prog('w : WORD := 16#00F0; a, b, c, d, e : WORD; bit4, bit0 : BOOL; n : BYTE;', `
a := w AND 16#0030; b := w OR 16#000F; c := w XOR 16#00FF; d := NOT w; e := SHL(w, 4);
bit4 := w.4; bit0 := w.0;
n.0 := TRUE; n.7 := TRUE; n.0 := FALSE; n.1 := TRUE;`))
    expect(v(plc, 'MAIN.a')).toBe(0x30)
    expect(v(plc, 'MAIN.b')).toBe(0xff)
    expect(v(plc, 'MAIN.c')).toBe(0x0f)
    expect(v(plc, 'MAIN.d')).toBe(0xff0f)
    expect(v(plc, 'MAIN.e')).toBe(0x0f00)
    expect(v(plc, 'MAIN.bit4')).toBe(true)
    expect(v(plc, 'MAIN.bit0')).toBe(false)
    expect(v(plc, 'MAIN.n')).toBe(0x82)
  })

  it('rotates within the width of the type', () => {
    const plc = good(prog('b : BYTE := 2#1000_0001; l, r : BYTE; s : BYTE;', 'l := ROL(b, 1); r := ROR(b, 1); s := SHR(b, 1);'))
    expect(v(plc, 'MAIN.l')).toBe(0b00000011)
    expect(v(plc, 'MAIN.r')).toBe(0b11000000)
    expect(v(plc, 'MAIN.s')).toBe(0b01000000)
  })

  it('has the standard maths and selection functions', () => {
    const plc = good(prog('a : INT; b : REAL; c : LREAL; d : INT; e : INT; f : INT; g : DINT; h : LREAL; k : INT;', `
a := ABS(-5); b := SQRT(16.0); c := EXPT(2, 10); d := MIN(4, 9, 2); e := MAX(4, 9, 2);
f := LIMIT(0, 150, 100); g := TRUNC(3.99); h := SIN(0.0) + COS(0.0); k := SEL(TRUE, 1, 2) + MUX(2, 10, 20, 30);`))
    expect(v(plc, 'MAIN.a')).toBe(5)
    expect(v(plc, 'MAIN.b')).toBe(4)
    expect(v(plc, 'MAIN.c')).toBe(1024)
    expect(v(plc, 'MAIN.d')).toBe(2)
    expect(v(plc, 'MAIN.e')).toBe(9)
    expect(v(plc, 'MAIN.f')).toBe(100)
    expect(v(plc, 'MAIN.g')).toBe(3)
    expect(v(plc, 'MAIN.h')).toBe(1)
    expect(v(plc, 'MAIN.k')).toBe(32)
  })

  it('converts between types the TwinCAT way', () => {
    const plc = good(prog('a : INT; b : INT; c : INT; d : REAL; e : BOOL; f : INT; g : DINT; s1, s2, s3, s4 : STRING; t : TIME; n : UDINT; u : USINT;', `
a := REAL_TO_INT(2.5); b := REAL_TO_INT(-2.5); c := REAL_TO_INT(2.4); d := INT_TO_REAL(7);
e := INT_TO_BOOL(5); f := BOOL_TO_INT(TRUE); g := STRING_TO_DINT('1234');
s1 := INT_TO_STRING(-42); s2 := REAL_TO_STRING(1.5); s3 := BOOL_TO_STRING(TRUE); s4 := TIME_TO_STRING(T#1S500MS);
t := UDINT_TO_TIME(2500); n := TIME_TO_UDINT(T#3S); u := TO_USINT(300);`))
    expect(v(plc, 'MAIN.a')).toBe(3)
    expect(v(plc, 'MAIN.b')).toBe(-3)
    expect(v(plc, 'MAIN.c')).toBe(2)
    expect(v(plc, 'MAIN.d')).toBe(7)
    expect(v(plc, 'MAIN.e')).toBe(true)
    expect(v(plc, 'MAIN.f')).toBe(1)
    expect(v(plc, 'MAIN.g')).toBe(1234)
    expect(v(plc, 'MAIN.s1')).toBe('-42')
    expect(v(plc, 'MAIN.s2')).toBe('1.5')
    expect(v(plc, 'MAIN.s3')).toBe('TRUE')
    expect(v(plc, 'MAIN.s4')).toBe('T#1s500ms')
    expect(v(plc, 'MAIN.t')).toBe(2500)
    expect(v(plc, 'MAIN.n')).toBe(3000)
    expect(v(plc, 'MAIN.u')).toBe(44)
  })

  it('does time arithmetic', () => {
    const plc = good(prog('a, b, c : TIME; ok : BOOL;', 'a := T#1S + T#500MS; b := a * 2; c := T#1M / 4; ok := a > T#1S AND c = T#15S;'))
    expect(v(plc, 'MAIN.a')).toBe(1500)
    expect(v(plc, 'MAIN.b')).toBe(3000)
    expect(v(plc, 'MAIN.c')).toBe(15000)
    expect(v(plc, 'MAIN.ok')).toBe(true)
  })
})

describe('compile errors read like help', () => {
  const firstError = (src: string) => errors(run(src))[0] ?? ''

  it('unknown name with a suggestion', () => {
    expect(firstError(prog('bStart : BOOL;', 'bStrat := TRUE;'))).toMatch(/Unknown name "bStrat".*Did you mean bStart/)
  })
  it('unknown type with a suggestion', () => {
    expect(firstError(prog('x : INTT;', ''))).toMatch(/Unknown type "INTT".*INT/)
  })
  it('real to int needs a conversion', () => {
    expect(firstError(prog('n : INT; r : REAL;', 'n := r;'))).toMatch(/Cannot convert REAL to INT.*REAL_TO_INT/)
  })
  it('number to bool', () => {
    expect(firstError(prog('b : BOOL;', 'b := 1;'))).toMatch(/Use TRUE or FALSE/)
  })
  it('= instead of :=', () => {
    expect(firstError(prog('n : INT;', 'n = 5;'))).toMatch(/Use := to assign/)
  })
  it('missing semicolon', () => {
    expect(firstError(prog('n : INT;', 'n := 5\nn := 6;'))).toMatch(/Missing ";"/)
  })
  it('missing END_IF', () => {
    expect(firstError(prog('n : INT;', 'IF n > 0 THEN n := 1;'))).toMatch(/IF is missing its END_IF/)
  })
  it('IF needs a BOOL', () => {
    expect(firstError(prog('n : INT;', 'IF n THEN n := 1; END_IF'))).toMatch(/IF needs a BOOL condition/)
  })
  it('literal out of range', () => {
    expect(firstError(prog('n : SINT;', 'n := 300;'))).toMatch(/300 does not fit in SINT/)
    // one that fits the unsigned type of the same size is a warning, as in TwinCAT, and wraps
    const plc = run(prog('n : SINT; step : INT;', 'n := 200; step := 37000;'))
    expect(errors(plc)).toEqual([])
    expect(warnings(plc)).toEqual(['200 is stored in SINT, which goes up to 127: it becomes -56', '37000 is stored in INT, which goes up to 32767: it becomes -28536'])
  })
  it('number to TIME', () => {
    expect(firstError(prog('t : TIME;', 't := 100;'))).toMatch(/T#100ms/)
  })
  it('writing a constant', () => {
    expect(firstError(prog('n : INT;', 'PI := 3.0;'))).toMatch(/CONSTANT/)
  })
  it('string concatenation with +', () => {
    expect(firstError(prog('s : STRING;', "s := 'a' + 'b';"))).toMatch(/CONCAT/)
  })
  it('calling a function block type instead of an instance', () => {
    expect(firstError(prog('b : BOOL;', 'TON(IN := b);'))).toMatch(/Declare an instance/)
  })
  it('positional arguments on a function block', () => {
    expect(firstError(prog('t : TON; b : BOOL;', 't(b, T#1S);'))).toMatch(/Name the inputs/)
  })
  it('unknown input name', () => {
    expect(firstError(prog('t : TON; b : BOOL;', 't(INN := b);'))).toMatch(/TON has no input or output "inn".*Did you mean IN/)
  })
  it('writing an output from outside', () => {
    expect(firstError(prog('t : TON;', 't.Q := TRUE;'))).toMatch(/output of TON/)
  })
  it('constant array index out of range', () => {
    expect(firstError(prog('a : ARRAY[1..3] OF INT;', 'a[4] := 1;'))).toMatch(/Index 4 is outside a, which goes from 1 to 3/)
  })
  it('warns about narrowing but still runs', () => {
    const plc = run(prog('d : DINT := 70000; n : INT;', 'n := d;'))
    expect(errors(plc)).toEqual([])
    expect(warnings(plc)[0]).toMatch(/DINT is stored in INT/)
    expect(v(plc, 'MAIN.n')).toBe(4464)
  })
  it('code after END_PROGRAM gets a pointed message', () => {
    const msgs = errors(run(prog('n : INT;', 'n := 1;') + 'n := 2;\nn := 3;\n'))
    expect(msgs).toHaveLength(1)
    expect(msgs[0]).toMatch(/comes after END_PROGRAM.*above END_PROGRAM of MAIN/)
  })
  it('reports several errors at once, each on its own line', () => {
    const plc = run(prog('n : INT;', 'a := 1;\nb := 2;\nn := c;'))
    expect(errors(plc).length).toBe(3)
    expect(plc.diags.map(d => d.line)).toEqual([5, 6, 7])
  })
})

describe('runtime faults stop the PLC with a useful message', () => {
  it('division by zero', () => {
    const plc = run(prog('a : INT := 10; b : INT; c : INT;', 'c := a / b;'))
    expect(plc.fault?.msg).toMatch(/Division by zero/)
    expect(plc.fault?.line).toBe(5)
    expect(plc.scan()).toBe(false)
  })
  it('array index out of range', () => {
    const plc = run(prog('a : ARRAY[0..4] OF INT; i : INT;', 'i := i + 1;\na[i] := i;'), 10)
    expect(plc.fault?.msg).toMatch(/Index 5 is outside a, which goes from 0 to 4/)
    expect(plc.cycle).toBe(4)
  })
  it('endless WHILE', () => {
    const plc = run(prog('b : BOOL := TRUE; n : DINT;', 'WHILE b DO n := n + 1; END_WHILE'))
    expect(plc.fault?.msg).toMatch(/WHILE loop never ends/)
  })
  it('the classic FOR over a full BYTE', () => {
    const plc = run(prog('i : BYTE; n : DINT;', 'FOR i := 0 TO 255 DO n := n + 1; END_FOR'))
    expect(plc.fault?.msg).toMatch(/i is BYTE and cannot go above 255/)
  })
  it('null pointer', () => {
    const plc = run(prog('p : POINTER TO INT; n : INT;', 'n := p^;'))
    expect(plc.fault?.msg).toMatch(/null pointer/)
  })
  it('endless recursion', () => {
    const plc = run('FUNCTION F : INT\nVAR_INPUT n : INT; END_VAR\nF := F(n + 1);\nEND_FUNCTION\n' + prog('x : INT;', 'x := F(1);'))
    expect(plc.fault?.msg).toMatch(/calls itself/)
  })
  it('can be reset after a fault', () => {
    const plc = run(prog('a : INT := 10; b : INT; c : INT; n : INT;', 'n := n + 1; IF n > 3 THEN c := a / b; END_IF'), 10)
    expect(plc.fault).not.toBeNull()
    plc.reset()
    expect(plc.fault).toBeNull()
    expect(plc.scan()).toBe(true)
    expect(v(plc, 'MAIN.n')).toBe(1)
  })
})

describe('standard function blocks', () => {
  it('TON switches on after PT and resets when IN drops', () => {
    const plc = good(prog('t : TON; go : BOOL := TRUE; q : BOOL; et : TIME;', 't(IN := go, PT := T#100MS, Q => q, ET => et);'), 10)
    expect(v(plc, 'MAIN.q')).toBe(false)     // t = 90 ms
    expect(v(plc, 'MAIN.et')).toBe(90)
    plc.scan()                                // t = 100 ms
    expect(v(plc, 'MAIN.q')).toBe(true)
    expect(v(plc, 'MAIN.et')).toBe(100)
    plc.lookup('MAIN.go')!.set!(false)
    plc.scan()
    expect(v(plc, 'MAIN.q')).toBe(false)
    expect(v(plc, 'MAIN.et')).toBe(0)
  })

  it('TOF holds the output for PT after IN drops', () => {
    const plc = good(prog('t : TOF; go : BOOL := TRUE;', 't(IN := go, PT := T#50MS);'), 3)
    expect(v(plc, 'MAIN.t.Q')).toBe(true)
    plc.lookup('MAIN.go')!.set!(false)
    for (let i = 0; i < 5; i++) plc.scan()    // 40 ms after the drop
    expect(v(plc, 'MAIN.t.Q')).toBe(true)
    plc.scan()
    expect(v(plc, 'MAIN.t.Q')).toBe(false)
    expect(v(plc, 'MAIN.t.ET')).toBe(50)
  })

  it('TP gives one pulse of length PT and ignores retriggers', () => {
    const plc = good(prog('t : TP; go : BOOL := TRUE;', 't(IN := go, PT := T#30MS);'), 1)
    expect(v(plc, 'MAIN.t.Q')).toBe(true)
    plc.lookup('MAIN.go')!.set!(false); plc.scan()
    plc.lookup('MAIN.go')!.set!(true); plc.scan()
    expect(v(plc, 'MAIN.t.Q')).toBe(true)
    plc.scan()                                // 30 ms
    expect(v(plc, 'MAIN.t.Q')).toBe(false)
    plc.scan()
    expect(v(plc, 'MAIN.t.Q')).toBe(false)    // IN still TRUE: no new pulse
    plc.lookup('MAIN.go')!.set!(false); plc.scan()
    plc.lookup('MAIN.go')!.set!(true); plc.scan()
    expect(v(plc, 'MAIN.t.Q')).toBe(true)
  })

  it('R_TRIG and F_TRIG fire for exactly one cycle', () => {
    const plc = good(prog('r : R_TRIG; f : F_TRIG; s : BOOL; nr, nf : INT;', 'r(CLK := s); f(CLK := s); IF r.Q THEN nr := nr + 1; END_IF IF f.Q THEN nf := nf + 1; END_IF'), 3)
    expect([v(plc, 'MAIN.nr'), v(plc, 'MAIN.nf')]).toEqual([0, 0]) // F_TRIG does not fire at start-up
    plc.lookup('MAIN.s')!.set!(true); plc.scan(); plc.scan(); plc.scan()
    expect([v(plc, 'MAIN.nr'), v(plc, 'MAIN.nf')]).toEqual([1, 0])
    plc.lookup('MAIN.s')!.set!(false); plc.scan(); plc.scan()
    expect([v(plc, 'MAIN.nr'), v(plc, 'MAIN.nf')]).toEqual([1, 1])
  })

  it('CTU, CTD and CTUD count edges', () => {
    const plc = good(prog('up : CTU; dn : CTD; ud : CTUD; clk : BOOL; first : BOOL := TRUE;',
      'clk := NOT clk;\nup(CU := clk, PV := 3);\ndn(CD := clk, LOAD := first, PV := 2);\nud(CU := clk, CD := FALSE, PV := 2);\nfirst := FALSE;'), 4)
    expect(v(plc, 'MAIN.up.CV')).toBe(2)
    expect(v(plc, 'MAIN.up.Q')).toBe(false)
    plc.scan()
    expect(v(plc, 'MAIN.up.CV')).toBe(3)
    expect(v(plc, 'MAIN.up.Q')).toBe(true)
    expect(v(plc, 'MAIN.dn.CV')).toBe(0)
    expect(v(plc, 'MAIN.dn.Q')).toBe(true)
    expect(v(plc, 'MAIN.ud.QU')).toBe(true)
  })

  it('SR is set-dominant and RS is reset-dominant', () => {
    const plc = good(prog('a : SR; b : RS;', 'a(SET1 := TRUE, RESET := TRUE); b(SET := TRUE, RESET1 := TRUE);'))
    expect(v(plc, 'MAIN.a.Q1')).toBe(true)
    expect(v(plc, 'MAIN.b.Q1')).toBe(false)
  })

  it('knows the first cycle through _TaskInfo', () => {
    const plc = good(prog('n : INT; c : UDINT;', 'IF _TaskInfo[GETCURTASKINDEXEX()].FirstCycle THEN n := n + 1; END_IF\nc := _TaskInfo[1].CycleCount;'), 5)
    expect(v(plc, 'MAIN.n')).toBe(1)
    expect(v(plc, 'MAIN.c')).toBe(4)
  })
})

describe('strings', () => {
  it('has the Tc2_Standard string functions with 1-based positions', () => {
    const plc = good(prog('s : STRING := \'Hello World\'; a, b, c, d, e, f : STRING; n, p : INT;', `
n := LEN(s); a := LEFT(s, 5); b := RIGHT(s, 5); c := MID(s, 3, 7); d := CONCAT(a, '!');
e := INSERT('Helo', 'l', 2); f := REPLACE('abcdef', 'XY', 2, 3); p := FIND(s, 'World');`))
    expect(v(plc, 'MAIN.n')).toBe(11)
    expect(v(plc, 'MAIN.a')).toBe('Hello')
    expect(v(plc, 'MAIN.b')).toBe('World')
    expect(v(plc, 'MAIN.c')).toBe('Wor')
    expect(v(plc, 'MAIN.d')).toBe('Hello!')
    expect(v(plc, 'MAIN.e')).toBe('Hello')
    expect(v(plc, 'MAIN.f')).toBe('abXYef')
    expect(v(plc, 'MAIN.p')).toBe(7)
  })
  it('DELETE removes characters', () => {
    const plc = good(prog('a : STRING;', "a := DELETE('abcdef', 2, 3);"))
    expect(v(plc, 'MAIN.a')).toBe('abef')
  })
  it('cuts strings at their declared length', () => {
    const plc = good(prog('s : STRING(5);', "s := CONCAT('abc', 'defgh');"))
    expect(v(plc, 'MAIN.s')).toBe('abcde')
  })
  it('compares strings and handles $ escapes', () => {
    const plc = good(prog("a : STRING := 'It$'s'; eq, lt : BOOL; n : INT;", "eq := a = 'It$'s'; lt := 'abc' < 'abd'; n := LEN('a$Nb');"))
    expect(v(plc, 'MAIN.a')).toBe("It's")
    expect(v(plc, 'MAIN.eq')).toBe(true)
    expect(v(plc, 'MAIN.lt')).toBe(true)
    expect(v(plc, 'MAIN.n')).toBe(3)
  })
})

describe('data types', () => {
  it('copies structs and arrays by value', () => {
    const src = `
TYPE ST_Point : STRUCT x : INT; y : INT := 5; END_STRUCT END_TYPE
PROGRAM MAIN
VAR
  a : ST_Point := (x := 1);
  b : ST_Point;
  arr1 : ARRAY[1..3] OF INT := [1, 2, 3];
  arr2 : ARRAY[1..3] OF INT;
END_VAR
b := a; b.x := 99;
arr2 := arr1; arr2[1] := 99;
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.a.x')).toBe(1)
    expect(v(plc, 'MAIN.a.y')).toBe(5)
    expect(v(plc, 'MAIN.b.x')).toBe(99)
    expect(v(plc, 'MAIN.b.y')).toBe(5)
    expect(v(plc, 'MAIN.arr1[1]')).toBe(1)
    expect(v(plc, 'MAIN.arr2[1]')).toBe(99)
  })

  it('handles nested structs, arrays of structs and multi-dimensional arrays', () => {
    const src = `
TYPE ST_Axis : STRUCT pos : REAL; limits : ARRAY[0..1] OF REAL := [-10.0, 10.0]; END_STRUCT END_TYPE
TYPE ST_Machine : STRUCT name : STRING(20) := 'M1'; axes : ARRAY[1..3] OF ST_Axis; END_STRUCT END_TYPE
PROGRAM MAIN
VAR
  m : ST_Machine;
  grid : ARRAY[0..2, 0..3] OF INT;
  i, j : INT;
  total : INT;
  rep : ARRAY[0..7] OF INT := [3(7), 2(1, 2)];
END_VAR
m.axes[2].pos := 4.5;
m.axes[3].limits[1] := 20.0;
FOR i := 0 TO 2 DO FOR j := 0 TO 3 DO grid[i, j] := i * 10 + j; END_FOR END_FOR
total := grid[2, 3] + grid[1, 0];
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.m.name')).toBe('M1')
    expect(v(plc, 'MAIN.m.axes[2].pos')).toBe(4.5)
    expect(v(plc, 'MAIN.m.axes[1].limits[0]')).toBe(-10)
    expect(v(plc, 'MAIN.m.axes[3].limits[1]')).toBe(20)
    expect(v(plc, 'MAIN.total')).toBe(33)
    expect(v(plc, 'MAIN.grid[2, 3]')).toBe(23)
    expect(plc.lookup('MAIN.rep')!.get()).toEqual([7, 7, 7, 1, 2, 1, 2, 0])
  })

  it('supports enums with explicit values, base types and qualified_only', () => {
    const src = `
{attribute 'qualified_only'}
{attribute 'strict'}
TYPE E_Color : (Red := 10, Green, Blue := 20) UINT; END_TYPE
TYPE E_Loose : (First, Second, Third); END_TYPE
PROGRAM MAIN
VAR
  c : E_Color := E_Color.Green; n : INT; l : E_Loose; s : UINT;
END_VAR
n := c; l := Third;
IF c = E_Color.Green THEN c := E_Color.Blue; END_IF
s := SIZEOF(c);
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.n')).toBe(11)
    expect(v(plc, 'MAIN.c')).toBe(20)
    expect(v(plc, 'MAIN.l')).toBe(2)
    expect(v(plc, 'MAIN.s')).toBe(2)
    expect(formatValue(plc.lookup('MAIN.c')!.type, 20)).toBe('Blue')
    expect(errors(run(src.replace('c := E_Color.Blue', 'c := Blue')))[0]).toMatch(/qualified_only/)
    expect(errors(run(src.replace('c := E_Color.Blue', 'c := 20')))).toEqual([]) // a constant that matches a value is fine
    expect(errors(run(src.replace('c := E_Color.Blue', 'c := 15')))[0]).toMatch(/strict enum/)
  })

  it('uses global constants in array bounds and string lengths', () => {
    const plc = good({
      'GVL.st': 'VAR_GLOBAL CONSTANT\n  MAX_ITEMS : INT := 4;\n  NAME_LEN : INT := MAX_ITEMS * 2;\nEND_VAR',
      'MAIN.st': prog('a : ARRAY[1..MAX_ITEMS] OF INT; s : STRING(NAME_LEN); n : INT;', "a[MAX_ITEMS] := 7; s := '123456789'; n := GVL.MAX_ITEMS + UPPER_BOUND(a, 1);"),
    })
    expect(v(plc, 'MAIN.a[4]')).toBe(7)
    expect(v(plc, 'MAIN.s')).toBe('12345678')
    expect(v(plc, 'MAIN.n')).toBe(8)
  })

  it('follows pointers and references', () => {
    const src = `
TYPE ST_D : STRUCT v : INT; END_STRUCT END_TYPE
PROGRAM MAIN
VAR
  a, b : INT; p : POINTER TO INT; r : REFERENCE TO INT; d : ST_D; pd : POINTER TO ST_D;
  valid, isNull : BOOL;
END_VAR
p := ADR(a); p^ := 5;
r REF= b; r := 9;
pd := ADR(d); pd^.v := 3;
valid := __ISVALIDREF(r);
isNull := p = 0;
IF p <> 0 THEN p := 0; END_IF
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.a')).toBe(5)
    expect(v(plc, 'MAIN.b')).toBe(9)
    expect(v(plc, 'MAIN.d.v')).toBe(3)
    expect(v(plc, 'MAIN.valid')).toBe(true)
    expect(v(plc, 'MAIN.isNull')).toBe(false)
    expect(v(plc, 'MAIN.p')).toBeNull()
  })
})

describe('functions and function blocks', () => {
  it('calls functions with positional and named arguments, outputs and VAR_IN_OUT', () => {
    const src = `
FUNCTION F_Scale : REAL
VAR_INPUT raw : INT; lo : REAL; hi : REAL := 100.0; END_VAR
VAR_OUTPUT clipped : BOOL; END_VAR
VAR t : REAL; END_VAR
t := INT_TO_REAL(raw) / 32767.0;
clipped := t > 1.0;
F_Scale := lo + t * (hi - lo);
END_FUNCTION

FUNCTION F_Swap : BOOL
VAR_IN_OUT a, b : INT; END_VAR
VAR tmp : INT; END_VAR
tmp := a; a := b; b := tmp; F_Swap := TRUE;
END_FUNCTION

PROGRAM MAIN
VAR
  r1, r2 : REAL; c : BOOL; x : INT := 1; y : INT := 2; ok : BOOL;
END_VAR
r1 := F_Scale(32767, 0.0, 50.0);
r2 := F_Scale(raw := 16384, lo := 0.0, clipped => c);
ok := F_Swap(x, y);
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.r1')).toBe(50)
    expect(v(plc, 'MAIN.r2')).toBeCloseTo(50.0015, 3)
    expect(v(plc, 'MAIN.x')).toBe(2)
    expect(v(plc, 'MAIN.y')).toBe(1)
  })

  it('keeps state per function block instance', () => {
    const src = `
FUNCTION_BLOCK FB_Counter
VAR_INPUT bCount : BOOL; nStep : INT := 1; END_VAR
VAR_OUTPUT nValue : INT; END_VAR
VAR rtrig : R_TRIG; END_VAR
rtrig(CLK := bCount);
IF rtrig.Q THEN nValue := nValue + nStep; END_IF
END_FUNCTION_BLOCK

PROGRAM MAIN
VAR a, b : FB_Counter; arr : ARRAY[1..2] OF FB_Counter; clk : BOOL; total : INT; END_VAR
clk := NOT clk;
a(bCount := clk);
b(bCount := clk, nStep := 10);
arr[2](bCount := clk, nStep := 100);
total := a.nValue + b.nValue + arr[2].nValue + arr[1].nValue;
END_PROGRAM`
    const plc = good(src, 6)
    expect(v(plc, 'MAIN.a.nValue')).toBe(3)
    expect(v(plc, 'MAIN.b.nValue')).toBe(30)
    expect(v(plc, 'MAIN.total')).toBe(333)
  })

  it('lets local variables of a function block be read from outside, but not written', () => {
    const src = 'FUNCTION_BLOCK FB_A\nVAR secret : INT := 4; END_VAR\nEND_FUNCTION_BLOCK\n' + prog('a : FB_A; n : INT;', 'n := a.secret;')
    expect(v(good(src), 'MAIN.n')).toBe(4)
    expect(errors(run(src.replace('n := a.secret;', 'a.secret := 1;')))[0]).toMatch(/local variable of FB_A.*only be read/)
  })

  it('fills unnamed arguments in declaration order and lets actions take the inputs of their block', () => {
    const src = `
FUNCTION F_Mix : INT
VAR_INPUT a : INT; END_VAR
VAR_IN_OUT acc : INT; END_VAR
VAR_INPUT b : INT; END_VAR
acc := acc + a * b;
F_Mix := acc;
END_FUNCTION
FUNCTION_BLOCK FB_Log
VAR_INPUT nCode : INT; END_VAR
VAR_OUTPUT nLast : INT; nCalls : INT; END_VAR
ACTION Error:
nLast := nCode; nCalls := nCalls + 1;
END_ACTION
END_FUNCTION_BLOCK
PROGRAM MAIN
VAR total : INT := 1; r : INT; log : FB_Log; last : INT; END_VAR
r := F_Mix(2, total, 5);
log.Error(nCode := 42, nLast => last);
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.total')).toBe(11)
    expect(v(plc, 'MAIN.r')).toBe(11)
    expect(v(plc, 'MAIN.last')).toBe(42)
  })

  it('supports methods and properties that return a reference', () => {
    const src = `
TYPE ST_Cfg : STRUCT n : INT; END_STRUCT END_TYPE
FUNCTION_BLOCK FB_Store
VAR _cfg : ST_Cfg; _items : ARRAY[1..3] OF INT; END_VAR
METHOD Item : REFERENCE TO INT
VAR_INPUT i : INT; END_VAR
Item REF= _items[i];
END_METHOD
PROPERTY Cfg : REFERENCE TO ST_Cfg
GET
Cfg REF= _cfg;
END_GET
END_PROPERTY
END_FUNCTION_BLOCK
PROGRAM MAIN
VAR s : FB_Store; r : REFERENCE TO INT; a, b : INT; END_VAR
s.Item(2) := 7;
r REF= s.Item(3);
r := 9;
s.Cfg.n := 5;
a := s.Item(2) + s.Item(3);
b := s.Cfg.n;
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.a')).toBe(16)
    expect(v(plc, 'MAIN.b')).toBe(5)
  })

  it('supports methods, properties, THIS^ and FB_init', () => {
    const src = `
FUNCTION_BLOCK FB_Tank
VAR
  _level : REAL;
  _capacity : REAL;
END_VAR
METHOD FB_init : BOOL
VAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; rCapacity : REAL; END_VAR
_capacity := rCapacity;
END_METHOD
METHOD Fill : BOOL
VAR_INPUT rAmount : REAL; END_VAR
_level := MIN(_level + rAmount, _capacity);
Fill := THIS^.Full;
END_METHOD
PROPERTY Level : REAL
GET
Level := _level;
END_GET
SET
_level := LIMIT(0.0, Level, _capacity);
END_SET
END_PROPERTY
PROPERTY Full : BOOL
GET
Full := _level >= _capacity;
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

PROGRAM MAIN
VAR tank : FB_Tank(rCapacity := 10.0); f1, f2 : BOOL; lvl : REAL; END_VAR
f1 := tank.Fill(4.0);
f2 := tank.Fill(rAmount := 8.0);
lvl := tank.Level;
tank.Level := 3.0;
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.f1')).toBe(false)
    expect(v(plc, 'MAIN.f2')).toBe(true)
    expect(v(plc, 'MAIN.lvl')).toBe(10)
    expect(v(plc, 'MAIN.tank._level')).toBe(3)
    expect(errors(run(src.replace('tank.Level := 3.0;', 'tank.Full := TRUE;')))[0]).toMatch(/no SET part/)
  })

  it('supports inheritance, overriding, SUPER^ and interfaces', () => {
    const src = `
INTERFACE I_Shape
METHOD Area : REAL
END_METHOD
PROPERTY Name : STRING
END_PROPERTY
END_INTERFACE

FUNCTION_BLOCK ABSTRACT FB_Shape IMPLEMENTS I_Shape
VAR _name : STRING := 'shape'; nCalls : INT; END_VAR
METHOD ABSTRACT Area : REAL
END_METHOD
METHOD Describe : STRING
Describe := CONCAT(_name, ' ok');
END_METHOD
PROPERTY Name : STRING
GET
Name := _name;
END_GET
END_PROPERTY
nCalls := nCalls + 1;
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_Rect EXTENDS FB_Shape
VAR_INPUT w, h : REAL; END_VAR
METHOD Area : REAL
Area := w * h;
END_METHOD
METHOD Describe : STRING
Describe := CONCAT('rect: ', SUPER^.Describe());
END_METHOD
SUPER^();
_name := 'rect';
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_Circle EXTENDS FB_Shape
VAR_INPUT r : REAL; END_VAR
METHOD Area : REAL
Area := 3.0 * r * r;
END_METHOD
END_FUNCTION_BLOCK

PROGRAM MAIN
VAR
  rect : FB_Rect; circle : FB_Circle;
  shapes : ARRAY[1..2] OF I_Shape;
  i : INT; total : REAL; d : STRING; n : STRING; none : I_Shape; isNone : BOOL;
END_VAR
rect(w := 2.0, h := 3.0);
circle.r := 1.0;
shapes[1] := rect; shapes[2] := circle;
total := 0.0;
FOR i := 1 TO 2 DO total := total + shapes[i].Area(); END_FOR
d := rect.Describe();
n := shapes[1].Name;
isNone := none = 0;
END_PROGRAM`
    const plc = good(src, 2)
    expect(v(plc, 'MAIN.total')).toBe(9)
    expect(v(plc, 'MAIN.d')).toBe('rect: rect ok')
    expect(v(plc, 'MAIN.n')).toBe('rect')
    expect(v(plc, 'MAIN.rect.nCalls')).toBe(2)
    expect(v(plc, 'MAIN.isNone')).toBe(true)
    expect(errors(run(src.replace('rect : FB_Rect;', 'rect : FB_Rect; bad : FB_Shape;')))[0]).toMatch(/ABSTRACT/)
    expect(errors(run(src.replace('METHOD Area : REAL\nArea := 3.0 * r * r;\nEND_METHOD', '')))[0]).toMatch(/Area/)
    const faulty = run(src.replace('isNone := none = 0;', 'total := none.Area();'))
    expect(faulty.fault?.msg).toMatch(/points at nothing/)
  })

  it('supports actions', () => {
    const src = `
FUNCTION_BLOCK FB_A
VAR n : INT; END_VAR
VAR_OUTPUT out : INT; END_VAR
Bump();
Bump();
out := n;
ACTION Bump:
n := n + 1;
END_ACTION
END_FUNCTION_BLOCK
PROGRAM MAIN
VAR a : FB_A; END_VAR
a();
a.Bump();
END_PROGRAM`
    const plc = good(src)
    expect(v(plc, 'MAIN.a.n')).toBe(3)
  })

  it('lets programs call each other and read each other’s variables', () => {
    const plc = good({
      'PRG_Io.st': 'PROGRAM PRG_Io\nVAR nScans : INT; END_VAR\nnScans := nScans + 1;\nEND_PROGRAM',
      'MAIN.st': prog('n : INT;', 'PRG_Io();\nn := PRG_Io.nScans * 2;'),
    }, 3)
    expect(v(plc, 'MAIN.n')).toBe(6)
  })
})

describe('global variables and I/O', () => {
  it('reaches globals with and without the list name', () => {
    const plc = good({
      'GVL_IO.st': 'VAR_GLOBAL\n  bStart AT %I* : BOOL; // start button\n  bMotor AT %Q* : BOOL;\n  nSpeed AT %QW10 : INT;\nEND_VAR',
      'MAIN.st': prog('', 'bMotor := GVL_IO.bStart;\nGVL_IO.nSpeed := 42;'),
    })
    expect(plc.io.map(p => `${p.dir}:${p.name}`)).toEqual(['in:bStart', 'out:bMotor', 'out:nSpeed'])
    expect(plc.io[0].comment).toBe('start button')
    plc.io[0].sym.set!(true)
    plc.scan()
    expect(v(plc, 'GVL_IO.bMotor')).toBe(true)
    expect(v(plc, 'bMotor')).toBe(true)
  })

  it('honours qualified_only on a global variable list', () => {
    const files = {
      'GVL.st': "{attribute 'qualified_only'}\nVAR_GLOBAL\n  x : INT := 3;\nEND_VAR",
      'MAIN.st': prog('n : INT;', 'n := GVL.x;'),
    }
    expect(v(good(files), 'MAIN.n')).toBe(3)
    expect(errors(run({ ...files, 'MAIN.st': prog('n : INT;', 'n := x;') }))[0]).toMatch(/qualified_only.*GVL\.x/)
  })
})

describe('online change', () => {
  it('keeps values when the code is edited while running', () => {
    const a = good(prog('n : INT; t : TON; keep : REAL := 1.0;', 'n := n + 1; t(IN := TRUE, PT := T#1S); keep := keep + 0.5;'), 20)
    const b = new Plc([{ name: 'MAIN.st', text: prog('n : INT; t : TON; keep : REAL := 1.0; added : INT := 7; ', 'n := n + 10; t(IN := TRUE, PT := T#1S); added := added + 1;') }])
    const stats = b.adopt(a)
    expect(stats.reinit).toEqual([])
    expect(v(b, 'MAIN.n')).toBe(20)
    expect(v(b, 'MAIN.keep')).toBe(11)
    expect(v(b, 'MAIN.t.ET')).toBe(190)
    b.scan()
    expect(v(b, 'MAIN.n')).toBe(30)
    expect(v(b, 'MAIN.added')).toBe(8)
    expect(v(b, 'MAIN.t.ET')).toBe(200)
    expect(b.cycle).toBe(21)
  })

  it('gives a variable its new start value when that was edited, and keeps the rest', () => {
    const a = good(prog('tHalf : TIME := T#500MS; n : INT := 3; t : TON := (PT := T#1S);', 'n := n + 1;'), 10)
    const b = new Plc([{ name: 'MAIN.st', text: prog('tHalf : TIME := T#100MS; n : INT := 3; t : TON := (PT  :=  T#1S);', 'n := n + 1;') }])
    const stats = b.adopt(a)
    expect(stats.reinit).toEqual(['MAIN.tHalf'])
    expect(v(b, 'MAIN.tHalf')).toBe(100)
    expect(v(b, 'MAIN.n')).toBe(13)
  })

  it('starts a variable fresh when its type changed', () => {
    const a = good(prog('n : INT := 5; x : INT := 1;', 'n := n + 1;'), 3)
    const b = new Plc([{ name: 'MAIN.st', text: prog('n : REAL; x : INT := 1;', 'x := x + 1;').replace('n : REAL;', 'n : REAL := 5;') }])
    const stats = b.adopt(a)
    expect(stats.reinit).toEqual(['MAIN.n'])
    expect(v(b, 'MAIN.x')).toBe(1)
    expect(v(b, 'MAIN.n')).toBe(5)
  })

  it('keeps pointers, references and interface variables pointing at the same things', () => {
    // they are set once, in the first cycle, as real programs do
    const src = (step: number) => `INTERFACE I_Counter
METHOD Hit : INT
END_METHOD
END_INTERFACE
FUNCTION_BLOCK FB_Counter IMPLEMENTS I_Counter
VAR
    n : INT;
END_VAR
METHOD Hit : INT
n := n + 1;
Hit := n;
END_METHOD
END_FUNCTION_BLOCK
TYPE ST_Pair : STRUCT a : INT; b : INT; END_STRUCT END_TYPE
` + prog(`first : BOOL := TRUE; total : INT; pair : ST_Pair; list : ARRAY[1..3] OF INT;
      c1, c2 : FB_Counter; itf : I_Counter; p : POINTER TO INT; pb : POINTER TO INT; pe : POINTER TO INT; r : REFERENCE TO INT; nothing : POINTER TO INT;`, `
      IF first THEN
        first := FALSE;
        itf := c2; p := ADR(total); pb := ADR(pair.b); pe := ADR(list[2]); r REF= pair.a;
      END_IF
      itf.Hit();
      p^ := p^ + ${step}; pb^ := pb^ + ${step}; pe^ := pe^ + ${step}; r := r + ${step};`)
    const a = good(src(1), 10)
    expect([v(a, 'MAIN.total'), v(a, 'MAIN.pair.a'), v(a, 'MAIN.pair.b'), v(a, 'MAIN.list'), v(a, 'MAIN.c2.n')]).toEqual([10, 10, 10, [0, 10, 0], 10])
    const b = new Plc([{ name: 'MAIN.st', text: src(100) }])
    b.adopt(a)
    for (let i = 0; i < 2; i++) b.scan()
    expect(b.fault).toBeNull()
    expect([v(b, 'MAIN.total'), v(b, 'MAIN.pair.a'), v(b, 'MAIN.pair.b'), v(b, 'MAIN.list'), v(b, 'MAIN.c2.n'), v(b, 'MAIN.c1.n')]).toEqual([210, 210, 210, [0, 210, 0], 12, 0])
    expect(v(b, 'MAIN.nothing')).toBeNull()
  })
})

describe('the watch window API', () => {
  it('lists programs and global lists, hides library internals, and writes values', () => {
    const plc = good({
      'GVL.st': 'VAR_GLOBAL\n  gCount : INT;\nEND_VAR',
      'MAIN.st': prog('t : TON; s : STRING := \'x\'; e : (A, B);', 't(IN := TRUE, PT := T#1S);'),
    })
    const roots = plc.symbols()
    expect(roots.map(r => r.name)).toEqual(['MAIN', 'GVL'])
    const timer = plc.lookup('MAIN.t')!
    expect(timer.children!().map(c => c.name)).toEqual(['IN', 'PT', 'Q', 'ET'])
    plc.lookup('GVL.gCount')!.set!(70000)
    expect(v(plc, 'GVL.gCount')).toBe(4464)
    plc.lookup('MAIN.s')!.set!('hello')
    expect(v(plc, 'MAIN.s')).toBe('hello')
  })

  it('collects inline probes for program code', () => {
    const plc = good(prog('n : INT; b : BOOL;', 'n := n + 1;\nb := n > 2;'), 3)
    const texts = plc.probes.map(p => plc.files[0].text.slice(p.pos, p.end))
    expect(texts).toContain('n')
    expect(plc.probes.find(p => plc.files[0].text.slice(p.pos, p.end) === 'n')!.get()).toBe(3)
  })
})

describe('memory as bytes', () => {
  it('copies between variables of the same type and the same size', () => {
    const plc = good('TYPE ST_P : STRUCT a : INT; b : LREAL; c : STRING(10); d : ARRAY[0..2] OF BYTE; END_STRUCT END_TYPE\n' + prog('x, y : ST_P; n : UDINT; arr1, arr2 : ARRAY[1..4] OF DINT;', `
      x.a := -5; x.b := 2.5; x.c := 'pump'; x.d[2] := 200; arr1[1] := 7; arr1[4] := -9;
      n := MEMCPY(ADR(y), ADR(x), SIZEOF(x));
      MEMCPY(destAddr := ADR(arr2), srcAddr := ADR(arr1), n := SIZEOF(arr1));`))
    expect([v(plc, 'MAIN.y.a'), v(plc, 'MAIN.y.b'), v(plc, 'MAIN.y.c'), v(plc, 'MAIN.y.d')]).toEqual([-5, 2.5, 'pump', [0, 0, 200]])
    expect(v(plc, 'MAIN.arr2')).toEqual([7, 0, 0, -9])
    expect(v(plc, 'MAIN.n')).toBe(32)                      // 2 + 6 of padding + 8 + 11 + 3, rounded up to a multiple of 8
  })

  it('lays values out as a controller does: lowest byte first, members at their natural places', () => {
    const plc = good('TYPE ST_Mix : STRUCT b : BYTE; w : WORD; d : DWORD; r : REAL; f : BOOL; END_STRUCT END_TYPE\n' + prog('m : ST_Mix; raw : ARRAY[0..15] OF BYTE; back : ST_Mix; bits : DWORD; one : REAL := 1.0; size : UDINT;', `
      m.b := 16#11; m.w := 16#2233; m.d := 16#44556677; m.r := 1.0; m.f := TRUE;
      size := SIZEOF(m);
      MEMCPY(ADR(raw), ADR(m), SIZEOF(m));
      MEMCPY(ADR(back), ADR(raw), SIZEOF(back));
      MEMCPY(ADR(bits), ADR(one), 4);`))
    expect(v(plc, 'MAIN.size')).toBe(16)
    expect(v(plc, 'MAIN.raw')).toEqual([0x11, 0, 0x33, 0x22, 0x77, 0x66, 0x55, 0x44, 0, 0, 0x80, 0x3f, 1, 0, 0, 0])
    expect([v(plc, 'MAIN.back.w'), v(plc, 'MAIN.back.d'), v(plc, 'MAIN.back.r'), v(plc, 'MAIN.back.f')]).toEqual([0x2233, 0x44556677, 1, true])
    expect(v(plc, 'MAIN.bits')).toBe(0x3f800000)           // the bits of the REAL 1.0
  })

  it('fills, compares and moves', () => {
    const plc = good(prog('a, b : ARRAY[0..7] OF BYTE; same, less, more : DINT; s : STRING(20) := \'hello\'; t : STRING(20);', `
      MEMSET(ADR(a), 16#AA, SIZEOF(a));
      MEMSET(destAddr := ADR(a), fillByte := 0, n := 4);
      MEMCPY(ADR(b), ADR(a), 8);
      same := MEMCMP(ADR(a), ADR(b), 8);
      b[5] := 16#FF; more := MEMCMP(ADR(b), ADR(a), 8); less := MEMCMP(ADR(a), ADR(b), 8);
      MEMMOVE(ADR(t), ADR(s), SIZEOF(s));`))
    expect(v(plc, 'MAIN.a')).toEqual([0, 0, 0, 0, 0xaa, 0xaa, 0xaa, 0xaa])
    expect([v(plc, 'MAIN.same'), v(plc, 'MAIN.more'), v(plc, 'MAIN.less'), v(plc, 'MAIN.t')]).toEqual([0, 1, -1, 'hello'])
  })

  it('moves a pointer through an array, byte by byte or element by element', () => {
    const plc = good(prog('buf : ARRAY[0..9] OF BYTE; p : POINTER TO BYTE; i : INT; nums : ARRAY[1..4] OF INT; pn : POINTER TO INT; sum : INT; w : WORD := 16#BEEF; third : INT;', `
      p := ADR(buf);
      FOR i := 0 TO 9 DO
        p^ := INT_TO_BYTE(i * 3);
        p := p + 1;
      END_FOR
      MEMCPY(ADR(buf) + 6, ADR(w), SIZEOF(w));
      nums[1] := 10; nums[2] := 20; nums[3] := 30; nums[4] := 40;
      pn := ADR(nums);
      sum := pn^ + pn[1] + pn[3];
      pn := pn + 2 * SIZEOF(INT);
      third := pn^;
      pn[1] := 99;`))
    expect(v(plc, 'MAIN.buf')).toEqual([0, 3, 6, 9, 12, 15, 0xef, 0xbe, 24, 27])
    expect([v(plc, 'MAIN.sum'), v(plc, 'MAIN.third'), v(plc, 'MAIN.nums')]).toEqual([70, 30, [10, 20, 30, 99]])
  })

  it('stops instead of reading or writing past the end', () => {
    const over = run(prog('small : ARRAY[0..3] OF BYTE; big : ARRAY[0..7] OF BYTE;', 'MEMCPY(ADR(small), ADR(big), SIZEOF(big));'))
    expect(over.fault?.msg).toBe('MEMCPY: 8 bytes were to be written, but what the pointer points to has room for only 4')
    const past = run(prog('a : ARRAY[0..3] OF BYTE; p : POINTER TO BYTE; x : BYTE;', 'p := ADR(a); p := p + 4; x := p^;'))
    expect(past.fault?.msg).toBe('The pointer points outside its array: element 4 of 4')
    // behind a single variable there is nothing: the pointer may stand at its end, but not read there or go further
    const single = run(prog('n : INT; p : POINTER TO INT;', 'p := ADR(n); p := p + 2; n := p^;'))
    expect(single.fault?.msg).toBe('The pointer is 2 bytes into a variable of 2 bytes: there are no 2 bytes to read there')
    const further = run(prog('n : INT; p : POINTER TO INT;', 'p := ADR(n); p := p + 4;'))
    expect(further.fault?.msg).toBe('The pointer was moved 4 bytes from the start of a variable that has 2 bytes')
    const block = run(prog('t : TON; p : POINTER TO TON;', 'p := ADR(t); p := p + 1;'))
    expect(block.fault?.msg).toMatch(/points to a function block or an interface/)
    const zero = run(prog('p : POINTER TO BYTE; b : ARRAY[0..3] OF BYTE;', 'MEMCPY(p, ADR(b), 4);'))
    expect(zero.fault?.msg).toMatch(/through a pointer that is 0/)
  })

  it('makes values with __NEW and lets them go with __DELETE', () => {
    const plc = good(prog('p : POINTER TO UINT; q : POINTER TO LREAL; i : INT; total : UINT; gone : BOOL; f : LREAL;', `
      p := __NEW(UINT, 5);
      FOR i := 0 TO 4 DO p[i] := INT_TO_UINT(i * i); END_FOR
      FOR i := 0 TO 4 DO total := total + p[i]; END_FOR
      q := __NEW(LREAL); q^ := 1.5; f := q^ * 2;
      __DELETE(p); __DELETE(q);
      gone := p = 0 AND q = 0;`))
    expect([v(plc, 'MAIN.total'), v(plc, 'MAIN.f'), v(plc, 'MAIN.gone')]).toEqual([30, 3, true])
  })
})

describe('what the samples of Beckhoff do', () => {
  it('accepts an output named twice when the second has nothing after =>, and empty brackets after a block', () => {
    const plc = good(prog('t : TON(); q : BOOL; et : TIME;', 't(IN := TRUE, PT := T#1S, Q => q, ET => et, ET => );'), 3)
    expect(v(plc, 'MAIN.et')).toBe(20)
    expect(warnings(run(prog('t : TON; q, r : BOOL;', 't(IN := TRUE, Q => q, Q => r);')))[0]).toBe('"Q" is given twice in this call. The last one counts')
  })

  it('hands an output of one block to the VAR_IN_OUT of another', () => {
    const plc = good(`FUNCTION_BLOCK FB_Source\nVAR_OUTPUT n : INT := 5; END_VAR\nEND_FUNCTION_BLOCK\nFUNCTION_BLOCK FB_Double\nVAR_IN_OUT x : INT; END_VAR\nx := x * 2;\nEND_FUNCTION_BLOCK\n` + prog('s : FB_Source; d : FB_Double;', 'd(x := s.n);'), 2)
    expect(v(plc, 'MAIN.s.n')).toBe(20)
  })

  it('stores a negative constant in an unsigned variable with a warning', () => {
    const plc = run(prog('u : UINT; big : ULINT; b : BYTE;', 'u := -1; b := -2;'))
    expect(errors(plc)).toEqual([])
    expect(warnings(plc)).toEqual(['-1 is stored in UINT, which has no negative numbers: it becomes 65535', '-2 is stored in BYTE, which has no negative numbers: it becomes 254'])
    expect([v(plc, 'MAIN.u'), v(plc, 'MAIN.b')]).toEqual([65535, 254])
    expect(errors(run(prog('b : BYTE;', 'b := 300;')))[0]).toMatch(/300 does not fit in BYTE/)
  })

  it('allows a string of length 0 and knows S_OK', () => {
    const plc = good(prog('s : STRING(0); hr : HRESULT := -1; ok : BOOL;', "s := 'abc'; hr := S_OK; ok := SUCCEEDED(hr) AND FAILED(E_FAIL);"))
    expect([v(plc, 'MAIN.s'), v(plc, 'MAIN.hr'), v(plc, 'MAIN.ok')]).toEqual(['', 0, true])
  })
})

describe('library projects the project refers to', () => {
  const lib = (library: string, name: string, text: string) => ({ name: name + '.st', text, library })
  const CORE = [
    lib('Core', 'FB_Counter', `FUNCTION_BLOCK FB_Counter\nVAR_INPUT bUp : BOOL; END_VAR\nVAR_OUTPUT n : INT; END_VAR\nVAR last : BOOL; END_VAR\nIF bUp AND NOT last THEN n := n + Step(); END_IF\nlast := bUp;\nEND_FUNCTION_BLOCK`),
    lib('Core', 'Step', `FUNCTION Step : INT\nStep := GVL.nStep;\nEND_FUNCTION`),
    lib('Core', 'GVL', `VAR_GLOBAL\n  nStep : INT := 2;\n  nCoreOnly : INT := 7;\nEND_VAR`),
    lib('Core', 'E_Mode', `TYPE E_Mode : (Idle, Busy, Done); END_TYPE`),
    lib('Core', 'I_Named', `INTERFACE I_Named\nMETHOD Name : STRING\nEND_METHOD\nEND_INTERFACE`),
    lib('Core', 'ST_Point', `TYPE ST_Point : STRUCT x, y : REAL; END_STRUCT END_TYPE`),
    lib('Core', 'MAIN', `PROGRAM MAIN\nVAR n : INT; END_VAR\nn := n + 1000;\nEND_PROGRAM`),
  ]
  const compile = (text: string, extra: any[] = [], opts: any = {}) => new Plc([{ name: 'MAIN.st', text }, ...extra], opts)

  it('uses what a library declares, with or without the name of the library', () => {
    const plc = compile(`FUNCTION_BLOCK FB_Mine EXTENDS Core.FB_Counter IMPLEMENTS Core.I_Named\nSUPER^();\nMETHOD Name : STRING\nName := 'mine';\nEND_METHOD\nEND_FUNCTION_BLOCK\n` + prog(`
      a : FB_Counter; b : Core.FB_Counter; c : FB_Mine; p : Core.ST_Point; q : ST_Point; mode : E_Mode; m2 : Core.E_Mode; tick : BOOL; step, viaList : INT; who : I_Named; name : STRING;`, `
      tick := NOT tick;
      a(bUp := tick); b(bUp := tick); c(bUp := tick);
      p.x := 1.5; q := p;
      mode := Busy; m2 := Core.E_Mode.Done;
      step := Core.Step(); viaList := Core.GVL.nStep + nCoreOnly;
      who := c; name := who.Name();`), CORE)
    expect(errors(plc)).toEqual([])
    for (let i = 0; i < 4; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.a.n'), v(plc, 'MAIN.b.n'), v(plc, 'MAIN.c.n'), v(plc, 'MAIN.q.x'), v(plc, 'MAIN.mode'), v(plc, 'MAIN.m2')]).toEqual([4, 4, 4, 1.5, 1, 2])
    expect([v(plc, 'MAIN.step'), v(plc, 'MAIN.viaList'), v(plc, 'MAIN.name')]).toEqual([2, 9, 'mine'])
    // the library's own MAIN does not run, and its list is shown under the library's name
    expect(plc.entry.map(p => p.raw)).toEqual(['MAIN'])
    expect(plc.symbols().map(s => s.name)).toEqual(['MAIN', 'Core.GVL'])
    expect(v(plc, 'Core.GVL.nStep')).toBe(2)
  })

  it('lets the project and a library use the same name, each seeing its own', () => {
    const plc = compile(`FUNCTION Step : INT\nStep := 10;\nEND_FUNCTION\nTYPE ST_Point : STRUCT a, b, c : INT; END_STRUCT END_TYPE\n` + prog(`
      a : FB_Counter; mine : ST_Point; theirs : Core.ST_Point; s1, s2 : INT; tick : BOOL; nStep : INT := 50;`, `
      tick := NOT tick; a(bUp := tick);
      s1 := Step(); s2 := Core.Step();
      mine.c := 3; theirs.y := 2.5;`), [...CORE, { name: 'GVL.st', text: 'VAR_GLOBAL\n  nStep : INT := 99;\n  nMine : INT := 1;\nEND_VAR' }])
    expect(errors(plc)).toEqual([])
    for (let i = 0; i < 2; i++) plc.scan()
    // the library's block still counts in the library's steps of 2, not the project's 10 or 99
    expect([v(plc, 'MAIN.a.n'), v(plc, 'MAIN.s1'), v(plc, 'MAIN.s2'), v(plc, 'MAIN.mine.c'), v(plc, 'MAIN.theirs.y')]).toEqual([2, 10, 2, 3, 2.5])
    expect([v(plc, 'GVL.nStep'), v(plc, 'Core.GVL.nStep')]).toEqual([99, 2])
  })

  it('keeps two libraries apart and searches them in the order given', () => {
    const other = [
      lib('Other', 'Step', `FUNCTION Step : INT\nStep := 5;\nEND_FUNCTION`),
      lib('Other', 'FB_Twice', `FUNCTION_BLOCK FB_Twice\nVAR_OUTPUT n : INT; END_VAR\nn := Step() * 2 + Core.Step();\nEND_FUNCTION_BLOCK`),
      lib('Other', 'MAIN', `PROGRAM MAIN\nEND_PROGRAM`),
    ]
    const plc = compile(prog('t : FB_Twice; first, second : INT;', 't(); first := Step(); second := Other.Step();'), [...CORE, ...other])
    expect(errors(plc)).toEqual([])
    plc.scan()
    expect([v(plc, 'MAIN.t.n'), v(plc, 'MAIN.first'), v(plc, 'MAIN.second')]).toEqual([12, 2, 5])
  })

  it('says so when a library has no such thing, and accepts the library name of the project itself', () => {
    expect(errors(compile(prog('x : INT;', 'x := Core.Nothing();'), CORE))[0]).toBe('The library Core has nothing called "Nothing"')
    expect(errors(compile(prog('x : Core.FB_Nothing;', ''), CORE))[0]).toBe('Unknown type "FB_Nothing".')
    const plc = compile(`FUNCTION Twice : INT\nVAR_INPUT n : INT; END_VAR\nTwice := n * 2;\nEND_FUNCTION\n` + prog('x : INT;', 'x := MyLib.Twice(4);'), [], { namespace: 'MyLib' })
    expect(errors(plc)).toEqual([])
    plc.scan()
    expect(v(plc, 'MAIN.x')).toBe(8)
  })

  it('keeps the values of a library through an online change', () => {
    const a = compile(prog('c : FB_Counter; tick : BOOL;', 'tick := NOT tick; c(bUp := tick);'), CORE)
    for (let i = 0; i < 6; i++) a.scan()
    const b = compile(prog('c : FB_Counter; tick : BOOL; extra : INT;', 'tick := NOT tick; c(bUp := tick); extra := c.n;'), CORE)
    b.adopt(a)
    b.scan(); b.scan()
    expect([v(b, 'MAIN.c.n'), v(b, 'MAIN.extra')]).toEqual([8, 8])
  })
})

describe('ANY, type classes and pointers as numbers', () => {
  it('reads a constant of a function block through the name of the block', () => {
    const plc = good(`FUNCTION_BLOCK FB_Base\nVAR CONSTANT\n  MAX_LEN : INT := 12;\n  HALF : INT := MAX_LEN / 2;\nEND_VAR\nEND_FUNCTION_BLOCK\nFUNCTION_BLOCK FB_Env EXTENDS FB_Base\nVAR CONSTANT\n  NAME : STRING := 'env';\nEND_VAR\nEND_FUNCTION_BLOCK\n`
      + prog('text : STRING(FB_Base.MAX_LEN); a : ARRAY[0..FB_Env.HALF] OF INT; n, room : INT; s : STRING;', "n := FB_Env.MAX_LEN + FB_Base.HALF; room := SIZEOF(text) + SIZEOF(a); s := FB_Env.NAME;"))
    expect([v(plc, 'MAIN.n'), v(plc, 'MAIN.room'), v(plc, 'MAIN.s')]).toEqual([18, 13 + 14, 'env'])
    expect(errors(run(`FUNCTION_BLOCK FB_Base\nVAR n : INT; END_VAR\nEND_FUNCTION_BLOCK\n` + prog('x : INT;', 'x := FB_Base.n;')))[0]).toMatch(/FB_Base is a type/)
  })

  it('gives an input of type ANY the place, the type class and the size of what it is called with', () => {
    const plc = good(`FUNCTION Describe : STRING
VAR_INPUT Data : ANY; END_VAR
VAR r : REAL; l : LREAL; d : DINT; s : STRING; END_VAR
IF Data.TypeClass = __SYSTEM.TYPE_CLASS.TYPE_REAL THEN
  MEMCPY(ADR(r), Data.pValue, DINT_TO_UDINT(Data.diSize)); Describe := CONCAT('real ', REAL_TO_STRING(r));
ELSIF Data.TypeClass = __SYSTEM.TYPE_CLASS.TYPE_LREAL THEN
  MEMCPY(ADR(l), Data.pValue, DINT_TO_UDINT(Data.diSize)); Describe := CONCAT('lreal ', LREAL_TO_STRING(l));
ELSIF Data.TypeClass = IBaseLibrary.TypeClass.TYPE_DINT THEN
  MEMCPY(ADR(d), Data.pValue, 4); Describe := CONCAT('dint ', DINT_TO_STRING(d));
ELSIF Data.TypeClass = __SYSTEM.TYPE_CLASS.TYPE_STRING THEN
  MEMCPY(ADR(s), Data.pValue, DINT_TO_UDINT(Data.diSize)); Describe := CONCAT('string ', s);
ELSE
  Describe := CONCAT('class ', DWORD_TO_STRING(Data.TypeClass));
END_IF
END_FUNCTION
FUNCTION_BLOCK FB_Keep
VAR_INPUT Data : ANY; END_VAR
VAR kept : ANY; END_VAR
METHOD Take
VAR_INPUT Data : ANY; END_VAR
kept := Data;
END_METHOD
METHOD Size : DINT
Size := kept.diSize;
END_METHOD
END_FUNCTION_BLOCK
TYPE ST_P : STRUCT a : INT; b : LREAL; END_STRUCT END_TYPE
` + prog(`r : REAL := 1.5; l : LREAL := 2.25; d : DINT := -7; s : STRING(20) := 'pump'; t : TIME; e : (red, green); p : ST_P; arr : ARRAY[0..3] OF WORD; k : FB_Keep;
      a, b, c, x, f, g, h, i, j : STRING; size : DINT; n : INT;`, `
      a := Describe(r); b := Describe(l); c := Describe(d); x := Describe(s);
      f := Describe(t); g := Describe(e); h := Describe(p); i := Describe(arr); j := Describe(12);
      k.Take(p); size := k.Size();
      n := ANY_TO_INT(l) + ANY_TO_INT(s = 'pump');`))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.x')]).toEqual(['real 1.5', 'lreal 2.25', 'dint -7', 'string pump'])
    expect([v(plc, 'MAIN.f'), v(plc, 'MAIN.g'), v(plc, 'MAIN.h'), v(plc, 'MAIN.i'), v(plc, 'MAIN.j')]).toEqual(['class 18', 'class 25', 'class 28', 'class 26', 'dint 12'])
    expect([v(plc, 'MAIN.size'), v(plc, 'MAIN.n')]).toEqual([16, 3])
  })

  it('keeps a pointer in a whole number: the same place gives the same number, another place another', () => {
    const plc = good(`FUNCTION_BLOCK FB_Thing\nVAR id : ULINT; END_VAR\nMETHOD Identity : ULINT\nid := ADR(THIS^);\nIdentity := id;\nEND_METHOD\nEND_FUNCTION_BLOCK\nINTERFACE I_Any EXTENDS __SYSTEM.IQueryInterface\nEND_INTERFACE\n`
      + prog(`a, b : FB_Thing; ia1, ia2, ib, viaPointer : ULINT; p : POINTER TO FB_Thing; arr : ARRAY[0..3] OF DINT; e0, e1, e2 : ULINT; x, y : INT; px, py, none : ULINT; nil : POINTER TO INT; ok : BOOL;`, `
      ia1 := a.Identity(); ia2 := a.Identity(); ib := b.Identity();
      p := ADR(a); viaPointer := p;
      e0 := ADR(arr[0]); e1 := ADR(arr[1]); e2 := ADR(arr);
      px := ADR(x); py := ADR(y); none := nil;
      ok := ia1 = ia2 AND ia1 <> ib AND viaPointer = ia1 AND e1 - e0 = 4 AND px <> py AND px <> 0 AND none = 0;`))
    expect(v(plc, 'MAIN.ok')).toBe(true)
    expect(errors(run(prog('p : POINTER TO INT; n : ULINT;', 'p := n;')))[0]).toMatch(/Cannot convert ULINT to POINTER TO INT/)
  })
})

describe('parts of a library that the project does not use', () => {
  const lib = (name: string, text: string) => ({ name: name + '.st', text, library: 'Core' })
  const CORE = [
    lib('FB_Good', `FUNCTION_BLOCK FB_Good\nVAR_OUTPUT n : INT; END_VAR\nn := n + Helper();\nEND_FUNCTION_BLOCK`),
    lib('Helper', `FUNCTION Helper : INT\nHelper := Settings.nStep;\nEND_FUNCTION`),
    lib('Settings', `VAR_GLOBAL\n  nStep : INT := 3;\nEND_VAR`),
    lib('FB_Broken', `FUNCTION_BLOCK FB_Broken\nVAR x : T_Missing; END_VAR\nx := NoSuchThing(1);\nEND_FUNCTION_BLOCK`),
    lib('Broken', `VAR_GLOBAL\n  fbBroken : FB_Broken;\n  nBad : INT := NotThere;\nEND_VAR`),
    lib('UsesBroken', `FUNCTION UsesBroken : INT\nVAR b : FB_Broken; END_VAR\nb();\nUsesBroken := 1;\nEND_FUNCTION`),
  ]
  const compile = (body: string, decl = 'g : FB_Good; r : INT;') => new Plc([{ name: 'MAIN.st', text: prog(decl, body) }, ...CORE])

  it('do not stop the project, and are kept apart', () => {
    const plc = compile('g(); r := g.n;')
    expect(errors(plc)).toEqual([])
    expect(plc.unused.filter(d => d.severity === 'error').map(d => d.msg)).toEqual([
      'Unknown type "T_Missing".', 'Unknown name "NoSuchThing".', 'Unknown name "NotThere".',
    ])
    plc.scan(); plc.scan()
    expect(plc.fault).toBeNull()
    expect(v(plc, 'MAIN.r')).toBe(6)
    // the list that could not be built is not shown
    expect(plc.symbols().map(s => s.name)).toEqual(['MAIN', 'Core.Settings'])
  })

  it('are not set up at all, unless they are marked linkalways', () => {
    const noisy = (attr: string) => [
      lib('FB_Shout', `FUNCTION_BLOCK FB_Shout\nMETHOD FB_init : BOOL\nVAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; END_VAR\nADSLOGSTR(ADSLOG_MSGTYPE_HINT, 'library part set up', '');\nEND_METHOD\nEND_FUNCTION_BLOCK`),
      lib('Spare', `${attr}VAR_GLOBAL\n  fbShout : FB_Shout;\nEND_VAR`),
      lib('MAIN', `PROGRAM MAIN\nVAR s : FB_Shout; END_VAR\nEND_PROGRAM`),
    ]
    const quiet = new Plc([{ name: 'MAIN.st', text: prog('n : INT;', 'n := n + 1;') }, ...noisy('')])
    quiet.scan()
    expect(quiet.log.map(l => l.msg)).toEqual([])
    expect(quiet.symbols().map(s => s.name)).toEqual(['MAIN'])
    const linked = new Plc([{ name: 'MAIN.st', text: prog('n : INT;', 'n := n + 1;') }, ...noisy("{attribute 'linkalways'}\n")])
    linked.scan()
    expect(linked.log.map(l => l.msg)).toEqual(['library part set up'])
    expect(linked.symbols().map(s => s.name)).toEqual(['MAIN', 'Core.Spare'])
  })

  it('calls the base function block with inputs', () => {
    const plc = good(`FUNCTION_BLOCK FB_Base\nVAR_INPUT bRun : BOOL; nStep : INT := 1; END_VAR\nVAR_OUTPUT n : INT; END_VAR\nIF bRun THEN n := n + nStep; END_IF\nEND_FUNCTION_BLOCK\n`
      + `FUNCTION_BLOCK FB_Child EXTENDS FB_Base\nVAR_INPUT bGo : BOOL; END_VAR\nVAR seen : INT; END_VAR\nSUPER^(bRun := bGo, nStep := 5, n => seen);\nEND_FUNCTION_BLOCK\n`
      + prog('c : FB_Child;', 'c(bGo := TRUE);'), 3)
    expect([v(plc, 'MAIN.c.n'), v(plc, 'MAIN.c.seen'), v(plc, 'MAIN.c.bRun')]).toEqual([15, 15, true])
  })

  it('count as soon as the project uses that part, directly or through another part', () => {
    expect(errors(compile('', 'b : FB_Broken;')).length).toBe(2)
    expect(errors(compile('r := UsesBroken();')).length).toBe(2)
    expect(errors(compile('r := Core.Broken.nBad;'))).toEqual(['Unknown type "T_Missing".', 'Unknown name "NoSuchThing".', 'Unknown name "NotThere".'])
  })
})

describe('start-up', () => {
  it('runs FB_init once for a function block in a global variable list', () => {
    const fb = `FUNCTION_BLOCK FB_Shout\nVAR n : INT; END_VAR\nMETHOD FB_init : BOOL\nVAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; END_VAR\nGVL.nMade := GVL.nMade + 1;\nEND_METHOD\nEND_FUNCTION_BLOCK\nTYPE ST_Pair : STRUCT a, b : FB_Shout; END_STRUCT END_TYPE\n`
    const plc = new Plc([{ name: 'MAIN.st', text: fb + prog('n : INT;', 'n := GVL.nMade;') }, { name: 'GVL.st', text: 'VAR_GLOBAL\n  nMade : INT;\n  one : FB_Shout;\n  three : ARRAY[1..3] OF FB_Shout;\n  pair : ST_Pair;\n  p : POINTER TO FB_Shout := ADR(one);\nEND_VAR' }])
    expect(errors(plc)).toEqual([])
    plc.scan()
    expect(v(plc, 'MAIN.n')).toBe(6)
    plc.reset(); plc.scan()
    expect(v(plc, 'MAIN.n')).toBe(6)
  })
})

describe('references through properties, interfaces and derived structures', () => {
  const DRIVE = `
INTERFACE I_Drive
PROPERTY DriveRef : REFERENCE TO FB_Drive
END_PROPERTY
END_INTERFACE
FUNCTION_BLOCK FB_Drive IMPLEMENTS I_Drive
VAR_INPUT nSpeed : INT; END_VAR
PROPERTY DriveRef : REFERENCE TO FB_Drive
GET
DriveRef REF= THIS^;
END_GET
END_PROPERTY
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_Task
VAR_INPUT Parent : I_Drive; END_VAR
VAR nSeen : INT; bValid : BOOL; END_VAR
PROPERTY DriveRef : REFERENCE TO FB_Drive
GET
IF Parent <> 0 THEN DriveRef REF= Parent.DriveRef; END_IF
END_GET
END_PROPERTY
METHOD Run
bValid := __ISVALIDREF(DriveRef);
IF bValid THEN DriveRef.nSpeed := DriveRef.nSpeed + 10; nSeen := DriveRef.nSpeed; END_IF
END_METHOD
END_FUNCTION_BLOCK
`
  it('reads and writes through a reference property, also one an interface declares', () => {
    const plc = good(DRIVE + prog('d : FB_Drive; t, loose : FB_Task; a, b : BOOL; viaItf : INT; i : I_Drive;', `
      t.Parent := d; t.Run(); t.Run(); a := t.bValid;
      loose.Run(); b := loose.bValid;
      i := d; i.DriveRef.nSpeed := i.DriveRef.nSpeed + 1; viaItf := i.DriveRef.nSpeed;`), 1)
    expect([v(plc, 'MAIN.d.nSpeed'), v(plc, 'MAIN.t.nSeen'), v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.viaItf')]).toEqual([21, 20, true, false, 21])
  })

  it('binds a reference property from outside with REF= when it has a SET part', () => {
    const plc = good(`FUNCTION_BLOCK FB_Inspector\nVAR_OUTPUT n : INT; END_VAR\nVAR _data : REFERENCE TO INT; END_VAR\nPROPERTY Data : REFERENCE TO INT\nGET\nData REF= _data;\nEND_GET\nSET\n_data REF= Data;\nEND_SET\nEND_PROPERTY\nIF __ISVALIDREF(_data) THEN _data := _data + 1; n := _data; END_IF\nEND_FUNCTION_BLOCK\n`
      + prog('insp : FB_Inspector; count : INT := 40; ok : BOOL;', 'insp.Data REF= count; insp(); insp(); ok := __ISVALIDREF(insp.Data);'), 1)
    expect([v(plc, 'MAIN.count'), v(plc, 'MAIN.insp.n'), v(plc, 'MAIN.ok')]).toEqual([42, 42, true])
  })

  it('gives a pointer to the function block behind an interface', () => {
    const plc = good(DRIVE + `FUNCTION_BLOCK FB_Other IMPLEMENTS I_Drive\nVAR d : FB_Drive; END_VAR\nPROPERTY DriveRef : REFERENCE TO FB_Drive\nGET\nDriveRef REF= d;\nEND_GET\nEND_PROPERTY\nEND_FUNCTION_BLOCK\n`
      + prog('d : FB_Drive; o : FB_Other; i, nothing : I_Drive; p, q : POINTER TO FB_Drive; a, b, c, same : BOOL; n : INT;', `
      i := d; a := __QUERYPOINTER(i, p);
      IF a THEN p^.nSpeed := 7; n := d.nSpeed; same := p = ADR(d); END_IF
      i := o; b := __QUERYPOINTER(i, q);
      c := __QUERYPOINTER(nothing, q);`))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.n'), v(plc, 'MAIN.same'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c')]).toEqual([true, 7, true, false, false])
  })

  it('binds a reference to a structure that extends the one it is declared for', () => {
    const src = `TYPE ST_Base : STRUCT nId : INT; END_STRUCT END_TYPE\nTYPE ST_Wide EXTENDS ST_Base : STRUCT fValue : REAL; END_STRUCT END_TYPE\nTYPE ST_Else : STRUCT nId : INT; END_STRUCT END_TYPE\n`
      + `FUNCTION_BLOCK FB_Mark\nVAR_IN_OUT io : ST_Base; END_VAR\nio.nId := io.nId + 1;\nEND_FUNCTION_BLOCK\n`
    const plc = good(src + prog('w : ST_Wide; r : REFERENCE TO ST_Base; m : FB_Mark;', 'r REF= w; r.nId := 5; m(io := w);'))
    expect([v(plc, 'MAIN.w.nId'), v(plc, 'MAIN.w.fValue')]).toEqual([6, 0])
    expect(errors(run(src + prog('e : ST_Else; m : FB_Mark;', 'm(io := e);')))[0]).toMatch(/"io" needs a variable of type ST_Base, but this is ST_Else/)
  })

  it('sets up every element of an array of function blocks with the same FB_init values', () => {
    const plc = good(`FUNCTION_BLOCK FB_Slot\nVAR nSize : INT; pOwner : POINTER TO INT; END_VAR\nMETHOD FB_init : BOOL\nVAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; size : INT; owner : POINTER TO INT; END_VAR\nnSize := size; pOwner := owner;\nEND_METHOD\nEND_FUNCTION_BLOCK\n`
      + prog('own : INT := 3; slots : ARRAY[0..2] OF FB_Slot(4, ADR(own)); total : INT; same : BOOL;', 'total := slots[0].nSize + slots[1].nSize + slots[2].nSize; same := slots[2].pOwner = ADR(own);'))
    expect([v(plc, 'MAIN.total'), v(plc, 'MAIN.same')]).toEqual([12, true])
  })

  it('tells what is known about a variable with __VARINFO', () => {
    const plc = good('TYPE ST_Cfg : STRUCT a : INT; b : LREAL; END_STRUCT END_TYPE\n' + prog(`info : __SYSTEM.VAR_INFO; cfg : ST_Cfg; list : ARRAY[1..5] OF WORD; flag : BOOL; ref : REFERENCE TO ST_Cfg;
      s1, s2, s3, s4, tn : STRING; c1, c2, bc : DWORD; n, bits, bitNo : DINT; area : __SYSTEM.MEMORY_AREA; addr, addr2, none : DWORD;`, `
      info := __VARINFO(cfg); s1 := info.Symbol; tn := info.TypeName; c1 := info.TypeClass; bits := info.BitSize; area := info.MemoryArea; addr := info.ByteAddress;
      info := __VARINFO(cfg); addr2 := info.ByteAddress;
      info := __VARINFO(list); s2 := info.Symbol; c2 := info.TypeClass; n := UDINT_TO_DINT(info.NumElements); bc := info.BaseTypeClass;
      info := __VARINFO(cfg.b); s3 := info.Symbol;
      info := __VARINFO(flag); bitNo := info.BitNo;
      info := __VARINFO(ref); s4 := info.Symbol; none := info.ByteAddress;`))
    expect([v(plc, 'MAIN.s1'), v(plc, 'MAIN.tn'), v(plc, 'MAIN.c1'), v(plc, 'MAIN.bits'), v(plc, 'MAIN.area')]).toEqual(['cfg', 'ST_Cfg', 28, 128, 1])
    expect([v(plc, 'MAIN.s2'), v(plc, 'MAIN.c2'), v(plc, 'MAIN.n'), v(plc, 'MAIN.bc'), v(plc, 'MAIN.s3'), v(plc, 'MAIN.bitNo'), v(plc, 'MAIN.s4')]).toEqual(['list', 26, 5, 3, 'b', 0, 'ref'])
    expect(v(plc, 'MAIN.addr')).toBe(v(plc, 'MAIN.addr2'))
    expect(v(plc, 'MAIN.addr')).not.toBe(0)
    expect(v(plc, 'MAIN.none')).toBe(0)       // a reference that is not bound has no place
  })
})

describe('FB_init of a function block that extends another', () => {
  it('runs the FB_init of the base first, with the same values', () => {
    const plc = good(`FUNCTION_BLOCK FB_Object
VAR_OUTPUT nParent : INT; sTrace : STRING; END_VAR
METHOD FB_init : BOOL
VAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; ParentId : INT; END_VAR
nParent := ParentId; sTrace := CONCAT(sTrace, 'object ');
END_METHOD
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_Component EXTENDS FB_Object
METHOD FB_init : BOOL
VAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; Parent : INT; nExtra : INT; END_VAR
sTrace := CONCAT(sTrace, CONCAT('component', INT_TO_STRING(nExtra)));
END_METHOD
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_Valve EXTENDS FB_Component
END_FUNCTION_BLOCK
` + prog('a : FB_Component(7, 2); b : FB_Valve(9, 3); c : FB_Object(4); list : ARRAY[1..2] OF FB_Component(5, 1); n : INT;', 'n := list[2].nParent;'))
    expect([v(plc, 'MAIN.a.nParent'), v(plc, 'MAIN.a.sTrace')]).toEqual([7, 'object component2'])
    expect([v(plc, 'MAIN.b.nParent'), v(plc, 'MAIN.b.sTrace')]).toEqual([9, 'object component3'])
    expect([v(plc, 'MAIN.c.nParent'), v(plc, 'MAIN.c.sTrace'), v(plc, 'MAIN.n')]).toEqual([4, 'object ', 5])
  })
})

describe('a pointer through the bytes of one variable', () => {
  it('reads a string byte by byte, as a checksum does', () => {
    const plc = good(`FUNCTION ByteSum : UINT\nVAR_INPUT In : STRING(40); END_VAR\nVAR p, q : POINTER TO BYTE; i : INT; END_VAR\np := ADR(In);\nFOR i := 0 TO LEN(In) - 1 DO\n  q := p + INT_TO_UINT(i);\n  ByteSum := ByteSum + q^;\nEND_FOR\nEND_FUNCTION\n`
      + prog(`s : STRING(10) := 'pump'; p : POINTER TO BYTE; first, third, viaIndex : BYTE; sum : UINT; d : DWORD := 16#11223344; pd : POINTER TO BYTE; lo, hi : BYTE;
      pw : POINTER TO WORD; w : WORD; back, same, moved : BOOL;`, `
      sum := ByteSum('AB');
      p := ADR(s); first := p^; third := (p + 2)^; viaIndex := p[3];
      (p + 1)^ := 16#55;                 // 'U'
      p[4] := 16#73;                     // an s at the end, where the zero was: the next byte is still zero
      pd := ADR(d); lo := pd^; hi := pd[3];
      pd[1] := 16#AA;
      pw := ADR(d); pw := pw + 2; w := pw^;
      back := (p + 3) - 3 = p; same := p + 2 = ADR(s) + 2; moved := p + 2 <> p;`))
    expect([v(plc, 'MAIN.sum'), v(plc, 'MAIN.first'), v(plc, 'MAIN.third'), v(plc, 'MAIN.viaIndex')]).toEqual([65 + 66, 0x70, 0x6d, 0x70])
    expect([v(plc, 'MAIN.s'), v(plc, 'MAIN.lo'), v(plc, 'MAIN.hi'), v(plc, 'MAIN.d'), v(plc, 'MAIN.w')]).toEqual(['pUmps', 0x44, 0x11, 0x1122aa44, 0x1122])
    expect([v(plc, 'MAIN.back'), v(plc, 'MAIN.same'), v(plc, 'MAIN.moved')]).toEqual([true, true, true])
  })

  it('reaches into a structure and stops at its end', () => {
    const src = 'TYPE ST_Rec : STRUCT a : BYTE; b : BYTE; n : UINT; END_STRUCT END_TYPE\n'
    const plc = good(src + prog('r : ST_Rec; p : POINTER TO BYTE; pn : POINTER TO UINT; n : UINT;', 'r.b := 9; r.n := 16#1234; p := ADR(r); p[0] := 7; n := p[1] + p[2]; pn := ADR(r) + 2; pn^ := pn^ + 1;'))
    expect([v(plc, 'MAIN.r.a'), v(plc, 'MAIN.n'), v(plc, 'MAIN.r.n')]).toEqual([7, 9 + 0x34, 0x1235])
    const over = run(src + prog('r : ST_Rec; p : POINTER TO BYTE; x : BYTE;', 'p := ADR(r); x := p[4];'))
    over.scan()
    expect(over.fault?.msg).toMatch(/4 bytes into a variable of 4 bytes/)
    const far = run(src + prog('r : ST_Rec; p : POINTER TO BYTE;', 'p := ADR(r) + 9;'))
    far.scan()
    expect(far.fault?.msg).toMatch(/moved 9 bytes from the start of a variable that has 4 bytes/)
  })
})

describe('library versions', () => {
  it('compares the version constant TwinCAT generates for a library', () => {
    const plc = good(`{attribute 'linkalways'}\nVAR_GLOBAL CONSTANT\n  stLibVersion_Mine : ST_LibVersion := (iMajor := 3, iMinor := 3, iBuild := 8, iRevision := 0, nFlags := 0, sVersion := '3.3.8.0');\nEND_VAR\n`
      + prog('a, b, c : DINT; s : STRING;', 'a := F_CmpLibVersion(stLibVersion_Mine, 3, 3, 8, 0); b := F_CmpLibVersion(stLibVersion_Mine, 3, 4, 0, 0); c := F_CmpLibVersion(stLibVersion_Mine, 3, 3, 7, 9); s := stLibVersion_Mine.sVersion;'))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.s')]).toEqual([0, -1, 1, '3.3.8.0'])
  })
})

describe('a program while it is being set up', () => {
  it('can be asked for a property by a block inside it', () => {
    const plc = good(`FUNCTION_BLOCK FB_Part\nVAR nCtx : INT; END_VAR\nMETHOD FB_init : BOOL\nVAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; ctx : INT; END_VAR\nnCtx := ctx;\nEND_METHOD\nEND_FUNCTION_BLOCK\n`
      + `FUNCTION_BLOCK FB_Logic\nVAR part : FB_Part(MAIN.Context); END_VAR\nEND_FUNCTION_BLOCK\n`
      + `PROGRAM MAIN\nVAR nBase : INT := 40; logic : FB_Logic; n : INT; END_VAR\nn := logic.part.nCtx;\nPROPERTY Context : INT\nGET\nContext := nBase + 2;\nEND_GET\nEND_PROPERTY\nEND_PROGRAM`)
    expect(v(plc, 'MAIN.n')).toBe(42)
  })
})

describe('FB_init with a reference', () => {
  it('hands the variable itself to an FB_init input that is a REFERENCE TO', () => {
    const src = `TYPE ST_Parts : STRUCT nCount : INT; END_STRUCT END_TYPE\nFUNCTION_BLOCK FB_Seq\nVAR parts : REFERENCE TO ST_Parts; END_VAR\nMETHOD FB_init : BOOL\nVAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; refParts : REFERENCE TO ST_Parts; END_VAR\nparts REF= refParts;\nEND_METHOD\nMETHOD Run\nparts.nCount := parts.nCount + 1;\nEND_METHOD\nEND_FUNCTION_BLOCK\n`
    const plc = good(src + prog('p : ST_Parts; seq : FB_Seq(p);', 'seq.Run();'), 3)
    expect(v(plc, 'MAIN.p.nCount')).toBe(3)
    expect(errors(run(src + prog('seq : FB_Seq(5);', '')))[0]).toMatch(/"refParts" of FB_init is a reference. It needs a variable/)
  })
})

describe('ARRAY[*]: an array of any size as VAR_IN_OUT', () => {
  const LIB = `FUNCTION Total : LREAL
VAR_IN_OUT a : ARRAY[*] OF LREAL; END_VAR
VAR i : DINT; END_VAR
FOR i := LOWER_BOUND(a, 1) TO UPPER_BOUND(a, 1) DO Total := Total + a[i]; END_FOR
END_FUNCTION
FUNCTION Fill : UDINT
VAR_IN_OUT a : ARRAY[*] OF BYTE; END_VAR
VAR_INPUT x : BYTE; END_VAR
VAR i : DINT; END_VAR
FOR i := LOWER_BOUND(a, 1) TO UPPER_BOUND(a, 1) DO a[i] := x; END_FOR
Fill := SIZEOF(a);
END_FUNCTION
FUNCTION Corner : INT
VAR_IN_OUT m : ARRAY[*, *] OF INT; END_VAR
Corner := m[UPPER_BOUND(m, 1), UPPER_BOUND(m, 2)] + m[LOWER_BOUND(m, 1), LOWER_BOUND(m, 2)];
END_FUNCTION
FUNCTION Outer : LREAL
VAR_IN_OUT a : ARRAY[*] OF LREAL; END_VAR
Outer := Total(a) * 2.0;
END_FUNCTION
FUNCTION Past : LREAL
VAR_IN_OUT a : ARRAY[*] OF LREAL; END_VAR
Past := a[UPPER_BOUND(a, 1) + 1];
END_FUNCTION
`
  it('reads and writes the array that is handed in, whatever its bounds', () => {
    const plc = good(LIB + prog(`small : ARRAY[1..3] OF LREAL := [1.5, 2.5, 3.0]; big : ARRAY[-2..2] OF LREAL := [1, 2, 3, 4, 5]; bytes : ARRAY[10..15] OF BYTE; grid : ARRAY[0..1, 5..7] OF INT := [1, 2, 3, 4, 5, 6];
      s1, s2, s3 : LREAL; n : UDINT; nCorner : INT; p : PVOID; q : PVOID; isNull : BOOL;`, `
      s1 := Total(small); s2 := Total(big); s3 := Outer(small);
      n := Fill(bytes, 7);
      nCorner := Corner(grid);
      p := SEL(TRUE, 0, ADR(bytes)); q := SEL(FALSE, 0, ADR(bytes)); isNull := q = 0;`))
    expect([v(plc, 'MAIN.s1'), v(plc, 'MAIN.s2'), v(plc, 'MAIN.s3'), v(plc, 'MAIN.n'), v(plc, 'MAIN.nCorner')]).toEqual([7, 15, 14, 6, 7])
    expect(v(plc, 'MAIN.bytes')).toEqual([7, 7, 7, 7, 7, 7])
    expect(v(plc, 'MAIN.isNull')).toBe(true)
  })

  it('stops at the bounds of that array, and refuses what cannot work', () => {
    const past = run(LIB + prog('a : ARRAY[1..3] OF LREAL; x : LREAL;', 'x := Past(a);'))
    expect(past.fault?.msg).toBe('Index 4 is outside a: the array that was handed in goes from 1 to 3')
    expect(errors(run(LIB + prog('a : ARRAY[1..3] OF INT; x : LREAL;', 'x := Total(a);')))[0]).toMatch(/"a" needs a variable of type/)
    expect(errors(run(LIB + prog('g : ARRAY[0..1, 0..1] OF LREAL; x : LREAL;', 'x := Total(g);')))[0]).toMatch(/"a" needs a variable of type/)
    expect(errors(run(prog('a : ARRAY[*] OF INT;', '')))[0]).toBe('a is an ARRAY[*], which has no size of its own. Only a VAR_IN_OUT can be one: the array that is handed in decides the size')
  })
})

describe('structures with function blocks inside', () => {
  const PARTS = `FUNCTION_BLOCK FB_Part
VAR nId : INT; rOwner : REFERENCE TO ST_Base; ipNothing : I_Any; END_VAR
METHOD FB_init : BOOL
VAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; ip : I_Any; owner : REFERENCE TO ST_Base; id : INT; END_VAR
nId := id; rOwner REF= owner; ipNothing := ip;
END_METHOD
METHOD OwnerTag : INT
IF __ISVALIDREF(rOwner) THEN OwnerTag := rOwner.nTag; ELSE OwnerTag := -1; END_IF
END_METHOD
END_FUNCTION_BLOCK
INTERFACE I_Any
END_INTERFACE
PROGRAM NO
VAR Obj : I_Any; nSeen : INT; END_VAR
END_PROGRAM
TYPE ST_Base : STRUCT
  nTag : INT := 7;
  fbSelf : FB_Part(NO.Obj, THIS^, 1);
END_STRUCT END_TYPE
TYPE ST_Wide EXTENDS ST_Base : STRUCT
  fbMore : FB_Part(NO.Obj, THIS^, nTag + 1);
  nTwice : INT := nTag * 2;
  aParts : ARRAY[1..2] OF FB_Part(NO.Obj, THIS^, 9);
END_STRUCT END_TYPE
`
  it('gives members their FB_init values, with the structure itself and its earlier members at hand', () => {
    const plc = good(PARTS + prog('w : ST_Wide; a, b, c, d, e, f : INT; list : ARRAY[0..1] OF ST_Wide;', `
      a := w.fbSelf.nId; b := w.fbMore.nId; c := w.nTwice; d := w.aParts[2].nId;
      w.nTag := 30; e := w.fbSelf.OwnerTag() + w.fbMore.OwnerTag();
      list[1].nTag := 5; f := list[1].fbMore.OwnerTag() + list[0].fbMore.OwnerTag();`) + '\nVAR_GLOBAL\n  gWide : ST_Wide;\nEND_VAR')
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.d'), v(plc, 'MAIN.e'), v(plc, 'MAIN.f')]).toEqual([1, 8, 14, 9, 60, 12])
    expect(errors(run('TYPE ST_X : STRUCT p : FB_Need; END_STRUCT END_TYPE\nFUNCTION_BLOCK FB_Need\nMETHOD FB_init : BOOL\nVAR_INPUT bInitRetains : BOOL; bInCopyCode : BOOL; n : INT; END_VAR\nEND_METHOD\nEND_FUNCTION_BLOCK\n' + prog('x : ST_X;', '')))[0]).toMatch(/FB_Need needs start values for FB_init/)
  })

  it('binds, asks about and passes on a REFERENCE TO member', () => {
    const plc = good(`TYPE ST_Sel : STRUCT sName : STRING(10); rValue : REFERENCE TO LREAL; END_STRUCT END_TYPE\n` + prog(`sel : ARRAY[0..1] OF ST_Sel; fA : LREAL := 1.5; fB : LREAL := 2.5; r2 : REFERENCE TO LREAL; none : REFERENCE TO LREAL;
      ok0, ok1, after : BOOL; sum : LREAL; copy : ST_Sel;`, `
      ok0 := __ISVALIDREF(sel[0].rValue);
      sel[0].rValue REF= fA; sel[1].rValue REF= fB;
      ok1 := __ISVALIDREF(sel[0].rValue);
      sel[0].rValue := sel[0].rValue + 10.0;
      sum := sel[0].rValue + sel[1].rValue;
      r2 REF= sel[1].rValue; r2 := 7.0;
      copy := sel[0];
      sel[1].rValue REF= none; after := __ISVALIDREF(sel[1].rValue);`))
    expect([v(plc, 'MAIN.ok0'), v(plc, 'MAIN.ok1'), v(plc, 'MAIN.fA'), v(plc, 'MAIN.sum'), v(plc, 'MAIN.fB'), v(plc, 'MAIN.after')]).toEqual([false, true, 11.5, 14, 7, false])
    const unbound = run(`TYPE ST_Sel : STRUCT rValue : REFERENCE TO LREAL; END_STRUCT END_TYPE\n` + prog('s : ST_Sel; x : LREAL;', 'x := s.rValue;'))
    unbound.scan()
    expect(unbound.fault?.msg).toMatch(/The reference rValue is not bound/)
  })

  it('lets a start value read a program that is set up later', () => {
    const plc = good(`PROGRAM Late\nVAR nBase : INT := 40; fbT : TON; END_VAR\nEND_PROGRAM\nFUNCTION_BLOCK FB_Reads\nVAR n : INT := Late.nBase + 2; END_VAR\nEND_FUNCTION_BLOCK\n` + prog('r : FB_Reads; x : INT;', 'x := r.n;') + '\nVAR_GLOBAL\n  gEarly : INT := Late.nBase;\nEND_VAR')
    expect([v(plc, 'MAIN.x'), v(plc, 'gEarly')]).toEqual([42, 40])
  })
})

describe('a pointer to a structure inside a larger one', () => {
  it('reaches the structures that lie one after the other, and writes into them', () => {
    const plc = good(`TYPE ST_In : STRUCT State : UINT; END_STRUCT END_TYPE
TYPE ST_Wc : STRUCT WcState : BOOL; END_STRUCT END_TYPE
TYPE ST_Unit : STRUCT WcState : ST_Wc; InfoData : ST_In; END_STRUCT END_TYPE
TYPE ST_Tasks : STRUCT unreferenced : ST_Unit; PlcTask1 : ST_Unit; END_STRUCT END_TYPE
TYPE ST_Units : STRUCT _default : ST_Tasks; END_STRUCT END_TYPE
` + prog('all : ST_Units; p, q : POINTER TO ST_Unit; copy : ST_Unit; i, n, seen, after : UINT; bad : BOOL;', `
      all._default.unreferenced.InfoData.State := 8; all._default.PlcTask1.WcState.WcState := TRUE; all._default.PlcTask1.InfoData.State := 1;
      p := ADR(all); n := SIZEOF(all) / SIZEOF(ST_Unit);
      seen := 0; bad := FALSE;
      FOR i := 0 TO n - 1 DO
        q := p + i * SIZEOF(ST_Unit);
        copy := q^;
        seen := seen + copy.InfoData.State;
        bad := bad OR q^.WcState.WcState;
      END_FOR
      q^.InfoData.State := 100;
      after := all._default.PlcTask1.InfoData.State;`))
    expect([v(plc, 'MAIN.n'), v(plc, 'MAIN.seen'), v(plc, 'MAIN.bad'), v(plc, 'MAIN.after')]).toEqual([2, 9, true, 100])
  })
})

describe('inputs of type ANY_INT and its relatives', () => {
  const FNS = `FUNCTION F_Size : DINT\nVAR_INPUT n : ANY_INT; END_VAR\nF_Size := n.diSize;\nEND_FUNCTION
FUNCTION F_Class : TYPE_CLASS\nVAR_INPUT x : ANY_NUM; END_VAR\nF_Class := x.TypeClass;\nEND_FUNCTION
FUNCTION F_Bits : DINT\nVAR_INPUT b : ANY_BIT; END_VAR\nF_Bits := b.diSize * 8;\nEND_FUNCTION
FUNCTION F_Text : DINT\nVAR_INPUT s : ANY_STRING; END_VAR\nF_Text := s.diSize;\nEND_FUNCTION
FUNCTION F_Set : BOOL\nVAR_INPUT n : ANY_INT; END_VAR\nVAR p : POINTER TO UINT; END_VAR\np := n.pValue; p^ := 77;\nEND_FUNCTION
`
  it('take the variables of their kind and tell what they are', () => {
    const plc = good(FNS + prog('u : ULINT; i : INT; r : REAL; w : WORD; s : STRING(20); a, b, c, d : DINT; k1, k2 : TYPE_CLASS; target : UINT;', `
      a := F_Size(u); b := F_Size(i); k1 := F_Class(r); k2 := F_Class(i); c := F_Bits(w); d := F_Text(s);
      F_Set(target);`))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.k1'), v(plc, 'MAIN.k2'), v(plc, 'MAIN.c'), v(plc, 'MAIN.d'), v(plc, 'MAIN.target')]).toEqual([8, 2, 14, 7, 16, 21, 77])
  })

  it('refuse a variable of another kind', () => {
    expect(errors(run(FNS + prog('r : REAL; a : DINT;', 'a := F_Size(r);')))[0]).toMatch(/An input of type ANY_INT takes a whole number \(SINT to ULINT\), but this is REAL/)
    expect(errors(run(FNS + prog('i : INT; a : DINT;', 'a := F_Bits(i);')))[0]).toMatch(/An input of type ANY_BIT takes BYTE, WORD, DWORD or LWORD, but this is INT/)
    expect(errors(run(FNS + prog('i : INT; a : DINT;', 'a := F_Text(i);')))[0]).toMatch(/An input of type ANY_STRING takes STRING or WSTRING/)
  })
})

describe('subrange types and references that calls return', () => {
  it('starts a variable of a subrange type at the lower limit', () => {
    const plc = good(`VAR_GLOBAL CONSTANT\n  MAX_ITEMS : UINT := 8;\nEND_VAR\nTYPE ST_Pick : STRUCT nSlot : UINT(2..MAX_ITEMS); nPlain : UINT; END_STRUCT END_TYPE\n` + prog('a : UINT(1..MAX_ITEMS); b : INT(-5..5); c : INT(0..9); d : USINT(3..4) := 4; st : ST_Pick; list : ARRAY[1..8] OF INT; x : INT; turns : ARRAY[1..3] OF UINT(1..MAX_ITEMS); grid : ARRAY[0..1, 0..1] OF INT(5..6);', 'list[a] := 7; x := list[1];'))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.d'), v(plc, 'MAIN.st.nSlot'), v(plc, 'MAIN.st.nPlain'), v(plc, 'MAIN.x')]).toEqual([1, -5, 0, 4, 2, 0, 7])
    expect([v(plc, 'MAIN.turns'), v(plc, 'MAIN.grid[1,1]')]).toEqual([[1, 1, 1], 5])
  })

  it('lets a method return no reference, and faults only when it is used', () => {
    const LIST = `FUNCTION_BLOCK FB_Item
VAR_INPUT n : INT; sName : STRING; END_VAR
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_List
VAR Items : ARRAY[1..3] OF FB_Item; END_VAR
METHOD Find : REFERENCE TO FB_Item
VAR_INPUT Name : STRING; END_VAR
VAR i : INT; END_VAR
FOR i := 1 TO 3 DO
  IF Items[i].sName = Name THEN Find REF= Items[i]; RETURN; END_IF
END_FOR
END_METHOD
METHOD Pass : REFERENCE TO FB_Item
VAR_INPUT Name : STRING; END_VAR
Pass REF= Find(Name);
END_METHOD
END_FUNCTION_BLOCK
`
    const plc = good(LIST + prog('list : FB_List; r : REFERENCE TO FB_Item; a : INT; found, none, direct : BOOL;', `
      list.Items[2].sName := 'two'; list.Items[2].n := 22;
      r REF= list.Pass('two'); found := __ISVALIDREF(r); a := r.n;
      r REF= list.Pass('nine'); none := NOT __ISVALIDREF(r);
      direct := __ISVALIDREF(list.Find('two')) AND NOT __ISVALIDREF(list.Find('nine'));`))
    expect([v(plc, 'MAIN.found'), v(plc, 'MAIN.a'), v(plc, 'MAIN.none'), v(plc, 'MAIN.direct')]).toEqual([true, 22, true, true])
    const used = run(LIST + prog('list : FB_List; a : INT;', `a := list.Find('nine').n;`))
    used.scan()
    expect(used.fault?.msg).toMatch(/Find returned a reference that is not bound to a variable/)
  })

  it('reads the type classes through IBaseLibrary, and starts a BIT at 1', () => {
    const plc = good(`TYPE ST_Flags : STRUCT bOn : BIT := 1; bOff : BIT := 0; END_STRUCT END_TYPE\n` + prog('k1, k2 : TYPE_CLASS; f : ST_Flags; a, b : BOOL;', 'k1 := IBaseLibrary.TYPE_INT; k2 := IBaseLibrary.TypeClass.TYPE_LREAL; a := f.bOn; b := f.bOff;'))
    expect([v(plc, 'MAIN.k1'), v(plc, 'MAIN.k2'), v(plc, 'MAIN.a'), v(plc, 'MAIN.b')]).toEqual([7, 15, true, false])
  })
})

describe("{attribute 'instance-path'}", () => {
  it('gives a function block the path of the instance it is, with the project name in front', () => {
    const src = `FUNCTION_BLOCK FB_Named
VAR
  {attribute 'instance-path'}
  {attribute 'noinit'}
  sPath : STRING(60);
END_VAR
METHOD Path : STRING(60)
Path := sPath;
END_METHOD
END_FUNCTION_BLOCK
FUNCTION_BLOCK FB_Special EXTENDS FB_Named
END_FUNCTION_BLOCK
TYPE ST_Cell : STRUCT fbInside : FB_Named; n : INT; END_STRUCT END_TYPE
` + prog('fbPump : FB_Named; fbOther : FB_Special; aFb : ARRAY[1..2] OF FB_Named; stCell : ST_Cell; a, b, c, d, sProject : STRING(60);', `
      a := fbPump.Path(); b := fbOther.Path(); c := aFb[2].Path(); d := stCell.fbInside.Path();
      sProject := TwinCAT_SystemInfoVarList._AppInfo.ProjectName;`) + '\nVAR_GLOBAL\n  gfbShared : FB_Named;\nEND_VAR'
    const plc = new Plc([{ name: 'MAIN.st', text: src }], { projectName: 'Line1' })
    expect(plc.diags.filter(d => d.severity === 'error')).toEqual([])
    plc.scan()
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.d'), v(plc, 'MAIN.sProject')]).toEqual(['Line1.MAIN.fbPump', 'Line1.MAIN.fbOther', 'Line1.MAIN.aFb[2]', 'Line1.MAIN.stCell.fbInside', 'Line1'])
    expect(String(v(plc, 'gfbShared.sPath'))).toMatch(/^Line1\.(\w+\.)?gfbShared$/)
    plc.reset(); plc.scan()
    expect(v(plc, 'MAIN.a')).toBe('Line1.MAIN.fbPump')
  })
})

describe("{attribute 'pack_mode'}", () => {
  it('lays a structure out without gaps, or with gaps of at most the given size', () => {
    const plc = good(`{attribute 'pack_mode' := '1'}
TYPE ST_Packed : STRUCT b : BYTE; d : DINT; w : INT; l : LREAL; END_STRUCT END_TYPE
{attribute 'pack_mode' := '2'}
TYPE ST_Two : STRUCT b : BYTE; d : DINT; l : LREAL; END_STRUCT END_TYPE
TYPE ST_Natural : STRUCT b : BYTE; d : DINT; w : INT; l : LREAL; END_STRUCT END_TYPE
TYPE ST_Outer : STRUCT b : BYTE; p : ST_Packed; END_STRUCT END_TYPE
` + prog('p : ST_Packed; raw : ARRAY[0..14] OF BYTE; back : ST_Packed; s1, s2, s3, s4 : UDINT; b1, b5 : BYTE;', `
      s1 := SIZEOF(ST_Packed); s2 := SIZEOF(ST_Two); s3 := SIZEOF(ST_Natural); s4 := SIZEOF(ST_Outer);
      p.b := 16#11; p.d := 16#55443322; p.w := 16#7766; p.l := 1.5;
      MEMCPY(ADR(raw), ADR(p), SIZEOF(p)); b1 := raw[1]; b5 := raw[5];
      MEMCPY(ADR(back), ADR(raw), SIZEOF(back));`))
    expect([v(plc, 'MAIN.s1'), v(plc, 'MAIN.s2'), v(plc, 'MAIN.s3'), v(plc, 'MAIN.s4'), v(plc, 'MAIN.b1'), v(plc, 'MAIN.b5')]).toEqual([15, 14, 24, 16, 0x22, 0x66])
    expect([v(plc, 'MAIN.back.d'), v(plc, 'MAIN.back.w'), v(plc, 'MAIN.back.l')]).toEqual([0x55443322, 0x7766, 1.5])
  })
})
