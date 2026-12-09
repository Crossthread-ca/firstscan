// The libraries in src/engine/libs: FirstScan's own versions of everyday Beckhoff blocks.
import { describe, expect, it } from 'vitest'
import { Plc, type PlcOptions } from '../src/engine/plc'
import { formatString } from '../src/engine/libs/natives'
import { LIBRARIES, librariesFor } from '../src/engine/libs'

// Wednesday 9 December 2026, 14:30:05.250 UTC; local time is one hour ahead
const START = Date.UTC(2026, 11, 9, 14, 30, 5, 250)
const OPTS: PlcOptions = { cycleMs: 10, startTime: START, utcOffsetMinutes: 60 }

function run(src: string, cycles = 1, opts: PlcOptions = OPTS) {
  const plc = new Plc([{ name: 'MAIN.st', text: src }], opts)
  if (plc.ok) for (let i = 0; i < cycles; i++) if (!plc.scan()) break
  return plc
}
const errors = (plc: Plc) => plc.diags.filter(d => d.severity === 'error').map(d => d.msg)
const v = (plc: Plc, path: string) => {
  const s = plc.lookup(path)
  if (!s) throw new Error(`no symbol ${path}`)
  return s.get()
}
const prog = (decl: string, body: string) => `PROGRAM MAIN\nVAR\n${decl}\nEND_VAR\n${body}\nEND_PROGRAM\n`
function good(src: string, cycles = 1, opts: PlcOptions = OPTS) {
  const plc = run(src, cycles, opts)
  expect(errors(plc)).toEqual([])
  expect(plc.fault).toBeNull()
  return plc
}

describe('which libraries a project gets', () => {
  it('adds a library only when the project mentions one of its names', () => {
    const names = (text: string) => librariesFor([{ text }]).map(l => l.file)
    expect(names('PROGRAM MAIN\nVAR t : TON; END_VAR\nEND_PROGRAM')).toEqual([])
    expect(names('VAR ts : TIMESTRUCT; END_VAR')).toEqual(['(Tc2_Utilities)'])
    expect(names('VAR ax : AXIS_REF; END_VAR')).toEqual(['(Tc2_MC2)'])
    expect(names('x := mc_positive_direction; s := F_STRING(a);')).toEqual(['(Tc2_Utilities)', '(Tc2_MC2)'])
  })

  it('every library compiles on its own', () => {
    for (const lib of LIBRARIES) {
      const first = [...lib.names][0]
      const plc = new Plc([{ name: 'MAIN.st', text: `PROGRAM MAIN\nVAR\nEND_VAR\n// ${first}\nEND_PROGRAM` }])
      expect(plc.diags.filter(d => d.severity === 'error').map(d => d.msg), lib.file).toEqual([])
    }
  })

  it('accepts the name of the library in front', () => {
    const plc = good(prog('pwr : Tc2_MC2.MC_Power; ax : Tc2_MC2.AXIS_REF; leap : BOOL; s : STRING;', `
      pwr(Axis := ax, Enable := TRUE);
      leap := Tc2_Utilities.F_YearIsLeapYear(2028);
      s := Tc2_Utilities.DWORD_TO_HEXSTR(255, 4, FALSE);`))
    expect([v(plc, 'MAIN.pwr.Status'), v(plc, 'MAIN.leap'), v(plc, 'MAIN.s')]).toEqual([true, true, '00FF'])
  })

  it('lets a project use the same name for something of its own', () => {
    const plc = good(`FUNCTION F_YearIsLeapYear : INT\nVAR_INPUT wYear : WORD; END_VAR\nF_YearIsLeapYear := 7;\nEND_FUNCTION\n` + prog('n : INT;', 'n := F_YearIsLeapYear(2024);'))
    expect(v(plc, 'MAIN.n')).toBe(7)
  })
})

describe('numbers as text', () => {
  it('writes hexadecimal, decimal, binary and octal with a minimum number of digits', () => {
    const plc = good(prog('a, b, c, d, e, f, g : STRING;', `
      a := DWORD_TO_HEXSTR(16#BEEF, 8, FALSE);
      b := DWORD_TO_HEXSTR(16#BEEF, 0, TRUE);
      c := BYTE_TO_HEXSTR(10, 2, FALSE);
      d := DWORD_TO_DECSTR(42, 5);
      e := BYTE_TO_BINSTR(5, 8);
      f := WORD_TO_OCTSTR(8, 0);
      g := LWORD_TO_HEXSTR(16#1FFFFFFFFF, 0, FALSE);`))
    expect(v(plc, 'MAIN.a')).toBe('0000BEEF')
    expect(v(plc, 'MAIN.b')).toBe('beef')
    expect(v(plc, 'MAIN.c')).toBe('0A')
    expect(v(plc, 'MAIN.d')).toBe('00042')
    expect(v(plc, 'MAIN.e')).toBe('00000101')
    expect(v(plc, 'MAIN.f')).toBe('10')
    expect(v(plc, 'MAIN.g')).toBe('1FFFFFFFFF')
  })

  it('does the Tc2_Math functions as documented', () => {
    const plc = good(prog('a, b, c : LREAL; d, e : DINT;', `
      a := LMOD(-400.56, 360.0);
      b := MODABS(-400.56, 360.0);
      c := LTRUNC(-2.8);
      d := MODTURNS(800.56, 360.0);
      e := MODTURNS(-400.56, 360.0);`))
    expect(v(plc, 'MAIN.a')).toBeCloseTo(-40.56, 9)
    expect(v(plc, 'MAIN.b')).toBeCloseTo(319.44, 9)
    expect(v(plc, 'MAIN.c')).toBe(-2)
    expect(v(plc, 'MAIN.d')).toBe(2)
    expect(v(plc, 'MAIN.e')).toBe(-2)
  })

  it('measures a string through a pointer', () => {
    const plc = good(prog("s : STRING(200) := 'twelve chars'; n : UDINT;", 'n := LEN2(ADR(s));'))
    expect(v(plc, 'MAIN.n')).toBe(12)
  })

  it('swaps bytes and converts BCD', () => {
    const plc = good(prog('a : WORD; b : DWORD; bcd : BCD_TO_DEC; dec : DEC_TO_BCD; bad : BCD_TO_DEC;', `
      a := HOST_TO_BE16(16#1234);
      b := BE32_TO_HOST(16#11223344);
      bcd(START := TRUE, BIN := 16#42);
      dec(START := TRUE, DIN := 42);
      bad(START := TRUE, BIN := 16#4A);`))
    expect(v(plc, 'MAIN.a')).toBe(0x3412)
    expect(v(plc, 'MAIN.b')).toBe(0x44332211)
    expect(v(plc, 'MAIN.bcd.DOUT')).toBe(42)
    expect(v(plc, 'MAIN.dec.BOUT')).toBe(0x42)
    expect(v(plc, 'MAIN.bad.ERR')).toBe(true)
  })
})

describe('FB_FormatString', () => {
  const arg = (etype: number, n: number, s = '') => ({ etype, __n: n, __s: s })
  const INT = 7, DINT = 8, WORD = 2, BYTE = 1, LREAL = 5, REAL = 4, STRING = 12

  it('formats like the documentation says', () => {
    expect(formatString('%d items', [arg(DINT, 42)])).toEqual({ out: '42 items', err: 0 })
    expect(formatString('%5d|%-5d|%05d|%+d', [arg(INT, 42), arg(INT, 42), arg(INT, 42), arg(INT, 42)]).out).toBe('   42|42   |00042|+42')
    expect(formatString('%.3d', [arg(INT, -7)]).out).toBe('-007')
    expect(formatString('%x %X %#x %b %o', [arg(WORD, 255), arg(WORD, 255), arg(WORD, 255), arg(BYTE, 5), arg(BYTE, 8)]).out).toBe('ff FF 16#ff 101 10')
    expect(formatString('%u', [arg(INT, -1)]).out).toBe('65535')
    expect(formatString('%f|%.2f|%8.3f|%+.1f', [arg(LREAL, 1.5), arg(LREAL, 3.14159), arg(LREAL, -2.5), arg(REAL, 2)]).out).toBe('1.500000|3.14|  -2.500|+2.0')
    expect(formatString('%s and %.3s|%6s|%-6s|', [arg(STRING, 0, 'pump'), arg(STRING, 0, 'valve'), arg(STRING, 0, 'ab'), arg(STRING, 0, 'ab')]).out).toBe('pump and val|    ab|ab    |')
    expect(formatString('100 %% of %c', [arg(BYTE, 65)]).out).toBe('100 % of A')
    expect(formatString('%f', [arg(LREAL, Infinity)]).out).toBe('#INF')
  })

  it('reports a letter that does not suit the value, and a missing value', () => {
    expect(formatString('%d', [arg(LREAL, 1.5)])).toEqual({ out: '', err: 0x1001 })
    expect(formatString('%d %s', [arg(INT, 1), arg(INT, 2)])).toEqual({ out: '', err: 0x1002 })
    expect(formatString('%d %d', [arg(INT, 1)])).toEqual({ out: '', err: 0x4002 })
    expect(formatString('%e', [arg(LREAL, 1)])).toEqual({ out: '', err: 0x801 })
  })

  it('works as a function block with the F_ helpers', () => {
    const plc = good(prog('fmt : FB_FormatString; s : T_MaxString; n : INT := 3; bad : FB_FormatString;', `
      fmt(sFormat := 'Pump %d runs at %5.1f %% of %s (%#X)', arg1 := F_INT(n), arg2 := F_LREAL(87.46), arg3 := F_STRING('rated'), arg4 := F_WORD(255));
      s := fmt.sOut;
      bad(sFormat := '%s', arg1 := F_DINT(1));`))
    expect(v(plc, 'MAIN.s')).toBe('Pump 3 runs at  87.5 % of rated (16#FF)')
    expect(v(plc, 'MAIN.fmt.bError')).toBe(false)
    expect(v(plc, 'MAIN.bad.bError')).toBe(true)
    expect(v(plc, 'MAIN.bad.nErrId')).toBe(0x1001)
    expect(v(plc, 'MAIN.bad.sOut')).toBe('')
  })
})

describe('dates and times', () => {
  it('gives the system time and converts it', () => {
    const plc = good(prog('ft : T_FILETIME64; d : DT; ts : TIMESTRUCT; s : STRING(24); back : DT; ft2 : T_FILETIME; d2 : DT; dow : WORD;', `
      ft := F_GetSystemTime();
      d := FILETIME64_TO_DT(ft);
      ts := DT_TO_SYSTEMTIME(d);
      s := SYSTEMTIME_TO_STRING(ts);
      back := SYSTEMTIME_TO_DT(STRING_TO_SYSTEMTIME('2026-12-09-14:30:05.250'));
      ft2 := DT_TO_FILETIME(d);
      d2 := FILETIME_TO_DT(ft2);
      dow := F_GetDayOfWeek(d);`))
    const seconds = Math.floor(START / 1000)
    expect(v(plc, 'MAIN.d')).toBe(seconds)
    expect(v(plc, 'MAIN.ts.wYear')).toBe(2026)
    expect(v(plc, 'MAIN.ts.wMonth')).toBe(12)
    expect(v(plc, 'MAIN.ts.wDay')).toBe(9)
    expect(v(plc, 'MAIN.ts.wDayOfWeek')).toBe(3)
    expect(v(plc, 'MAIN.ts.wHour')).toBe(14)
    expect(v(plc, 'MAIN.s')).toBe('2026-12-09-14:30:05.000')
    expect(v(plc, 'MAIN.back')).toBe(seconds)
    expect(v(plc, 'MAIN.d2')).toBe(seconds)
    expect(v(plc, 'MAIN.dow')).toBe(3)
  })

  it('runs the clock at the speed of the scans', () => {
    // 300 scans of 10 ms: three seconds pass, whatever the computer's own clock does
    const plc = good(prog('lt : FB_LocalSystemTime; nt : NT_GetTime; go : BOOL; n : INT;', `
      n := n + 1;
      lt(bEnable := TRUE);
      go := n >= 299;
      nt(START := go);`), 301)
    expect(v(plc, 'MAIN.lt.bValid')).toBe(true)
    expect(v(plc, 'MAIN.lt.systemTime.wHour')).toBe(15)       // local time: one hour ahead of UTC
    expect(v(plc, 'MAIN.lt.systemTime.wMinute')).toBe(30)
    expect(v(plc, 'MAIN.lt.systemTime.wSecond')).toBe(8)
    expect(v(plc, 'MAIN.lt.systemTime.wMilliseconds')).toBe(250)
    expect(v(plc, 'MAIN.nt.BUSY')).toBe(false)
    expect(v(plc, 'MAIN.nt.TIMESTR.wSecond')).toBe(8)
  })

  it('keeps a clock that was set by the program', () => {
    const plc = good(prog('rtc1 : RTC; ex : RTC_EX2; p : TIMESTRUCT;', `
      p.wYear := 2030; p.wMonth := 1; p.wDay := 31; p.wHour := 23; p.wMinute := 59; p.wSecond := 58;
      rtc1(EN := TRUE, PDT := DT#2030-06-01-12:00:00);
      ex(EN := TRUE, PDT := p);`), 251)
    expect(v(plc, 'MAIN.rtc1.Q')).toBe(true)
    expect(v(plc, 'MAIN.rtc1.CDT')).toBe(Date.UTC(2030, 5, 1, 12, 0, 2) / 1000)
    expect(v(plc, 'MAIN.ex.CDT.wMonth')).toBe(2)        // 2.5 s later it is February
    expect(v(plc, 'MAIN.ex.CDT.wDay')).toBe(1)
    expect(v(plc, 'MAIN.ex.CDT.wSecond')).toBe(0)
  })

  it('knows the calendar', () => {
    const plc = good(prog('a, b : BOOL; d1, d2, doy, w1, w2, w3 : WORD; o : OTSTRUCT; t : TIME;', `
      a := F_YearIsLeapYear(2024); b := F_YearIsLeapYear(2100);
      w1 := F_GetWeekOfTheYear(DT#2026-12-09-12:00:00);
      w2 := F_GetWeekOfTheYear(DT#2027-01-01-00:00:00);     // a Friday: still week 53 of 2026
      w3 := F_GetWeekOfTheYear(DT#2024-12-30-00:00:00);     // a Monday: already week 1 of 2025
      d1 := F_GetMaxMonthDays(2024, 2); d2 := F_GetMaxMonthDays(2026, 2);
      doy := F_GetDOYOfYearMonthDay(2026, 3, 1);
      o := TIME_TO_OTSTRUCT(T#8D3H25M17S123MS);
      t := OTSTRUCT_TO_TIME(o);`))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b')]).toEqual([true, false])
    expect([v(plc, 'MAIN.d1'), v(plc, 'MAIN.d2'), v(plc, 'MAIN.doy')]).toEqual([29, 28, 60])
    expect([v(plc, 'MAIN.w1'), v(plc, 'MAIN.w2'), v(plc, 'MAIN.w3')]).toEqual([50, 53, 1])
    expect([v(plc, 'MAIN.o.wWeek'), v(plc, 'MAIN.o.wDay'), v(plc, 'MAIN.o.wHour'), v(plc, 'MAIN.o.wMilliseconds')]).toEqual([1, 1, 3, 123])
    expect(v(plc, 'MAIN.t')).toBe(((8 * 24 + 3) * 3600 + 25 * 60 + 17) * 1000 + 123)
  })

  it('reads and writes dotted addresses', () => {
    const plc = good(prog('ids : T_IPv4AddrArr; ip : T_IPv4Addr; net : T_AmsNetIdArr; id : T_AmsNetId;', `
      ids := F_ScanIPv4AddrIds('192.168.0.17');
      ip := F_CreateIPv4Addr(ids);
      net := F_ScanAmsNetIds('5.12.200.9.1.1');
      id := F_CreateAmsNetId(net);`))
    expect(v(plc, 'MAIN.ids')).toEqual([192, 168, 0, 17])
    expect(v(plc, 'MAIN.ip')).toBe('192.168.0.17')
    expect(v(plc, 'MAIN.net')).toEqual([5, 12, 200, 9, 1, 1])
    expect(v(plc, 'MAIN.id')).toBe('5.12.200.9.1.1')
  })
})

describe('FB_StringRingBuffer', () => {
  const decl = 'rb : FB_StringRingBuffer; buf : ARRAY[0..31] OF BYTE; a, b, c : STRING; ok1, ok2, ok3, ok4 : BOOL; n1, n2 : UDINT; size : UDINT; step : INT;'

  it('gives the strings back in the order they were put in', () => {
    const plc = good(prog(decl, `
      IF step = 0 THEN
        rb(pBuffer := ADR(buf), cbBuffer := SIZEOF(buf));
        rb.A_AddTail(putValue := 'first'); ok1 := rb.bOk;
        rb.A_AddTail(putValue := 'second'); ok2 := rb.bOk;
        n1 := rb.nCount; size := rb.cbSize;
        rb.A_GetHead(); a := rb.getValue;
        rb.A_RemoveHead(); b := rb.getValue;
        rb.A_RemoveHead(); c := rb.getValue;
        rb.A_RemoveHead(); ok3 := rb.bOk;
        n2 := rb.nCount;
        step := 1;
      END_IF`), 2)
    expect([v(plc, 'MAIN.ok1'), v(plc, 'MAIN.ok2'), v(plc, 'MAIN.ok3')]).toEqual([true, true, false])
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c')]).toEqual(['first', 'first', 'second'])
    expect([v(plc, 'MAIN.n1'), v(plc, 'MAIN.n2')]).toEqual([2, 0])
    expect(v(plc, 'MAIN.size')).toBe(5 + 5 + 6 + 5)       // each entry: its text, one byte, and four for its length
  })

  it('refuses a string when full, or drops the oldest when told to overwrite', () => {
    const body = (overwrite: string) => `
      IF step = 0 THEN
        rb(pBuffer := ADR(buf), cbBuffer := SIZEOF(buf), bOverwrite := ${overwrite});
        rb.A_AddTail(putValue := '0123456789'); ok1 := rb.bOk;
        rb.A_AddTail(putValue := 'abcdefghij'); ok2 := rb.bOk;
        rb.A_AddTail(putValue := 'ABCDEFGHIJ'); ok3 := rb.bOk;
        n1 := rb.nCount;
        rb.A_GetHead(); a := rb.getValue;
        step := 1;
      END_IF`
    const full = good(prog(decl, body('FALSE')))
    expect([v(full, 'MAIN.ok1'), v(full, 'MAIN.ok2'), v(full, 'MAIN.ok3'), v(full, 'MAIN.n1'), v(full, 'MAIN.a')]).toEqual([true, true, false, 2, '0123456789'])
    const over = good(prog(decl, body('TRUE')))
    expect([v(over, 'MAIN.ok3'), v(over, 'MAIN.n1'), v(over, 'MAIN.a')]).toEqual([true, 2, 'abcdefghij'])
  })

  it('needs a buffer, and each block has its own', () => {
    const plc = good(prog('one, two, none : FB_StringRingBuffer; buf1, buf2 : ARRAY[0..99] OF BYTE; n1, n2 : UDINT; bad : BOOL;', `
      one(pBuffer := ADR(buf1), cbBuffer := SIZEOF(buf1)); two(pBuffer := ADR(buf2), cbBuffer := SIZEOF(buf2));
      one.A_Reset(); two.A_Reset();
      one.A_AddTail(putValue := 'x'); one.A_AddTail(putValue := 'y'); two.A_AddTail(putValue := 'z');
      n1 := one.nCount; n2 := two.nCount;
      none.A_AddTail(putValue := 'lost'); bad := none.bOk;`))
    expect([v(plc, 'MAIN.n1'), v(plc, 'MAIN.n2'), v(plc, 'MAIN.bad')]).toEqual([2, 1, false])
  })
})

describe('FB_BasicPID', () => {
  it('is a plain P controller without Tn and Tv', () => {
    const plc = good(prog('pid : FB_BasicPID;', 'pid(fSetpointValue := 50.0, fActualValue := 40.0, fCtrlCycleTime := 0.01, fKp := 2.0);'), 5)
    expect(v(plc, 'MAIN.pid.fCtrlOutput')).toBeCloseTo(20, 9)
    expect(v(plc, 'MAIN.pid.nErrorStatus')).toBe(0)
  })

  it('integrates a constant error at Kp / Tn per second', () => {
    // error 10, Kp 2, Tn 4 s: the I part grows by 5 per second
    const plc = good(prog('pid : FB_BasicPID;', 'pid(fSetpointValue := 10.0, fActualValue := 0.0, fCtrlCycleTime := 0.01, fKp := 2.0, fTn := 4.0);'), 200)
    expect(v(plc, 'MAIN.pid.fCtrlOutput')).toBeCloseTo(20 + 5 * 2, 6)
  })

  it('answers a step with a D kick that dies away with Td', () => {
    const plc = good(prog('pid : FB_BasicPID; n : INT; sp : LREAL; kick, later : LREAL;', `
      n := n + 1;
      IF n > 10 THEN sp := 1.0; END_IF
      pid(fSetpointValue := sp, fActualValue := 0.0, fCtrlCycleTime := 0.01, fKp := 1.0, fTv := 0.5, fTd := 0.1);
      IF n = 11 THEN kick := pid.fCtrlOutput; END_IF
      IF n = 61 THEN later := pid.fCtrlOutput; END_IF`), 70)
    expect(v(plc, 'MAIN.kick')).toBeCloseTo(1 + 0.5 / 0.11, 6)                 // P plus Kp * Tv / (Td + T)
    expect(v(plc, 'MAIN.later')).toBeLessThan(1.05)                           // half a second later the kick is gone
    expect(v(plc, 'MAIN.later')).toBeGreaterThan(1.0)
  })

  it('controls a simple tank to its setpoint', () => {
    const plc = good(prog('pid : FB_BasicPID; level : LREAL; flow : LREAL;', `
      pid(fSetpointValue := 60.0, fActualValue := level, fCtrlCycleTime := 0.01, fKp := 4.0, fTn := 2.0);
      flow := LIMIT(0.0, pid.fCtrlOutput, 100.0);
      level := level + (flow - level * 0.5) * 0.01;`), 6000)
    expect(v(plc, 'MAIN.level')).toBeCloseTo(60, 1)
  })

  it('reports parameters that are not allowed, and resets', () => {
    const plc = good(prog('a, b, c : FB_BasicPID;', `
      a(fSetpointValue := 1.0, fCtrlCycleTime := 0.0, fKp := 1.0);
      b(fSetpointValue := 1.0, fCtrlCycleTime := 0.01, fKp := 1.0, fTn := -1.0);
      c(fSetpointValue := 1.0, fCtrlCycleTime := 0.01, fKp := 1.0, fTn := 1.0, bReset := TRUE);`), 3)
    expect([v(plc, 'MAIN.a.nErrorStatus'), v(plc, 'MAIN.b.nErrorStatus'), v(plc, 'MAIN.c.nErrorStatus')]).toEqual([2, 1, 0])
    expect(v(plc, 'MAIN.c.fCtrlOutput')).toBe(0)
  })
})

// ───────── motion ─────────

/** A program with one axis that is powered on, and the given blocks and code. */
const motion = (decl: string, body: string) => prog(`ax : AXIS_REF; pwr : MC_Power; n : INT;\n${decl}`, `
  n := n + 1;
  pwr(Axis := ax, Enable := TRUE, Enable_Positive := TRUE, Enable_Negative := TRUE);
  ${body}
  ax.ReadStatus();`)

/** Scan until the condition holds; gives the number of scans it took. */
function until(plc: Plc, done: () => boolean, max = 2000): number {
  for (let i = 0; i < max; i++) { if (done()) return i; if (!plc.scan()) break }
  throw new Error(`not reached in ${max} scans${plc.fault ? ': ' + plc.fault.msg : ''}`)
}
const start = (src: string) => { const plc = new Plc([{ name: 'MAIN.st', text: src }], OPTS); expect(errors(plc)).toEqual([]); return plc }
const set = (plc: Plc, path: string, value: any) => { const s = plc.lookup(path); if (!s?.set) throw new Error(`cannot write ${path}`); s.set(value) }

describe('motion: Tc2_MC2 on a simulated axis', () => {
  it('refuses to move an axis that has no power', () => {
    const plc = good(prog('ax : AXIS_REF; mv : MC_MoveAbsolute; rs : MC_ReadStatus;', `
      mv(Axis := ax, Execute := TRUE, Position := 100.0, Velocity := 200.0);
      rs(Axis := ax, Enable := TRUE);`), 3)
    expect(v(plc, 'MAIN.mv.Error')).toBe(true)
    expect(v(plc, 'MAIN.mv.ErrorID')).toBe(0x4b09)
    expect(v(plc, 'MAIN.mv.Busy')).toBe(false)
    expect(v(plc, 'MAIN.rs.Disabled')).toBe(true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(0)
  })

  it('moves to a position with a trapezoidal velocity profile', () => {
    const plc = start(motion('mv : MC_MoveAbsolute; go : BOOL;', `
      go := n > 5;
      mv(Axis := ax, Execute := go, Position := 100.0, Velocity := 200.0, Acceleration := 1000.0, Deceleration := 1000.0);`))
    until(plc, () => v(plc, 'MAIN.mv.Busy') === true)
    expect(v(plc, 'MAIN.mv.Active')).toBe(true)
    let top = 0, maxAcc = 0, moving = 0, sawDiscrete = false, lastPos = -1, backwards = false
    const scans = until(plc, () => {
      const vel = v(plc, 'MAIN.ax.NcToPlc.ActVelo'), pos = v(plc, 'MAIN.ax.NcToPlc.ActPos')
      top = Math.max(top, vel); maxAcc = Math.max(maxAcc, Math.abs(v(plc, 'MAIN.ax.NcToPlc.ActAcc')))
      if (vel > 0) moving++
      if (v(plc, 'MAIN.ax.Status.DiscreteMotion')) sawDiscrete = true
      if (pos < lastPos) backwards = true
      lastPos = pos
      return v(plc, 'MAIN.mv.Done') === true
    })
    // 0.2 s up to speed, 0.3 s at 200, 0.2 s down: 0.7 s in all
    expect(scans * 0.01).toBeGreaterThan(0.68)
    expect(scans * 0.01).toBeLessThan(0.73)
    expect(top).toBeCloseTo(200, 6)
    expect(maxAcc).toBeLessThan(1000 * 1.2)
    expect(sawDiscrete).toBe(true)
    expect(backwards).toBe(false)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(100)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActVelo')).toBe(0)
    expect(v(plc, 'MAIN.mv.Busy')).toBe(false)
    plc.scan()
    expect(v(plc, 'MAIN.ax.Status.StandStill')).toBe(true)
    expect(v(plc, 'MAIN.ax.Status.InTargetPosition')).toBe(true)
    expect(v(plc, 'MAIN.mv.Done')).toBe(true)            // stays while Execute is TRUE
  })

  it('shows Done for one scan when Execute was only a pulse', () => {
    const plc = start(motion('mv : MC_MoveAbsolute; go : BOOL;', `
      go := n = 3;
      mv(Axis := ax, Execute := go, Position := 5.0, Velocity := 100.0);`))
    until(plc, () => v(plc, 'MAIN.mv.Done') === true)
    plc.scan()
    expect(v(plc, 'MAIN.mv.Done')).toBe(false)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(5)
  })

  it('a new command takes over and the old block says CommandAborted', () => {
    const plc = start(motion('a, b : MC_MoveAbsolute;', `
      a(Axis := ax, Execute := n > 2, Position := 500.0, Velocity := 300.0);
      b(Axis := ax, Execute := n > 40, Position := -20.0, Velocity := 300.0);`))
    until(plc, () => v(plc, 'MAIN.b.Busy') === true)
    plc.scan()                                           // block a notices on its next call
    expect(v(plc, 'MAIN.a.CommandAborted')).toBe(true)
    expect(v(plc, 'MAIN.a.Busy')).toBe(false)
    const turnedAt = v(plc, 'MAIN.ax.NcToPlc.ActPos')
    let furthest = turnedAt
    until(plc, () => { furthest = Math.max(furthest, v(plc, 'MAIN.ax.NcToPlc.ActPos')); return v(plc, 'MAIN.b.Done') === true })
    expect(furthest).toBeGreaterThan(turnedAt)           // it had to brake before it could turn round
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(-20)
  })

  it('runs at a velocity until it is halted', () => {
    const plc = start(motion('run : MC_MoveVelocity; halt : MC_Halt; stopNow : BOOL;', `
      run(Axis := ax, Execute := n > 2, Velocity := 150.0, Acceleration := 500.0, Direction := MC_Negative_Direction);
      halt(Axis := ax, Execute := stopNow, Deceleration := 500.0);`))
    until(plc, () => v(plc, 'MAIN.run.InVelocity') === true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActVelo')).toBe(-150)
    expect(v(plc, 'MAIN.ax.Status.ContinuousMotion')).toBe(true)
    expect(v(plc, 'MAIN.ax.Status.NegativeDirection')).toBe(true)
    for (let i = 0; i < 50; i++) plc.scan()
    expect(v(plc, 'MAIN.run.Busy')).toBe(true)
    set(plc, 'MAIN.stopNow', true)
    const scans = until(plc, () => v(plc, 'MAIN.halt.Done') === true)
    expect(scans * 0.01).toBeGreaterThan(0.28)           // 150 / 500 = 0.3 s to stand still
    expect(scans * 0.01).toBeLessThan(0.34)
    expect(v(plc, 'MAIN.run.CommandAborted')).toBe(true)
    expect(v(plc, 'MAIN.run.InVelocity')).toBe(false)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActVelo')).toBe(0)
  })

  it('MC_Stop keeps the axis until its Execute drops', () => {
    const plc = start(motion('run : MC_MoveVelocity; stop : MC_Stop; mv : MC_MoveAbsolute; stopNow, tryMove : BOOL;', `
      run(Axis := ax, Execute := n > 2, Velocity := 100.0);
      stop(Axis := ax, Execute := stopNow);
      mv(Axis := ax, Execute := tryMove, Position := 0.0, Velocity := 100.0);`))
    until(plc, () => v(plc, 'MAIN.run.InVelocity') === true)
    set(plc, 'MAIN.stopNow', true)
    until(plc, () => v(plc, 'MAIN.stop.Done') === true)
    expect(v(plc, 'MAIN.ax.Status.Stopping')).toBe(true)
    expect(v(plc, 'MAIN.ax.Status.MotionCommandsLocked')).toBe(true)
    set(plc, 'MAIN.tryMove', true)
    plc.scan()
    expect(v(plc, 'MAIN.mv.Error')).toBe(true)
    expect(v(plc, 'MAIN.mv.ErrorID')).toBe(0x4b01)
    set(plc, 'MAIN.tryMove', false); set(plc, 'MAIN.stopNow', false)
    plc.scan(); plc.scan(); plc.scan()
    expect(v(plc, 'MAIN.ax.Status.StandStill')).toBe(true)
    set(plc, 'MAIN.tryMove', true)
    until(plc, () => v(plc, 'MAIN.mv.Done') === true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(0)
  })

  it('homes, sets the position, and moves by a distance', () => {
    const plc = start(motion('home : MC_Home; rel : MC_MoveRelative; add : MC_MoveAdditive; setp : MC_SetPosition; step : INT;', `
      home(Axis := ax, Execute := step = 1);
      rel(Axis := ax, Execute := step = 2, Distance := 30.0, Velocity := 300.0);
      add(Axis := ax, Execute := step = 3, Distance := -10.0, Velocity := 300.0);
      setp(Axis := ax, Execute := step = 4, Position := 1000.0);`))
    set(plc, 'MAIN.ax.Simulation.HomePosition', 12.5)
    plc.scan()
    expect(v(plc, 'MAIN.ax.Status.Homed')).toBe(false)
    set(plc, 'MAIN.step', 1)
    plc.scan(); plc.scan()
    expect(v(plc, 'MAIN.ax.Status.Homing')).toBe(true)
    const scans = until(plc, () => v(plc, 'MAIN.home.Done') === true)
    expect(scans * 0.01).toBeGreaterThan(0.4)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(12.5)
    plc.scan()
    expect(v(plc, 'MAIN.ax.Status.Homed')).toBe(true)
    set(plc, 'MAIN.step', 2)
    until(plc, () => v(plc, 'MAIN.rel.Done') === true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(42.5)
    set(plc, 'MAIN.step', 3)
    until(plc, () => v(plc, 'MAIN.add.Done') === true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(32.5)
    set(plc, 'MAIN.step', 4)
    until(plc, () => v(plc, 'MAIN.setp.Done') === true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(1000)
  })

  it('jogs while the button is held', () => {
    const plc = start(motion('jog : MC_Jog; fwd, back : BOOL;', `
      jog(Axis := ax, JogForward := fwd, JogBackwards := back, Mode := MC_JOGMODE_STANDARD_SLOW);`))
    plc.scan()
    set(plc, 'MAIN.fwd', true)
    for (let i = 0; i < 100; i++) plc.scan()
    expect(v(plc, 'MAIN.jog.Busy')).toBe(true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActVelo')).toBe(100)            // the axis's slow jog speed
    set(plc, 'MAIN.fwd', false)
    until(plc, () => v(plc, 'MAIN.jog.Done') === true)
    const rest = v(plc, 'MAIN.ax.NcToPlc.ActPos')
    expect(rest).toBeGreaterThan(50)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActVelo')).toBe(0)
    set(plc, 'MAIN.back', true)
    for (let i = 0; i < 60; i++) plc.scan()
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBeLessThan(rest)
  })

  it('follows the override, and reads position and velocity', () => {
    const plc = start(prog('ax : AXIS_REF; pwr : MC_Power; run : MC_MoveVelocity; rp : MC_ReadActualPosition; rv : MC_ReadActualVelocity; ovr : LREAL := 100.0; n : INT;', `
      n := n + 1;
      pwr(Axis := ax, Enable := TRUE, Enable_Positive := TRUE, Enable_Negative := TRUE, Override := ovr);
      run(Axis := ax, Execute := n > 2, Velocity := 200.0);
      rp(Axis := ax, Enable := TRUE); rv(Axis := ax, Enable := TRUE);`))
    until(plc, () => v(plc, 'MAIN.run.InVelocity') === true)
    expect(v(plc, 'MAIN.rv.ActualVelocity')).toBe(200)
    set(plc, 'MAIN.ovr', 25)
    for (let i = 0; i < 100; i++) plc.scan()
    expect(v(plc, 'MAIN.rv.ActualVelocity')).toBe(50)
    expect(v(plc, 'MAIN.rp.Valid')).toBe(true)
    expect(v(plc, 'MAIN.rp.Position')).toBe(v(plc, 'MAIN.ax.NcToPlc.ActPos'))
    expect(v(plc, 'MAIN.pwr.Status')).toBe(true)
  })

  it('an axis error stops the move, and MC_Reset clears it', () => {
    const plc = start(motion('mv : MC_MoveAbsolute; reset : MC_Reset; err : MC_ReadAxisError; go, clear : BOOL;', `
      mv(Axis := ax, Execute := go, Position := 400.0, Velocity := 100.0);
      reset(Axis := ax, Execute := clear);
      err(Axis := ax, Enable := TRUE);`))
    plc.scan()
    set(plc, 'MAIN.go', true)
    for (let i = 0; i < 60; i++) plc.scan()
    expect(v(plc, 'MAIN.mv.Busy')).toBe(true)
    set(plc, 'MAIN.ax.Simulation.Fault', 0x4550)                    // a following error, say
    plc.scan(); plc.scan()
    expect(v(plc, 'MAIN.mv.Error')).toBe(true)
    expect(v(plc, 'MAIN.mv.ErrorID')).toBe(0x4550)
    expect(v(plc, 'MAIN.ax.Status.ErrorStop')).toBe(true)
    expect(v(plc, 'MAIN.err.AxisErrorID')).toBe(0x4550)
    expect(v(plc, 'MAIN.pwr.Status')).toBe(false)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActVelo')).toBe(0)
    const stuck = v(plc, 'MAIN.ax.NcToPlc.ActPos')
    set(plc, 'MAIN.go', false); plc.scan(); plc.scan()
    set(plc, 'MAIN.go', true); plc.scan()
    expect(v(plc, 'MAIN.mv.ErrorID')).toBe(0x4b01)                  // cannot be started: the axis is in an error
    set(plc, 'MAIN.go', false); set(plc, 'MAIN.clear', true); plc.scan(); plc.scan()
    expect(v(plc, 'MAIN.reset.Done')).toBe(true)
    expect(v(plc, 'MAIN.ax.Status.StandStill')).toBe(true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(stuck)
    set(plc, 'MAIN.go', true)
    until(plc, () => v(plc, 'MAIN.mv.Done') === true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(400)
  })

  it('refuses values that are not allowed', () => {
    const plc = good(motion('a, b : MC_MoveAbsolute; c : MC_MoveVelocity; p2 : MC_Power; other : AXIS_REF;', `
      a(Axis := ax, Execute := n > 1, Position := 10.0, Velocity := 0.0);
      b(Axis := ax, Execute := n > 1, Position := 10.0, Velocity := 99999.0);
      c(Axis := ax, Execute := n > 1, Velocity := 10.0, Direction := MC_Shortest_Way);
      p2(Axis := other, Enable := TRUE, Override := 150.0);`), 4)
    expect([v(plc, 'MAIN.a.ErrorID'), v(plc, 'MAIN.b.ErrorID'), v(plc, 'MAIN.c.ErrorID'), v(plc, 'MAIN.p2.ErrorID')]).toEqual([0x4b06, 0x4b06, 0x4b05, 0x4b06])
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(0)
  })

  it('only moves in a direction that is enabled', () => {
    const plc = good(prog('ax : AXIS_REF; pwr : MC_Power; fwd, back : MC_MoveAbsolute; n : INT;', `
      n := n + 1;
      pwr(Axis := ax, Enable := TRUE, Enable_Positive := TRUE, Enable_Negative := FALSE);
      back(Axis := ax, Execute := n = 3, Position := -10.0, Velocity := 100.0);
      fwd(Axis := ax, Execute := n > 4, Position := 10.0, Velocity := 100.0);`), 200)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(10)
    expect(v(plc, 'MAIN.fwd.Done')).toBe(true)
  })

  it('moves several axes at once, also in an array, and the NC values are fresh without ReadStatus', () => {
    const plc = good(prog('axes : ARRAY[1..3] OF AXIS_REF; pwr : ARRAY[1..3] OF MC_Power; mv : ARRAY[1..3] OF MC_MoveAbsolute; i : INT; n : INT;', `
      n := n + 1;
      FOR i := 1 TO 3 DO
        pwr[i](Axis := axes[i], Enable := TRUE, Enable_Positive := TRUE, Enable_Negative := TRUE);
        mv[i](Axis := axes[i], Execute := n > 2, Position := 10.0 * i, Velocity := 100.0);
      END_FOR`), 200)
    expect([1, 2, 3].map(i => v(plc, `MAIN.axes[${i}].NcToPlc.ActPos`))).toEqual([10, 20, 30])
    expect([1, 2, 3].map(i => v(plc, `MAIN.axes[${i}].NcToPlc.AxisId`))).toEqual([1, 2, 3])
    expect(v(plc, 'MAIN.axes[2].NcToPlc.StateDWord') & 0x1).toBe(1)      // operational
    expect(v(plc, 'MAIN.axes[2].NcToPlc.OpModeDWord') & 0x100).toBe(0x100) // it says it is a simulation axis
  })

  it('keeps the axis where it is through an online change', () => {
    const src = (target: string) => motion('mv : MC_MoveAbsolute;', `mv(Axis := ax, Execute := n > 2, Position := ${target}, Velocity := 100.0);`)
    const a = good(src('50.0'), 300)
    expect(v(a, 'MAIN.ax.NcToPlc.ActPos')).toBe(50)
    const b = new Plc([{ name: 'MAIN.st', text: src('50.0').replace('n := n + 1;', 'n := n + 2;') }], OPTS)
    b.adopt(a)
    for (let i = 0; i < 5; i++) b.scan()
    expect(b.fault).toBeNull()
    expect(v(b, 'MAIN.ax.NcToPlc.ActPos')).toBe(50)
    expect(v(b, 'MAIN.ax.Status.StandStill')).toBe(true)
  })

  it('starts from zero again after a reset', () => {
    const plc = good(motion('mv : MC_MoveAbsolute;', 'mv(Axis := ax, Execute := n > 2, Position := 50.0, Velocity := 100.0);'), 300)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(50)
    plc.reset()
    plc.scan()
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(0)
    for (let i = 0; i < 300; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect(v(plc, 'MAIN.ax.NcToPlc.ActPos')).toBe(50)
  })
})

describe('names from libraries FirstScan does not have', () => {
  const first = (src: string) => errors(run(src))[0]

  it('says which library an unknown block belongs to', () => {
    expect(first(prog('s : FB_SocketSend;', ''))).toBe('Unknown type "FB_SocketSend". It belongs to Beckhoff\'s Tc2_TcpIp (TF6310, TCP/IP) library, which FirstScan does not include')
    expect(first(prog('c : FB_IotMqttClient;', ''))).toMatch(/Tc3_IotBase/)
    expect(first(prog('p : FB_CTRL_PID;', ''))).toMatch(/Tc2_ControllerToolbox/)
    expect(first(prog('j : FB_JsonSaxWriter;', ''))).toMatch(/Tc3_JsonXml/)
    expect(first(prog('x : DINT;', 'x := ADSREAD(1);'))).toMatch(/Unknown name "ADSREAD"\. It belongs to Beckhoff's Tc2_System library\. FirstScan has its own version of parts of that library, but not of this/)
  })

  it('says so when a library is there but the block is not', () => {
    expect(first(prog('g : MC_GearIn;', ''))).toBe('Unknown type "MC_GearIn". It belongs to Beckhoff\'s Tc2_MC2 library. FirstScan has its own version of parts of that library, but not of this')
    expect(first(prog('b : FB_MemRingBuffer;', ''))).toMatch(/Tc2_Utilities library\. FirstScan has its own version of parts/)
  })

  it('still offers a correction for an ordinary typo', () => {
    expect(first(prog('counter : INT;', 'countr := 1;'))).toBe('Unknown name "countr". Did you mean counter?')
    expect(first(prog('t : TONN;', ''))).toMatch(/Unknown type "TONN"\. Did you mean TON\?/)
  })

  it('explains a clash between a type of the project and the library', () => {
    const plc = run('TYPE TIMESTRUCT : STRUCT a : INT; END_STRUCT END_TYPE\n' + prog('t : TIMESTRUCT; lt : FB_LocalSystemTime;', 'lt(bEnable := TRUE);'))
    expect(errors(plc)[0]).toMatch(/^This project declares "TIMESTRUCT", which the built-in library \(Tc2_Utilities\) also declares/)
  })
})
