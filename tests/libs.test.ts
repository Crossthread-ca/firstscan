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
    expect(first(prog('p : FB_CTRL_PID;', ''))).toBe('Unknown type "FB_CTRL_PID". It belongs to Beckhoff\'s Tc2_ControllerToolbox (TF4100, controller toolbox) library, which FirstScan does not include')
    expect(first(prog('f : FB_FileOpen;', ''))).toMatch(/Tc2_System library\. FirstScan has its own version of parts/)
    expect(first(prog('x : DINT;', 'x := ADSREAD(1);'))).toMatch(/Unknown name "ADSREAD"\. It belongs to Beckhoff's Tc2_System library\. FirstScan has its own version of parts of that library, but not of this/)
  })

  it('says so when a library is there but the block is not', () => {
    expect(first(prog('g : MC_GearIn;', ''))).toBe('Unknown type "MC_GearIn". It belongs to Beckhoff\'s Tc2_MC2 library. FirstScan has its own version of parts of that library, but not of this')
    expect(first(prog('b : FB_HashTableCtrl;', ''))).toMatch(/Tc2_Utilities library\. FirstScan has its own version of parts/)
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

// ───────── JSON ─────────

describe('JSON: Tc3_JsonXml', () => {
  it('writes a document piece by piece', () => {
    const plc = good(prog('w : FB_JsonSaxWriter; s : STRING(255); n : UDINT; f : REAL := 42.42; b : ARRAY[0..2] OF BYTE := [1, 2, 255];', `
      w.StartObject();
      w.AddKey('name'); w.AddString('pump "A"');
      w.AddKeyNumber('starts', 12);
      w.AddKeyBool('running', TRUE);
      w.AddKeyLreal('flow', 87.5);
      w.AddKey('whole'); w.AddLreal(3.0);
      w.AddKey('temp'); w.AddReal(f);
      w.AddKeyNull('fault');
      w.AddKeyDateTime('since', DT#2017-04-04-12:42:42);
      w.AddKey('levels'); w.StartArray(); w.AddDint(-1); w.AddUdint(2); w.AddLint(3); w.EndArray();
      w.AddKey('raw'); w.AddRawObject('{"a":1}');
      w.AddKey('hex'); w.AddHexBinary(ADR(b), SIZEOF(b));
      w.AddKey('b64'); w.AddBase64(ADR(b), SIZEOF(b));
      w.AddKey('empty'); w.StartObject(); w.EndObject();
      w.EndObject();
      s := w.GetDocument();
      n := w.GetDocumentLength();`))
    const text = v(plc, 'MAIN.s')
    expect(text).toBe('{"name":"pump \\"A\\"","starts":12,"running":true,"flow":87.5,"whole":3.0,"temp":42.41999816894531,"fault":null,"since":"2017-04-04T12:42:42","levels":[-1,2,3],"raw":{"a":1},"hex":"0102FF","b64":"AQL/","empty":{}}')
    expect(v(plc, 'MAIN.n')).toBe(text.length)
    expect(JSON.parse(text).levels).toEqual([-1, 2, 3])
  })

  it('gives a long document through CopyDocument only', () => {
    const plc = good(prog('w : FB_JsonSaxWriter; short : STRING(255); long : STRING(2000); small : STRING(50); n1, n2 : UDINT; i : INT; hr : HRESULT;', `
      w.ResetDocument();
      w.StartArray();
      FOR i := 1 TO 100 DO w.AddDint(i * 1000); END_FOR
      w.EndArray();
      short := w.GetDocument(hrErrorCode => hr);
      n1 := w.CopyDocument(long, SIZEOF(long));
      n2 := w.CopyDocument(small, SIZEOF(small));`))
    const long = v(plc, 'MAIN.long')
    expect(v(plc, 'MAIN.short')).toBe('')
    expect(v(plc, 'MAIN.hr')).toBeLessThan(0)
    expect(JSON.parse(long)).toHaveLength(100)
    expect(v(plc, 'MAIN.n1')).toBe(long.length + 1)        // the length with the end byte
    expect([v(plc, 'MAIN.n2'), v(plc, 'MAIN.small')]).toEqual([0, ''])
  })

  it('cuts decimals when told to, and starts again after a reset', () => {
    const plc = good(prog('w : FB_JsonSaxWriter; a, b : STRING(255);', `
      w.SetMaxDecimalPlaces(2);
      w.StartArray(); w.AddLreal(3.14159); w.AddLreal(2.0); w.AddLreal(0.001); w.AddLreal(-1.999); w.EndArray();
      a := w.GetDocument();
      w.ResetDocument();
      w.AddString('again');
      b := w.GetDocument();`))
    expect(v(plc, 'MAIN.a')).toBe('[3.14,2.0,0.0,-1.99]')
    expect(v(plc, 'MAIN.b')).toBe('"again"')
  })

  it('writes with line breaks and indentation', () => {
    const plc = good(prog('w, one : FB_JsonSaxPrettyWriter; s, t : STRING(255);', `
      w.StartObject();
      w.AddKeyString('name', 'pump');
      w.AddKey('levels'); w.StartArray(); w.AddDint(1); w.AddDint(2); w.EndArray();
      w.AddKey('none'); w.StartArray(); w.EndArray();
      w.EndObject();
      s := w.GetDocument();
      one.SetFormatOptions(eFormatSingleLineArray); one.SetIndent(32, 2);
      one.StartObject(); one.AddKey('levels'); one.StartArray(); one.AddDint(1); one.AddDint(2); one.EndArray(); one.EndObject();
      t := one.GetDocument();`))
    expect(v(plc, 'MAIN.s')).toBe('{\n    "name": "pump",\n    "levels": [\n        1,\n        2\n    ],\n    "none": []\n}')
    expect(v(plc, 'MAIN.t')).toBe('{\n  "levels": [1, 2]\n}')
  })

  it('reads a document and finds what is in it', () => {
    const plc = good(prog(`p : FB_JsonDomParser; doc, pump, flow, levels, missing : SJsonValue; sJson : STRING(255) := '{"pump":{"name":"P-101A","flow":87.5,"starts":12,"running":true,"spare":null},"levels":[10,20.5,"high"]}';
      name : STRING; f : LREAL; n : DINT; run, isInt, isDbl, hasFlow, isNull : BOOL; size : UDINT; second : LREAL; third : STRING; path : STRING; kind : EJsonType;`, `
      doc := p.ParseDocument(sJson);
      pump := p.FindMember(doc, 'pump');
      name := p.GetString(p.FindMember(pump, 'name'));
      flow := p.FindMember(pump, 'flow');
      f := p.GetDouble(flow);
      isDbl := p.IsDouble(flow); isInt := p.IsInt(p.FindMember(pump, 'starts'));
      n := p.GetInt(p.FindMember(pump, 'starts'));
      run := p.GetBool(p.FindMember(pump, 'running'));
      isNull := p.IsNull(p.FindMember(pump, 'spare'));
      hasFlow := p.HasMember(pump, 'flow');
      missing := p.FindMember(pump, 'nothing');
      levels := p.FindMember(doc, 'levels');
      size := p.GetArraySize(levels);
      second := p.GetDouble(p.GetArrayValueByIdx(levels, 1));
      third := p.GetString(p.GetArrayValueByIdx(levels, 2));
      path := p.GetString(p.FindMemberPath(doc, 'pump/name'));
      kind := p.GetType(levels);`))
    expect([v(plc, 'MAIN.name'), v(plc, 'MAIN.f'), v(plc, 'MAIN.n'), v(plc, 'MAIN.run')]).toEqual(['P-101A', 87.5, 12, true])
    expect([v(plc, 'MAIN.isDbl'), v(plc, 'MAIN.isInt'), v(plc, 'MAIN.isNull'), v(plc, 'MAIN.hasFlow')]).toEqual([true, true, true, true])
    expect(v(plc, 'MAIN.missing')).toBe(0)
    expect([v(plc, 'MAIN.size'), v(plc, 'MAIN.second'), v(plc, 'MAIN.third'), v(plc, 'MAIN.path')]).toEqual([3, 20.5, 'high', 'P-101A'])
    expect(v(plc, 'MAIN.kind')).toBe(4)
    expect(v(plc, 'MAIN.doc')).not.toBe(0)
  })

  it('walks the members of an object and the values of an array', () => {
    const plc = good(prog(`p : FB_JsonDomParser; doc, arr : SJsonValue; it, itEnd : SJsonIterator; ai, aiEnd : SJsonAIterator; names : STRING; sum : DINT; guard : INT;`, `
      doc := p.ParseDocument('{"a":1,"b":2,"list":[10,20,30]}');
      it := p.MemberBegin(doc); itEnd := p.MemberEnd(doc);
      WHILE it <> itEnd AND guard < 20 DO
        names := CONCAT(names, p.GetMemberName(it));
        IF p.IsInt(p.GetMemberValue(it)) THEN sum := sum + p.GetInt(p.GetMemberValue(it)); END_IF
        it := p.NextMember(it); guard := guard + 1;
      END_WHILE
      arr := p.FindMember(doc, 'list');
      ai := p.ArrayBegin(arr); aiEnd := p.ArrayEnd(arr);
      WHILE ai <> aiEnd AND guard < 40 DO
        sum := sum + p.GetInt(p.GetArrayValue(ai));
        ai := p.NextArray(ai); guard := guard + 1;
      END_WHILE`))
    expect(v(plc, 'MAIN.names')).toBe('ablist')
    expect(v(plc, 'MAIN.sum')).toBe(63)
  })

  it('builds and changes a document', () => {
    const plc = good(prog(`p : FB_JsonDomParser; doc, arr, obj : SJsonValue; s : STRING(255); long : STRING(500); n : UDINT; ok : BOOL; bad : SJsonValue;`, `
      doc := p.NewDocument();
      p.AddBoolMember(doc, 'TestBool', TRUE);
      p.AddIntMember(doc, 'TestInt', 42);
      p.AddDoubleMember(doc, 'TestDouble', 42.42);
      p.AddStringMember(doc, 'TestString', 'Test');
      p.AddDateTimeMember(doc, 'When', DT#2018-11-22-12:12:00);
      arr := p.AddArrayMember(doc, 'TestArray', 0);
      p.PushbackIntValue(arr, 1); p.PushbackStringValue(arr, 'two'); p.PushbackDoubleValue(arr, 3.0);
      obj := p.AddObjectMember(doc, 'Child');
      p.AddJsonMember(obj, 'Raw', '{"x":[1,2]}');
      p.AddNullMember(obj, 'Gone');
      ok := p.RemoveMemberByName(obj, 'Gone');
      p.SetInt(p.FindMember(doc, 'TestInt'), 43);
      p.SetString(p.FindMember(doc, 'TestString'), 'changed');
      s := p.GetJson(obj);
      n := p.CopyDocument(long, SIZEOF(long));
      bad := p.ParseDocument('{"broken":');`))
    expect(v(plc, 'MAIN.s')).toBe('{"Raw":{"x":[1,2]}}')
    expect(JSON.parse(v(plc, 'MAIN.long'))).toEqual({ TestBool: true, TestInt: 43, TestDouble: 42.42, TestString: 'changed', When: '2018-11-22T12:12:00', TestArray: [1, 'two', 3], Child: { Raw: { x: [1, 2] } } })
    expect(v(plc, 'MAIN.long')).toContain('"TestArray":[1,"two",3.0]')
    expect(v(plc, 'MAIN.n')).toBe(v(plc, 'MAIN.long').length + 1)
    expect(v(plc, 'MAIN.ok')).toBe(true)
    expect(v(plc, 'MAIN.bad')).toBe(0)
  })

  it('turns a struct into JSON and back, as in the sample of the manual', () => {
    const types = `TYPE ST_Values :
STRUCT
  {attribute 'Unit' := 'm/s'}
  {attribute 'DisplayName' := 'Speed'}
  Sensor1 : REAL;
  {attribute 'Unit' := 'V'}
  {attribute 'DisplayName' := 'Voltage'}
  Sensor2 : DINT;
  {attribute 'Unit' := 'A'}
  {attribute 'DisplayName' := 'Current'}
  Sensor3 : DINT;
END_STRUCT
END_TYPE
`
    const plc = good(types + prog(`fbJson : FB_JsonSaxWriter; fbJsonDataType : FB_JsonReadWriteDataType; stValues, stValuesRcv : ST_Values; sJsonDoc2 : STRING(2000); sJsonDoc3 : STRING(255); ok : BOOL;`, `
      stValues.Sensor1 := 42.42; stValues.Sensor2 := 50; stValues.Sensor3 := 7;
      fbJson.ResetDocument();
      fbJson.StartObject();
      fbJson.AddKeyDateTime('Timestamp', DT#2017-04-04-12:42:42);
      fbJsonDataType.AddJsonKeyValueFromSymbol(fbJson, 'Values', 'ST_Values', SIZEOF(stValues), ADR(stValues));
      fbJsonDataType.AddJsonKeyPropertiesFromSymbol(fbJson, 'MetaData', 'ST_Values', 'Unit|DisplayName');
      fbJson.EndObject();
      fbJson.CopyDocument(sJsonDoc2, SIZEOF(sJsonDoc2));
      fbJson.ResetDocument();
      fbJsonDataType.AddJsonValueFromSymbol(fbJson, 'ST_Values', SIZEOF(stValues), ADR(stValues));
      sJsonDoc3 := fbJson.GetDocument();
      ok := fbJsonDataType.SetSymbolFromJson(sJsonDoc3, 'ST_Values', SIZEOF(stValuesRcv), ADR(stValuesRcv));`))
    expect(v(plc, 'MAIN.sJsonDoc2')).toBe('{"Timestamp":"2017-04-04T12:42:42","Values":{"Sensor1":42.42,"Sensor2":50,"Sensor3":7},"MetaData":{"Sensor1":{"Unit":"m/s","DisplayName":"Speed"},"Sensor2":{"Unit":"V","DisplayName":"Voltage"},"Sensor3":{"Unit":"A","DisplayName":"Current"}}}')
    expect(v(plc, 'MAIN.sJsonDoc3')).toBe('{"Sensor1":42.42,"Sensor2":50,"Sensor3":7}')
    expect(v(plc, 'MAIN.ok')).toBe(true)
    expect(v(plc, 'MAIN.stValuesRcv.Sensor1')).toBeCloseTo(42.42, 5)
    expect([v(plc, 'MAIN.stValuesRcv.Sensor2'), v(plc, 'MAIN.stValuesRcv.Sensor3')]).toEqual([50, 7])
  })

  it('handles nested structs, arrays, strings, enums and dates both ways', () => {
    const types = `TYPE E_State : (Idle, Running, Fault); END_TYPE
TYPE ST_Pump : STRUCT sName : STRING(20); bRun : BOOL; eState : E_State; fHours : LREAL; END_STRUCT END_TYPE
TYPE ST_Station : STRUCT nId : UINT; dtSince : DT; aLevels : ARRAY[1..3] OF INT; aGrid : ARRAY[0..1, 0..1] OF BYTE; stA, stB : ST_Pump; END_STRUCT END_TYPE
`
    const plc = good(types + prog(`rw : FB_JsonReadWriteDataType; a, b : ST_Station; s : STRING(1000); n : UDINT; ok, bad : BOOL; x : INT;`, `
      a.nId := 7; a.dtSince := DT#2026-12-09-08:00:00; a.aLevels[1] := 10; a.aLevels[2] := -20; a.aLevels[3] := 30;
      a.aGrid[0, 1] := 5; a.aGrid[1, 0] := 9;
      a.stA.sName := 'P-101A'; a.stA.bRun := TRUE; a.stA.eState := Running; a.stA.fHours := 1234.5;
      a.stB.sName := 'P-101B'; a.stB.eState := Fault;
      n := rw.CopyJsonStringFromSymbol('ST_Station', SIZEOF(a), ADR(a), s, SIZEOF(s));
      ok := rw.SetSymbolFromJson(s, 'ST_Station', SIZEOF(b), ADR(b));
      bad := rw.SetSymbolFromJson('not json', 'ST_Station', SIZEOF(b), ADR(b));
      x := 5;
      rw.SetSymbolFromJson('{"nId": 99, "stA": {"fHours": 2.5, "unknown": 1}, "aLevels": [1]}', 'ST_Station', SIZEOF(b), ADR(b));`))
    const text = v(plc, 'MAIN.s')
    expect(JSON.parse(text)).toEqual({
      nId: 7, dtSince: '2026-12-09T08:00:00', aLevels: [10, -20, 30], aGrid: [[0, 5], [9, 0]],
      stA: { sName: 'P-101A', bRun: true, eState: 1, fHours: 1234.5 }, stB: { sName: 'P-101B', bRun: false, eState: 2, fHours: 0 },
    })
    expect(v(plc, 'MAIN.n')).toBe(text.length + 1)
    expect([v(plc, 'MAIN.ok'), v(plc, 'MAIN.bad')]).toEqual([true, false])
    // the last call changed only what the JSON named
    expect([v(plc, 'MAIN.b.nId'), v(plc, 'MAIN.b.stA.fHours'), v(plc, 'MAIN.b.stA.sName'), v(plc, 'MAIN.b.stB.eState')]).toEqual([99, 2.5, 'P-101A', 2])
    expect(v(plc, 'MAIN.b.aLevels')).toEqual([1, -20, 30])
    expect(v(plc, 'MAIN.b.aGrid')).toEqual([0, 5, 9, 0])
    expect(v(plc, 'MAIN.b.dtSince')).toBe(Date.UTC(2026, 11, 9, 8) / 1000)
  })

  it('keeps each block its own document', () => {
    const plc = good(prog('a, b : FB_JsonSaxWriter; s1, s2 : STRING(255);', `
      a.StartArray(); a.AddDint(1);
      b.AddString('b');
      a.AddDint(2); a.EndArray();
      s1 := a.GetDocument(); s2 := b.GetDocument();`))
    expect([v(plc, 'MAIN.s1'), v(plc, 'MAIN.s2')]).toEqual(['[1,2]', '"b"'])
  })
})

// ───────── MQTT ─────────

import { matches, type MqttMessage } from '../src/engine/libs/mqtt'

/** A client that subscribes to sTopicSub and publishes a counter to sTopicPub once a second. */
const MQTT_LOOP = (extraDecl = '', extraBody = '') => prog(`
    fbMqttClient : FB_IotMqttClient; fbMessageQueue : FB_IotMqttMessageQueue; fbMessage : FB_IotMqttMessage;
    bSetParameter : BOOL := TRUE; bConnect : BOOL := TRUE; bSubscribed : BOOL;
    sTopicSub : STRING(255) := 'MyTopic'; sTopicPub : STRING(255) := 'MyTopic';
    sTopicRcv : STRING(255); sPayloadRcv : STRING(255); sPayloadPub : STRING(255);
    i : UDINT; nReceived : UDINT; fbTimer : TON := (PT := T#1S);
    ${extraDecl}`, `
    IF bSetParameter THEN
        bSetParameter := FALSE;
        fbMqttClient.sHostName := 'localhost';
        fbMqttClient.nHostPort := 1883;
        fbMqttClient.sClientId := 'pump-station';
        fbMqttClient.ipMessageQueue := fbMessageQueue;
    END_IF
    fbMqttClient.Execute(bConnect);
    IF fbMessageQueue.nQueuedMessages > 0 THEN
        IF fbMessageQueue.Dequeue(fbMessage := fbMessage) THEN
            fbMessage.GetTopic(pTopic := ADR(sTopicRcv), nTopicSize := SIZEOF(sTopicRcv));
            fbMessage.GetPayload(pPayload := ADR(sPayloadRcv), nPayloadSize := SIZEOF(sPayloadRcv), bSetNullTermination := FALSE);
            nReceived := nReceived + 1;
        END_IF
    END_IF
    IF fbMqttClient.bConnected THEN
        IF NOT bSubscribed THEN
            bSubscribed := fbMqttClient.Subscribe(sTopic := sTopicSub, eQoS := TcIotMqttQos.AtMostOnceDelivery);
        END_IF
        fbTimer(IN := TRUE);
        IF fbTimer.Q THEN
            fbTimer(IN := FALSE);
            i := i + 1;
            sPayloadPub := CONCAT('MyMessage', TO_STRING(i));
            fbMqttClient.Publish(sTopic := sTopicPub, pPayload := ADR(sPayloadPub), nPayloadSize := LEN2(ADR(sPayloadPub)) + 1,
                                 eQoS := TcIotMqttQos.AtMostOnceDelivery, bRetain := FALSE, bQueue := FALSE);
        END_IF
    END_IF
    ${extraBody}`)

describe('MQTT: Tc3_IotBase with a broker inside the PLC', () => {
  it('matches topics the way a broker does', () => {
    expect(matches('a/b', 'a/b')).toBe(true)
    expect(matches('a/b', 'a/b/c')).toBe(false)
    expect(matches('a/+', 'a/b')).toBe(true)
    expect(matches('a/+', 'a/b/c')).toBe(false)
    expect(matches('a/+/c', 'a/b/c')).toBe(true)
    expect(matches('a/#', 'a/b/c')).toBe(true)
    expect(matches('a/#', 'a')).toBe(true)
    expect(matches('#', 'x/y')).toBe(true)
    expect(matches('#', '$SYS/x')).toBe(false)
    expect(matches('a/b', 'a/B')).toBe(false)
  })

  it('receives what it publishes to a topic it has subscribed to', () => {
    const plc = good(MQTT_LOOP(), 360)
    expect(v(plc, 'MAIN.fbMqttClient.bConnected')).toBe(true)
    expect(v(plc, 'MAIN.fbMqttClient.eConnectionState')).toBe(0)
    expect(v(plc, 'MAIN.bSubscribed')).toBe(true)
    expect(v(plc, 'MAIN.i')).toBe(3)
    expect(v(plc, 'MAIN.nReceived')).toBe(3)
    expect(v(plc, 'MAIN.sTopicRcv')).toBe('MyTopic')
    expect(v(plc, 'MAIN.sPayloadRcv')).toBe('MyMessage3')
  })

  it('lets whoever runs the PLC listen in and publish', () => {
    const plc = start(MQTT_LOOP())
    set(plc, 'MAIN.sTopicSub', 'plant/+/cmd')
    set(plc, 'MAIN.sTopicPub', 'plant/pump1/state')
    const heard: MqttMessage[] = []
    const stop = plc.mqtt.onPublish(m => heard.push(m))
    for (let i = 0; i < 250; i++) plc.scan()
    expect(heard.map(m => [m.topic, m.text, m.from])).toEqual([['plant/pump1/state', 'MyMessage1', 'pump-station'], ['plant/pump1/state', 'MyMessage2', 'pump-station']])
    expect(v(plc, 'MAIN.nReceived')).toBe(0)                  // it does not hear itself: other topic
    plc.mqtt.publish('plant/pump1/cmd', 'start')
    plc.mqtt.publish('plant/pump1/other', 'ignored')
    plc.scan(); plc.scan()
    expect([v(plc, 'MAIN.nReceived'), v(plc, 'MAIN.sTopicRcv'), v(plc, 'MAIN.sPayloadRcv')]).toEqual([1, 'plant/pump1/cmd', 'start'])
    expect(plc.mqtt.recent.length).toBe(4)
    stop()
    for (let i = 0; i < 150; i++) plc.scan()
    expect(heard.length).toBe(4)                               // two from the PLC, two from the host; none after stop()
  })

  it('refuses to publish or subscribe while not connected, and disconnects', () => {
    const plc = start(MQTT_LOOP('ok1, ok2 : BOOL; s : STRING := \'x\';', `
      IF NOT bConnect THEN
        ok1 := fbMqttClient.Publish(sTopic := s, pPayload := ADR(s), nPayloadSize := 2, eQoS := TcIotMqttQos.AtMostOnceDelivery, bRetain := FALSE, bQueue := FALSE);
        ok2 := fbMqttClient.Subscribe(sTopic := s, eQoS := TcIotMqttQos.AtMostOnceDelivery);
      END_IF`))
    for (let i = 0; i < 120; i++) plc.scan()
    expect(v(plc, 'MAIN.nReceived')).toBe(1)
    set(plc, 'MAIN.bConnect', false)
    plc.scan(); plc.scan()
    expect([v(plc, 'MAIN.fbMqttClient.bConnected'), v(plc, 'MAIN.ok1'), v(plc, 'MAIN.ok2')]).toEqual([false, false, false])
    expect(v(plc, 'MAIN.fbMqttClient.eConnectionState')).toBe(4)
    expect(v(plc, 'MAIN.fbMqttClient.bError')).toBe(true)
    plc.mqtt.publish('MyTopic', 'while away')
    for (let i = 0; i < 20; i++) plc.scan()
    expect(v(plc, 'MAIN.nReceived')).toBe(1)
  })

  it('delivers a retained message to a later subscriber, and uses the topic prefix', () => {
    const plc = start(prog(`a, b : FB_IotMqttClient; q : FB_IotMqttMessageQueue; m : FB_IotMqttMessage; step : INT;
      topic : STRING := 'level'; filter : STRING := '#'; payload : STRING := '42'; got, gotTopic : STRING; n : UDINT;`, `
      a.sTopicPrefix := 'site/'; b.ipMessageQueue := q;
      a.Execute(TRUE); b.Execute(TRUE);
      IF step = 0 THEN
        a.Publish(sTopic := topic, pPayload := ADR(payload), nPayloadSize := 3, eQoS := TcIotMqttQos.AtLeastOnceDelivery, bRetain := TRUE, bQueue := FALSE);
        step := 1;
      ELSIF step = 5 THEN
        b.Subscribe(sTopic := filter, eQoS := TcIotMqttQos.AtMostOnceDelivery);
      END_IF
      IF step > 0 THEN step := step + 1; END_IF
      n := q.nQueuedMessages;
      IF q.Dequeue(fbMessage := m) THEN
        m.GetPayload(pPayload := ADR(got), nPayloadSize := SIZEOF(got), bSetNullTermination := FALSE);
        m.GetTopic(pTopic := ADR(gotTopic), nTopicSize := SIZEOF(gotTopic));
      END_IF`))
    for (let i = 0; i < 4; i++) plc.scan()
    expect(v(plc, 'MAIN.got')).toBe('')                        // nobody was subscribed when it was published
    for (let i = 0; i < 6; i++) plc.scan()
    expect([v(plc, 'MAIN.got'), v(plc, 'MAIN.gotTopic')]).toEqual(['42', 'site/level'])
  })

  it('carries numbers and structs as bytes from one client to another', () => {
    const types = 'TYPE ST_Reading : STRUCT nId : UINT; fValue : REAL; bOk : BOOL; sUnit : STRING(7); aRaw : ARRAY[0..2] OF INT; END_STRUCT END_TYPE\n'
    const plc = good(types + prog(`a, b : FB_IotMqttClient; q : FB_IotMqttMessageQueue; m : FB_IotMqttMessage; n : INT;
      tx, rx : ST_Reading; f, fBack : LREAL := 0; tData : STRING := 'data'; tNum : STRING := 'num'; all : STRING := '#'; size : UDINT; bytes : ARRAY[0..31] OF BYTE; tooSmall : ARRAY[0..3] OF BYTE; fits, noFit : BOOL;`, `
      n := n + 1;
      b.ipMessageQueue := q;
      a.Execute(TRUE); b.Execute(TRUE);
      IF n = 1 THEN b.Subscribe(sTopic := all, eQoS := TcIotMqttQos.AtMostOnceDelivery); END_IF
      IF n = 2 THEN
        tx.nId := 513; tx.fValue := 1.5; tx.bOk := TRUE; tx.sUnit := 'bar'; tx.aRaw[0] := -2; tx.aRaw[2] := 300;
        a.Publish(sTopic := tData, pPayload := ADR(tx), nPayloadSize := SIZEOF(tx), eQoS := TcIotMqttQos.AtMostOnceDelivery, bRetain := FALSE, bQueue := FALSE);
        f := 3.25;
        a.Publish(sTopic := tNum, pPayload := ADR(f), nPayloadSize := SIZEOF(f), eQoS := TcIotMqttQos.AtMostOnceDelivery, bRetain := FALSE, bQueue := FALSE);
      END_IF
      IF q.Dequeue(fbMessage := m) THEN
        IF m.CompareTopic('data') THEN
          size := m.nPayloadSize;
          fits := m.GetPayload(pPayload := ADR(bytes), nPayloadSize := SIZEOF(bytes), bSetNullTermination := FALSE);
          noFit := m.GetPayload(pPayload := ADR(tooSmall), nPayloadSize := SIZEOF(tooSmall), bSetNullTermination := FALSE);
          m.GetPayload(pPayload := ADR(rx), nPayloadSize := SIZEOF(rx), bSetNullTermination := FALSE);
        ELSE
          m.GetPayload(pPayload := ADR(fBack), nPayloadSize := SIZEOF(fBack), bSetNullTermination := FALSE);
        END_IF
      END_IF`), 8)
    expect([v(plc, 'MAIN.rx.nId'), v(plc, 'MAIN.rx.fValue'), v(plc, 'MAIN.rx.bOk'), v(plc, 'MAIN.rx.sUnit')]).toEqual([513, 1.5, true, 'bar'])
    expect(v(plc, 'MAIN.rx.aRaw')).toEqual([-2, 0, 300])
    expect(v(plc, 'MAIN.fBack')).toBe(3.25)
    expect([v(plc, 'MAIN.fits'), v(plc, 'MAIN.noFit')]).toEqual([true, false])
    // 513 low byte first, two bytes of padding so that the REAL starts at a multiple of four, 1.5 as a REAL, then TRUE
    expect(v(plc, 'MAIN.bytes').slice(0, 9)).toEqual([1, 2, 0, 0, 0, 0, 0xc0, 0x3f, 1])
  })

  it('calls OnMqttMessage of an extended client when there is no queue', () => {
    const fb = `FUNCTION_BLOCK FB_MyMqtt EXTENDS FB_IotMqttClient
VAR
    nMessages : UDINT;
    sLastTopic : STRING(255);
    sLast : STRING(255);
    pText : POINTER TO STRING(255);
END_VAR
METHOD OnMqttMessage : HRESULT
VAR_IN_OUT CONSTANT
    topic : STRING;
END_VAR
VAR_INPUT
    payload : PVOID;
    length : UDINT;
    qos : TcIotMqttQos;
    repeated : BOOL;
END_VAR
nMessages := nMessages + 1;
sLastTopic := topic;
OnMqttMessage := 0;
END_METHOD
END_FUNCTION_BLOCK
`
    const plc = start(fb + prog('c : FB_MyMqtt; t : STRING := \'alarms/#\'; done : BOOL;', `
      c.Execute(TRUE);
      IF NOT done THEN done := c.Subscribe(sTopic := t, eQoS := TcIotMqttQos.AtMostOnceDelivery); END_IF`))
    plc.scan()
    plc.mqtt.publish('alarms/pump/trip', 'P-101A')
    plc.mqtt.publish('alarms/level/high', '91.5')
    plc.mqtt.publish('other', 'no')
    plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.c.nMessages'), v(plc, 'MAIN.c.sLastTopic')]).toEqual([2, 'alarms/level/high'])
  })

  it('stays connected and subscribed through an online change, and starts clean after a reset', () => {
    const a = start(MQTT_LOOP())
    for (let i = 0; i < 150; i++) a.scan()
    expect(v(a, 'MAIN.nReceived')).toBe(1)
    const heard: string[] = []
    a.mqtt.onPublish(m => heard.push(m.text))
    const b = new Plc([{ name: 'MAIN.st', text: MQTT_LOOP('nNew : INT;', 'nNew := nNew + 1;') }], OPTS)
    b.adopt(a)
    for (let i = 0; i < 220; i++) b.scan()
    expect(b.fault).toBeNull()
    expect(v(b, 'MAIN.nReceived')).toBe(3)                     // it kept its subscription
    expect(heard).toEqual(['MyMessage2', 'MyMessage3'])        // and the listener kept listening
    b.reset()
    for (let i = 0; i < 120; i++) b.scan()
    expect([v(b, 'MAIN.i'), v(b, 'MAIN.nReceived'), v(b, 'MAIN.sPayloadRcv')]).toEqual([1, 1, 'MyMessage1'])
  })

  it('keeps at most a thousand messages in a queue, and empties it on request', () => {
    const plc = start(prog(`c : FB_IotMqttClient; q : FB_IotMqttMessageQueue; t : STRING := 'flood'; sub : BOOL; n : UDINT; clear : BOOL;`, `
      c.ipMessageQueue := q;
      c.Execute(TRUE);
      IF NOT sub THEN sub := c.Subscribe(sTopic := t, eQoS := TcIotMqttQos.AtMostOnceDelivery); END_IF
      IF clear THEN q.ResetQueue(); clear := FALSE; END_IF
      n := q.nQueuedMessages;`))
    plc.scan()
    for (let i = 0; i < 1200; i++) plc.mqtt.publish('flood', String(i))
    plc.scan()
    expect(v(plc, 'MAIN.n')).toBe(1000)
    set(plc, 'MAIN.clear', true)
    plc.scan()
    expect(v(plc, 'MAIN.n')).toBe(0)
  })
})

// ───────── sockets ─────────

import { Net } from '../src/engine/libs/tcpip'

/** A server that sends back whatever it receives, in capital letters. */
const ECHO_SERVER = (port: number) => prog(`
    fbListen : FB_SocketListen; fbAccept : FB_SocketAccept; fbRecv : FB_SocketReceive; fbSend : FB_SocketSend; fbClose : FB_SocketClose;
    hListener, hSocket : T_HSOCKET; nState : INT; rx : STRING(80); tx : STRING(80); nServed : UDINT; nClosed : UDINT; nErr : UDINT;`, `
    CASE nState OF
      0:  fbListen(sLocalHost := '127.0.0.1', nLocalPort := ${port}, bExecute := TRUE);
          IF NOT fbListen.bBusy THEN
            fbListen(bExecute := FALSE);
            IF fbListen.bError THEN nErr := fbListen.nErrId; nState := 99; ELSE hListener := fbListen.hListener; nState := 10; END_IF
          END_IF
      10: fbAccept(hListener := hListener, bExecute := TRUE);
          IF NOT fbAccept.bBusy THEN
            fbAccept(bExecute := FALSE);
            IF fbAccept.bAccepted THEN hSocket := fbAccept.hSocket; nState := 20; END_IF
          END_IF
      20: fbRecv(hSocket := hSocket, cbLen := SIZEOF(rx), pDest := ADR(rx), bExecute := TRUE);
          IF NOT fbRecv.bBusy THEN
            fbRecv(bExecute := FALSE);
            IF fbRecv.bError THEN
              nErr := fbRecv.nErrId; nState := 40;
            ELSIF fbRecv.nRecBytes > 0 THEN
              tx := F_ToUCase(rx); nState := 30;
            END_IF
          END_IF
      30: fbSend(hSocket := hSocket, cbLen := INT_TO_UDINT(LEN(tx)) + 1, pSrc := ADR(tx), bExecute := TRUE);
          IF NOT fbSend.bBusy THEN fbSend(bExecute := FALSE); nServed := nServed + 1; nState := 20; END_IF
      40: fbClose(hSocket := hSocket, bExecute := TRUE);
          IF NOT fbClose.bBusy THEN fbClose(bExecute := FALSE); nClosed := nClosed + 1; nState := 10; END_IF
    END_CASE`)

describe('sockets: Tc2_TcpIp on a network inside the PLC', () => {
  it('serves a client that whoever runs the PLC plays', () => {
    const plc = start(ECHO_SERVER(200))
    for (let i = 0; i < 6; i++) plc.scan()
    const conn = plc.net.hostConnect(200)!
    expect(conn).not.toBeNull()
    expect(plc.net.hostConnect(201)).toBeNull()               // nothing listens there
    conn.send('hello pump\0')
    for (let i = 0; i < 8; i++) plc.scan()
    expect(conn.readText()).toBe('HELLO PUMP\0')
    expect(v(plc, 'MAIN.hSocket.remoteAddr.sAddr')).toBe('127.0.0.1')
    expect(v(plc, 'MAIN.hSocket.localAddr.nPort')).toBe(200)
    conn.send('again\0')
    for (let i = 0; i < 8; i++) plc.scan()
    expect(conn.readText()).toBe('AGAIN\0')
    expect(v(plc, 'MAIN.nServed')).toBe(2)
    // the client goes away: the server notices, closes its side and waits for the next one
    conn.close()
    for (let i = 0; i < 8; i++) plc.scan()
    expect([v(plc, 'MAIN.nErr'), v(plc, 'MAIN.nClosed'), v(plc, 'MAIN.nState')]).toEqual([0x8004, 1, 10])
    const second = plc.net.hostConnect(200)!
    second.send('next\0')
    for (let i = 0; i < 10; i++) plc.scan()
    expect(second.readText()).toBe('NEXT\0')
  })

  it('connects to a server that whoever runs the PLC plays, and reports a refused connection', () => {
    const src = prog(`fbConnect : FB_SocketConnect; fbSend : FB_SocketSend; fbRecv : FB_SocketReceive; h : T_HSOCKET; nState : INT; nErr : UDINT;
      msg : STRING(40) := 'level=67.5'; answer : STRING(40); info : STRING;`, `
      CASE nState OF
        0:  fbConnect(sRemoteHost := '192.168.0.10', nRemotePort := 5000, bExecute := TRUE);
            IF NOT fbConnect.bBusy THEN
              fbConnect(bExecute := FALSE);
              IF fbConnect.bError THEN nErr := fbConnect.nErrId; nState := 99; ELSE h := fbConnect.hSocket; info := HSOCKET_TO_STRINGEX(h, FALSE, TRUE); nState := 10; END_IF
            END_IF
        10: fbSend(hSocket := h, cbLen := INT_TO_UDINT(LEN(msg)), pSrc := ADR(msg), bExecute := TRUE);
            IF NOT fbSend.bBusy THEN fbSend(bExecute := FALSE); nState := 20; END_IF
        20: fbRecv(hSocket := h, cbLen := SIZEOF(answer), pDest := ADR(answer), bExecute := TRUE);
            IF NOT fbRecv.bBusy THEN fbRecv(bExecute := FALSE); IF fbRecv.nRecBytes > 0 THEN nState := 30; END_IF END_IF
      END_CASE`)
    const refused = good(src, 5)
    expect([v(refused, 'MAIN.nState'), v(refused, 'MAIN.nErr')]).toEqual([99, 0x8007274d])     // WSAECONNREFUSED
    const plc = start(src)
    const server = plc.net.hostListen(5000)!
    for (let i = 0; i < 6; i++) plc.scan()
    const conn = server.accept()!
    expect(conn.readText()).toBe('level=67.5')
    conn.send('ok\0')
    for (let i = 0; i < 6; i++) plc.scan()
    expect([v(plc, 'MAIN.nState'), v(plc, 'MAIN.answer')]).toEqual([30, 'ok'])
    expect(v(plc, 'MAIN.info')).toBe('Handle:0x2 Remote:192.168.0.10:5000')
  })

  it('lets two PLCs on the same network talk through the connection helpers', () => {
    const net = new Net()
    const server = new Plc([{ name: 'MAIN.st', text: prog(`hServer : T_HSERVER; fbConn : FB_ServerClientConnection; fbRecv : FB_SocketReceive; first : BOOL := TRUE; total : DINT; n : DINT; nGot : UDINT;`, `
      IF first THEN first := FALSE; F_CreateServerHnd(hServer, '', '127.0.0.1', 300, LISTEN_MODE_CLOSEALL, TRUE); END_IF
      fbConn(hServer := hServer, bEnable := TRUE);
      IF fbConn.eState = eSOCKET_CONNECTED THEN
        fbRecv(hSocket := fbConn.hSocket, cbLen := SIZEOF(n), pDest := ADR(n), bExecute := TRUE);
        IF NOT fbRecv.bBusy THEN
          fbRecv(bExecute := FALSE);
          IF NOT fbRecv.bError AND fbRecv.nRecBytes = 4 THEN total := total + n; nGot := nGot + 1; END_IF
        END_IF
      END_IF`) }], { ...OPTS, net })
    const client = new Plc([{ name: 'MAIN.st', text: prog(`fbConn : FB_ClientServerConnection; fbSend : FB_SocketSend; bEnable : BOOL := TRUE; value : DINT := 100; nSent : UDINT;`, `
      fbConn(sRemoteHost := '127.0.0.1', nRemotePort := 300, bEnable := bEnable, tReconnect := T#200MS);
      IF fbConn.eState = eSOCKET_CONNECTED AND nSent < 3 THEN
        fbSend(hSocket := fbConn.hSocket, cbLen := SIZEOF(value), pSrc := ADR(value), bExecute := TRUE);
        IF NOT fbSend.bBusy THEN fbSend(bExecute := FALSE); nSent := nSent + 1; value := value + 1; END_IF
      END_IF`) }], { ...OPTS, net })
    expect(errors(server)).toEqual([]); expect(errors(client)).toEqual([])
    // the client starts first, finds nobody, and tries again 200 ms later
    for (let i = 0; i < 5; i++) client.scan()
    expect([v(client, 'MAIN.fbConn.bError'), v(client, 'MAIN.fbConn.nErrId'), v(client, 'MAIN.fbConn.eState')]).toEqual([true, 0x8007274d, 0])
    for (let i = 0; i < 60; i++) { server.scan(); client.scan() }
    expect(v(client, 'MAIN.fbConn.eState')).toBe(1)
    expect(v(server, 'MAIN.fbConn.eState')).toBe(1)
    expect([v(client, 'MAIN.nSent'), v(server, 'MAIN.nGot'), v(server, 'MAIN.total')]).toEqual([3, 3, 303])
    // the client lets go: the server is free again
    set(client, 'MAIN.bEnable', false)
    for (let i = 0; i < 5; i++) { client.scan(); server.scan() }
    expect([v(client, 'MAIN.fbConn.eState'), v(server, 'MAIN.fbConn.eState')]).toEqual([0, 0])
  })

  it('sends and receives UDP datagrams, also to a group', () => {
    const plc = start('TYPE ST_Msg : STRUCT nId : UINT; fValue : LREAL; END_STRUCT END_TYPE\n' + prog(`
      a, b : FB_SocketUdpCreate; fbSend : FB_SocketUdpSendTo; fbRecv : FB_SocketUdpReceiveFrom; fbJoin : FB_SocketUdpAddMulticastAddress;
      n : INT; tx, rx : ST_Msg; from : T_IPv4Addr; fromPort : UDINT; nGot : UDINT; text : STRING(40); nText : UDINT;`, `
      n := n + 1;
      a(sLocalHost := '127.0.0.1', nLocalPort := 1001, bExecute := n >= 1);
      b(sLocalHost := '127.0.0.1', nLocalPort := 1002, bExecute := n >= 1);
      fbJoin(hSocket := b.hSocket, sMulticastAddr := '224.1.1.255', bExecute := n >= 3);
      IF n = 5 THEN tx.nId := 7; tx.fValue := 2.5; END_IF
      fbSend(hSocket := a.hSocket, sRemoteHost := '127.0.0.1', nRemotePort := 1002, cbLen := SIZEOF(tx), pSrc := ADR(tx), bExecute := n = 5 OR n = 6);
      IF nGot = 0 THEN
        fbRecv(hSocket := b.hSocket, cbLen := SIZEOF(rx), pDest := ADR(rx), bExecute := NOT fbRecv.bBusy AND n > 6);
        IF NOT fbRecv.bBusy AND fbRecv.nRecBytes > 0 THEN nGot := fbRecv.nRecBytes; from := fbRecv.sRemoteHost; fromPort := fbRecv.nRemotePort; END_IF
      ELSE
        fbRecv(hSocket := b.hSocket, cbLen := SIZEOF(text), pDest := ADR(text), bExecute := NOT fbRecv.bBusy);
        IF NOT fbRecv.bBusy AND fbRecv.nRecBytes > 0 THEN nText := fbRecv.nRecBytes; END_IF
      END_IF`))
    for (let i = 0; i < 14; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.nGot'), v(plc, 'MAIN.rx.nId'), v(plc, 'MAIN.rx.fValue'), v(plc, 'MAIN.from'), v(plc, 'MAIN.fromPort')]).toEqual([16, 7, 2.5, '127.0.0.1', 1001])
    // from outside: to the group the socket joined, and to a group it did not join
    const host = plc.net.hostUdp(1002 + 1000)!
    const out = plc.net.hostUdp(0)!
    void host
    plc.net.udpSend(v(plc, 'MAIN.a.hSocket.handle'), '224.9.9.9', 1002, [65])
    plc.net.udpSend(v(plc, 'MAIN.a.hSocket.handle'), '224.1.1.255', 1002, [...'to the group'].map(ch => ch.charCodeAt(0)))
    for (let i = 0; i < 6; i++) plc.scan()
    expect([v(plc, 'MAIN.text'), v(plc, 'MAIN.nText')]).toEqual(['to the group', 12])
    out.close()
  })

  it('refuses a second listener on a port, closes everything on request, and starts clean after a reset', () => {
    const plc = start(prog(`l1, l2 : FB_SocketListen; all : FB_SocketCloseAll; l3 : FB_SocketListen; n : INT; go : BOOL;`, `
      n := n + 1;
      l1(nLocalPort := 400, bExecute := TRUE);
      l2(nLocalPort := 400, bExecute := n > 2);
      all(bExecute := go);
      l3(nLocalPort := 400, bExecute := go AND n > 12);`))
    for (let i = 0; i < 6; i++) plc.scan()
    expect([v(plc, 'MAIN.l1.bError'), v(plc, 'MAIN.l2.bError'), v(plc, 'MAIN.l2.nErrId')]).toEqual([false, true, 0x8003])
    expect(plc.net.hostConnect(400)).not.toBeNull()
    set(plc, 'MAIN.go', true)
    for (let i = 0; i < 4; i++) plc.scan()
    expect(plc.net.hostConnect(400)).toBeNull()                // closed with everything else
    for (let i = 0; i < 6; i++) plc.scan()
    expect(v(plc, 'MAIN.l3.bError')).toBe(false)               // the port is free again
    plc.reset()
    expect(plc.net.hostConnect(400)).toBeNull()
    for (let i = 0; i < 4; i++) plc.scan()
    expect(plc.net.hostConnect(400)).not.toBeNull()
  })
})

describe('bytes in the utilities', () => {
  it('shows data as hexadecimal text, as in the example of the manual', () => {
    const plc = good(prog(`number : DWORD := 16#BECF1234; char : BYTE := 16#07; null : UDINT := 0; overflow : ARRAY[0..86] OF BYTE; str : T_MaxString := 'abc';
      sH1, sH2, sH3, sH4, sH5, lower, none : T_MaxString;`, `
      sH1 := DATA_TO_HEXSTR(pData := ADR(str), cbData := LEN(str), FALSE);
      sH2 := DATA_TO_HEXSTR(pData := ADR(number), cbData := SIZEOF(number), FALSE);
      sH3 := DATA_TO_HEXSTR(pData := ADR(char), cbData := SIZEOF(char), FALSE);
      sH4 := DATA_TO_HEXSTR(pData := ADR(null), cbData := SIZEOF(null), FALSE);
      sH5 := DATA_TO_HEXSTR(pData := ADR(overflow), cbData := SIZEOF(overflow), FALSE);
      lower := DATA_TO_HEXSTR(ADR(number), 4, TRUE);
      none := DATA_TO_HEXSTR(ADR(number), 0, FALSE);`))
    expect([v(plc, 'MAIN.sH1'), v(plc, 'MAIN.sH2'), v(plc, 'MAIN.sH3'), v(plc, 'MAIN.sH4')]).toEqual(['61 62 63', '34 12 CF BE', '07', '00 00 00 00'])
    expect(v(plc, 'MAIN.sH5')).toBe(Array(85).fill('00').join(' ') + '.')
    expect([v(plc, 'MAIN.lower'), v(plc, 'MAIN.none')]).toEqual(['34 12 cf be', ''])
  })

  it('splits a buffer into pieces, as in the example of the manual', () => {
    const plc = good(prog(`buffer : ARRAY[1..12] OF BYTE := [16#A, 1, 2, 3, 4, 16#B, 1, 2, 3, 4, 16#C, 1]; fbSplit : FB_MemBufferSplit; sHex : T_MaxString; all : T_MaxString; n : INT; last : BOOL;`, `
      IF n = 0 THEN
        fbSplit.eCmd := eEnumCmd_First;
        REPEAT
          fbSplit(pBuffer := ADR(buffer), cbBuffer := SIZEOF(buffer), cbSize := 5);
          IF fbSplit.bOk THEN
            sHex := DATA_TO_HEXSTR(pData := fbSplit.pSegment, cbData := fbSplit.cbSegment, FALSE);
            all := CONCAT(CONCAT(all, sHex), '|');
            last := fbSplit.bEOS;
            fbSplit.eCmd := eEnumCmd_Next;
            n := n + 1;
          END_IF
        UNTIL NOT fbSplit.bOk
        END_REPEAT
      END_IF`))
    expect(v(plc, 'MAIN.all')).toBe('0A 01 02 03 04|0B 01 02 03 04|0C 01|')
    expect([v(plc, 'MAIN.n'), v(plc, 'MAIN.last')]).toEqual([3, true])
  })

  it('queues blocks of bytes', () => {
    const plc = good('TYPE ST_Frame : STRUCT nId : UINT; fValue : REAL; END_STRUCT END_TYPE\n' + prog(`rb : FB_MemRingBuffer; store : ARRAY[0..39] OF BYTE; a, b, out : ST_Frame; small : BYTE; text, back : STRING(10) := 'hi';
      ok1, ok2, ok3, okSmall, okEmpty : BOOL; need : UDINT; n1, n2 : UDINT; size : UDINT; first : UINT; done : BOOL;`, `
      IF NOT done THEN
        done := TRUE;
        a.nId := 1; a.fValue := 1.5; b.nId := 2; b.fValue := 2.5;
        rb(pBuffer := ADR(store), cbBuffer := SIZEOF(store));
        rb.A_AddTail(pWrite := ADR(a), cbWrite := SIZEOF(a)); ok1 := rb.bOk;
        rb.A_AddTail(pWrite := ADR(b), cbWrite := SIZEOF(b)); ok2 := rb.bOk;
        rb.A_AddTail(pWrite := ADR(text), cbWrite := SIZEOF(text)); ok3 := rb.bOk;
        n1 := rb.nCount; size := rb.cbSize;
        rb.A_GetHead(pRead := ADR(small), cbRead := SIZEOF(small)); okSmall := rb.bOk; need := rb.cbReturn;
        rb.A_RemoveHead(pRead := ADR(out), cbRead := SIZEOF(out)); first := out.nId;
        rb.A_RemoveHead(pRead := ADR(out), cbRead := SIZEOF(out));
        rb.A_RemoveHead(pRead := ADR(back), cbRead := SIZEOF(back));
        rb.A_RemoveHead(pRead := ADR(out), cbRead := SIZEOF(out)); okEmpty := rb.bOk;
        n2 := rb.nCount;
      END_IF`), 2)
    expect([v(plc, 'MAIN.ok1'), v(plc, 'MAIN.ok2'), v(plc, 'MAIN.ok3')]).toEqual([true, true, true])
    expect([v(plc, 'MAIN.n1'), v(plc, 'MAIN.size')]).toEqual([3, 8 + 4 + 8 + 4 + 11 + 4])
    expect([v(plc, 'MAIN.okSmall'), v(plc, 'MAIN.need')]).toEqual([false, 8])
    expect([v(plc, 'MAIN.first'), v(plc, 'MAIN.out.nId'), v(plc, 'MAIN.out.fValue'), v(plc, 'MAIN.okEmpty'), v(plc, 'MAIN.n2'), v(plc, 'MAIN.back')]).toEqual([1, 2, 2.5, false, 0, 'hi'])
  })

  it('copies a string through pointers and writes single characters', () => {
    const plc = good(prog(`src : STRING(40) := 'a long piece of text'; dst : STRING(10); fits, cut : BOOL; s : STRING(20) := 'pump-A1'; t : STRING(20) := 'abcdef'; c : BYTE;`, `
      cut := STRNCPY(ADR(dst), ADR(src), SIZEOF(dst));
      fits := STRNCPY(ADR(t), ADR(dst), SIZEOF(t));
      s[5] := 16#42;
      c := s[5];
      s[7] := 16#58;
      src[6] := 0;`))
    expect([v(plc, 'MAIN.dst'), v(plc, 'MAIN.cut'), v(plc, 'MAIN.fits'), v(plc, 'MAIN.t')]).toEqual(['a long pie', false, true, 'a long pie'])
    expect([v(plc, 'MAIN.s'), v(plc, 'MAIN.c'), v(plc, 'MAIN.src')]).toEqual(['pump-B1X', 0x42, 'a long'])
  })
})

describe('time zones, setting the clock and distributed clock time', () => {
  const WEST_EUROPE = `(bias := -60, standardName := 'W. Europe Standard Time', standardDate := (wYear := 0, wMonth := 10, wDayOfWeek := 0, wDay := 5, wHour := 3),
        standardBias := 0, daylightName := 'W. Europe Daylight Time', daylightDate := (wYear := 0, wMonth := 3, wDayOfWeek := 0, wDay := 5, wHour := 2), daylightBias := -60)`

  it('turns local time into UTC and back by the rules of a time zone', () => {
    const plc = good(prog(`tz : ST_TimeZoneInformation := ${WEST_EUROPE};
      toUtc : FB_TzSpecificLocalTimeToSystemTime; toLocal : FB_SystemTimeToTzSpecificLocalTime;
      winter, summer, back1, back2 : STRING; idWinter, idSummer : E_TimeZoneID;`, `
      toUtc(in := STRING_TO_SYSTEMTIME('2026-12-09-14:30:00.000'), tzInfo := tz); winter := SYSTEMTIME_TO_STRING(toUtc.out); idWinter := toUtc.eTzID;
      toUtc(in := STRING_TO_SYSTEMTIME('2026-07-01-14:30:00.000'), tzInfo := tz); summer := SYSTEMTIME_TO_STRING(toUtc.out); idSummer := toUtc.eTzID;
      toLocal(in := STRING_TO_SYSTEMTIME('2026-12-09-13:30:00.000'), tzInfo := tz); back1 := SYSTEMTIME_TO_STRING(toLocal.out);
      toLocal(in := STRING_TO_SYSTEMTIME('2026-07-01-12:30:00.000'), tzInfo := tz); back2 := SYSTEMTIME_TO_STRING(toLocal.out);`))
    expect([v(plc, 'MAIN.winter'), v(plc, 'MAIN.idWinter'), v(plc, 'MAIN.summer'), v(plc, 'MAIN.idSummer')]).toEqual(['2026-12-09-13:30:00.000', 1, '2026-07-01-12:30:00.000', 2])
    expect([v(plc, 'MAIN.back1'), v(plc, 'MAIN.back2')]).toEqual(['2026-12-09-14:30:00.000', '2026-07-01-14:30:00.000'])
  })

  it('handles the days the clock changes: 29 March and 25 October 2026', () => {
    const plc = good(prog(`tz : ST_TimeZoneInformation := ${WEST_EUROPE};
      toUtc : FB_TzSpecificLocalTimeToSystemTime; toLocal : FB_SystemTimeToTzSpecificLocalTime;
      before, after, a, b, l1, l2, l3 : STRING; aB, bB, l2B, l3B : BOOL;`, `
      toUtc(in := STRING_TO_SYSTEMTIME('2026-03-29-01:59:00.000'), tzInfo := tz); before := SYSTEMTIME_TO_STRING(toUtc.out);
      toUtc(in := STRING_TO_SYSTEMTIME('2026-03-29-03:01:00.000'), tzInfo := tz); after := SYSTEMTIME_TO_STRING(toUtc.out);
      // 02:30 comes twice on 25 October: first in summer time, then, after the clock went back, in winter time
      toUtc(in := STRING_TO_SYSTEMTIME('2026-10-25-02:30:00.000'), tzInfo := tz); a := SYSTEMTIME_TO_STRING(toUtc.out); aB := toUtc.bB;
      toUtc(in := STRING_TO_SYSTEMTIME('2026-10-25-02:59:00.000'), tzInfo := tz);
      toUtc(in := STRING_TO_SYSTEMTIME('2026-10-25-02:00:00.000'), tzInfo := tz);
      toUtc(in := STRING_TO_SYSTEMTIME('2026-10-25-02:30:00.000'), tzInfo := tz); b := SYSTEMTIME_TO_STRING(toUtc.out); bB := toUtc.bB;
      toLocal(in := STRING_TO_SYSTEMTIME('2026-03-29-01:00:00.000'), tzInfo := tz); l1 := SYSTEMTIME_TO_STRING(toLocal.out);
      toLocal(in := STRING_TO_SYSTEMTIME('2026-10-25-00:30:00.000'), tzInfo := tz); l2 := SYSTEMTIME_TO_STRING(toLocal.out); l2B := toLocal.bB;
      toLocal(in := STRING_TO_SYSTEMTIME('2026-10-25-01:30:00.000'), tzInfo := tz); l3 := SYSTEMTIME_TO_STRING(toLocal.out); l3B := toLocal.bB;`))
    expect([v(plc, 'MAIN.before'), v(plc, 'MAIN.after')]).toEqual(['2026-03-29-00:59:00.000', '2026-03-29-01:01:00.000'])
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.aB'), v(plc, 'MAIN.b'), v(plc, 'MAIN.bB')]).toEqual(['2026-10-25-00:30:00.000', false, '2026-10-25-01:30:00.000', true])
    expect([v(plc, 'MAIN.l1'), v(plc, 'MAIN.l2'), v(plc, 'MAIN.l2B'), v(plc, 'MAIN.l3'), v(plc, 'MAIN.l3B')]).toEqual(['2026-03-29-03:00:00.000', '2026-10-25-02:30:00.000', false, '2026-10-25-02:30:00.000', true])
  })

  it('reads and sets the time zone and the clock of the simulated PLC', () => {
    const plc = start(prog(`get : FB_GetTimeZoneInformation; set : FB_SetTimeZoneInformation; clock : NT_SetLocalTime; local : FB_LocalSystemTime; id : FB_GetLocalAmsNetId;
      n : INT; bias0, bias1 : DINT; t0, t1, t2 : STRING; newTz : ST_TimeZoneInformation; netId : T_AmsNetId; b3 : BYTE; bad : NT_SetLocalTime; badId : UDINT;`, `
      n := n + 1;
      local(bEnable := TRUE);
      get(bExecute := n = 1 OR n = 8);
      id(bExecute := TRUE); netId := id.AddrString; b3 := id.AddrBytes[3];
      IF n = 3 THEN bias0 := get.tzInfo.bias; t0 := SYSTEMTIME_TO_STRING(local.systemTime); END_IF
      newTz.bias := 420;
      set(tzInfo := newTz, bExecute := n >= 4);
      IF n = 7 THEN t1 := SYSTEMTIME_TO_STRING(local.systemTime); END_IF
      IF n = 10 THEN bias1 := get.tzInfo.bias; END_IF
      clock(TIMESTR := STRING_TO_SYSTEMTIME('2030-01-02-03:04:05.000'), START := n >= 11);
      IF n = 14 THEN t2 := SYSTEMTIME_TO_STRING(local.systemTime); END_IF
      bad(START := n >= 2); IF NOT bad.BUSY THEN badId := bad.ERRID; END_IF`))
    for (let i = 0; i < 14; i++) plc.scan()
    expect(plc.fault).toBeNull()
    // the test PLC starts at 14:30:05.250 UTC, one hour ahead of UTC; scan 3 is 20 ms later
    expect([v(plc, 'MAIN.bias0'), v(plc, 'MAIN.t0')]).toEqual([-60, '2026-12-09-15:30:05.270'])
    expect([v(plc, 'MAIN.t1'), v(plc, 'MAIN.bias1')]).toEqual(['2026-12-09-07:30:05.310', 420])
    // the new clock was set in scan 12; scan 14 is 20 ms on
    expect(v(plc, 'MAIN.t2')).toBe('2030-01-02-03:04:05.020')
    expect([v(plc, 'MAIN.netId'), v(plc, 'MAIN.b3'), v(plc, 'MAIN.badId')]).toEqual(['127.0.0.1.1.1', 1, 0x705])
  })

  it('converts between a time structure and distributed clock time', () => {
    const plc = good(prog(`syst : TIMESTRUCT := (wYear := 2009, wMonth := 9, wDay := 16, wHour := 12, wMinute := 22, wSecond := 44, wMilliseconds := 123);
      dc, zero, old, now : T_DCTIME64; back, text : STRING; ok : BOOL; w : WSTRING := "pumpe"; s : STRING(3); s2 : STRING; cut, fits : BOOL;`, `
      dc := SYSTEMTIME_TO_DCTIME64(syst, 0, 0);
      back := SYSTEMTIME_TO_STRING(DCTIME64_TO_SYSTEMTIME(dc));
      zero := SYSTEMTIME_TO_DCTIME64(STRING_TO_SYSTEMTIME('2000-01-01-00:00:00.000'), 0, 0);
      old := SYSTEMTIME_TO_DCTIME64(STRING_TO_SYSTEMTIME('1999-12-31-23:59:59.000'), 0, 0);
      now := F_GetCurDcTickTime64();
      text := SYSTEMTIME_TO_STRING(DCTIME64_TO_SYSTEMTIME(now));
      // half a millisecond later: right to well under a microsecond, which is all a number this large keeps
      zero := zero + 0; ok := SYSTEMTIME_TO_DCTIME64(syst, 500, 0) - dc > 499900 AND SYSTEMTIME_TO_DCTIME64(syst, 500, 0) - dc < 500100;
      cut := WSTRING_TO_STRING2(ADR(s), ADR(w), SIZEOF(s)); fits := WSTRING_TO_STRING2(ADR(s2), ADR(w), SIZEOF(s2));`))
    // 3546 days and 12:22:44.123 after 1 January 2000
    expect(v(plc, 'MAIN.dc')).toBe((3546 * 86400 + 12 * 3600 + 22 * 60 + 44) * 1e9 + 123e6)
    expect([v(plc, 'MAIN.back'), v(plc, 'MAIN.zero'), v(plc, 'MAIN.old'), v(plc, 'MAIN.ok')]).toEqual(['2009-09-16-12:22:44.123', 0, 0, true])
    expect(v(plc, 'MAIN.text')).toBe('2026-12-09-14:30:05.250')
    expect([v(plc, 'MAIN.s'), v(plc, 'MAIN.cut'), v(plc, 'MAIN.s2'), v(plc, 'MAIN.fits')]).toEqual(['pum', false, 'pumpe', true])
  })

  it('names the variable a pointer points at', () => {
    const plc = good('TYPE ST_Axis : STRUCT fPos : LREAL; aLimits : ARRAY[1..2] OF INT; END_STRUCT END_TYPE\nFUNCTION_BLOCK FB_Cell\nVAR stAxis : ARRAY[0..2] OF ST_Axis; bReady : BOOL; END_VAR\nEND_FUNCTION_BLOCK\n'
      + prog(`json : FB_JsonReadWriteDataType; cell : FB_Cell; n : INT; a, b, c, d, e, none : STRING(255); buf : STRING(40); small : STRING(5); size, zero : UDINT; local : INT;`, `
      a := json.GetSymbolNameByAddress(SIZEOF(n), ADR(n));
      b := json.GetSymbolNameByAddress(nData := SIZEOF(cell), pData := ADR(cell));
      c := json.GetSymbolNameByAddress(SIZEOF(cell.stAxis[2]), ADR(cell.stAxis[2]));
      d := json.GetSymbolNameByAddress(8, ADR(cell.stAxis[1].fPos));
      e := json.GetSymbolNameByAddress(2, ADR(cell.stAxis[0].aLimits[2]));
      size := json.CopySymbolNameByAddress(1, ADR(cell.bReady), buf, SIZEOF(buf));
      zero := json.CopySymbolNameByAddress(1, ADR(cell.bReady), small, SIZEOF(small));`) + '\nVAR_GLOBAL\n  gLevel : REAL;\nEND_VAR')
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.d'), v(plc, 'MAIN.e')]).toEqual(['MAIN.n', 'MAIN.cell', 'MAIN.cell.stAxis[2]', 'MAIN.cell.stAxis[1].fPos', 'MAIN.cell.stAxis[0].aLimits[2]'])
    expect([v(plc, 'MAIN.buf'), v(plc, 'MAIN.size'), v(plc, 'MAIN.small'), v(plc, 'MAIN.zero')]).toEqual(['MAIN.cell.bReady', 17, '', 0])
  })
})

describe('names from open-source libraries', () => {
  it('says that a TcOpen name comes from a library the command line can compile along', () => {
    const plc = run(prog('t : TcoCore.TcoTask; i : ITcoObject;', ''))
    expect(errors(plc)[0]).toBe('Unknown type "TcoTask". It comes from TcOpen (the TcoCore family of open-source libraries). The firstscan command compiles such a library together with your project when the library\'s own project is in the same repository')
    expect(errors(plc)[1]).toMatch(/^Unknown type "ITcoObject"\. It comes from TcOpen/)
  })
})

describe('sockets with TLS', () => {
  /** A TLS server with a shared secret that answers every message with "ok:" and the message. */
  const SERVER = (key: string) => prog(`
    fbCreate : FB_TlsSocketCreate := (bListener := TRUE); fbPsk : FB_TlsSocketSetPsk; fbListen : FB_TlsSocketListen; fbAccept : FB_SocketAccept;
    fbRecv : FB_SocketReceive; fbSend : FB_SocketSend; hListener, hSocket : T_HSOCKET; nState : INT; nErr : UDINT;
    key : STRING(20) := '${key}'; rx : STRING(40); tx : STRING(60);`, `
    CASE nState OF
      0:  fbCreate(bExecute := TRUE);
          IF NOT fbCreate.bBusy THEN fbCreate(bExecute := FALSE); hListener := fbCreate.hSocket; nState := 1; END_IF
      1:  fbPsk(hSocket := hListener, sIdentity := 'line1', pskKey := ADR(key), pskKeyLen := INT_TO_UDINT(LEN(key)), bExecute := TRUE);
          IF NOT fbPsk.bBusy THEN fbPsk(bExecute := FALSE); IF fbPsk.bError THEN nErr := fbPsk.nErrId; nState := 99; ELSE nState := 2; END_IF END_IF
      2:  fbListen(sLocalHost := '127.0.0.1', nLocalPort := 8883, hListener := hListener, bExecute := TRUE);
          IF NOT fbListen.bBusy THEN fbListen(hListener := hListener, bExecute := FALSE); IF fbListen.bError THEN nErr := fbListen.nErrId; nState := 99; ELSE nState := 10; END_IF END_IF
      10: fbAccept(hListener := hListener, bExecute := TRUE);
          IF NOT fbAccept.bBusy THEN fbAccept(bExecute := FALSE); IF fbAccept.bAccepted THEN hSocket := fbAccept.hSocket; nState := 20; END_IF END_IF
      20: fbRecv(hSocket := hSocket, cbLen := SIZEOF(rx), pDest := ADR(rx), bExecute := TRUE);
          IF NOT fbRecv.bBusy THEN fbRecv(bExecute := FALSE); IF fbRecv.bError THEN nState := 10; ELSIF fbRecv.nRecBytes > 0 THEN tx := CONCAT('ok:', rx); nState := 30; END_IF END_IF
      30: fbSend(hSocket := hSocket, cbLen := INT_TO_UDINT(LEN(tx)) + 1, pSrc := ADR(tx), bExecute := TRUE);
          IF NOT fbSend.bBusy THEN fbSend(bExecute := FALSE); nState := 20; END_IF
    END_CASE`)
  const CLIENT = (key: string, identity = 'line1') => prog(`
    fbCreate : FB_TlsSocketCreate; fbPsk : FB_TlsSocketSetPsk; fbConnect : FB_TlsSocketConnect; fbLate : FB_TlsSocketSetPsk;
    fbSend : FB_SocketSend; fbRecv : FB_SocketReceive; h : T_HSOCKET; nState : INT; nErr, nLate : UDINT;
    key : STRING(20) := '${key}'; msg : STRING(20) := 'hello'; answer : STRING(60);`, `
    CASE nState OF
      0:  fbCreate(bExecute := TRUE);
          IF NOT fbCreate.bBusy THEN fbCreate(bExecute := FALSE); h := fbCreate.hSocket; nState := 1; END_IF
      1:  fbPsk(hSocket := h, sIdentity := '${identity}', pskKey := ADR(key), pskKeyLen := INT_TO_UDINT(LEN(key)), bExecute := TRUE);
          IF NOT fbPsk.bBusy THEN fbPsk(bExecute := FALSE); nState := 2; END_IF
      2:  fbConnect(sRemoteHost := '127.0.0.1', nRemotePort := 8883, hSocket := h, bExecute := TRUE);
          IF NOT fbConnect.bBusy THEN fbConnect(hSocket := h, bExecute := FALSE); IF fbConnect.bError THEN nErr := fbConnect.nErrId; nState := 99; ELSE nState := 3; END_IF END_IF
      3:  // a setting after the connection is refused
          fbLate(hSocket := h, sIdentity := 'x', pskKey := ADR(key), pskKeyLen := 1, bExecute := TRUE);
          IF NOT fbLate.bBusy THEN fbLate(bExecute := FALSE); nLate := fbLate.nErrId; nState := 10; END_IF
      10: fbSend(hSocket := h, cbLen := INT_TO_UDINT(LEN(msg)) + 1, pSrc := ADR(msg), bExecute := TRUE);
          IF NOT fbSend.bBusy THEN fbSend(bExecute := FALSE); nState := 20; END_IF
      20: fbRecv(hSocket := h, cbLen := SIZEOF(answer), pDest := ADR(answer), bExecute := TRUE);
          IF NOT fbRecv.bBusy THEN fbRecv(bExecute := FALSE); IF fbRecv.nRecBytes > 0 THEN nState := 30; END_IF END_IF
    END_CASE`)
  const pair = (serverKey: string, clientKey: string, identity?: string) => {
    const net = new Net()
    const server = new Plc([{ name: 'MAIN.st', text: SERVER(serverKey) }], { ...OPTS, net })
    const client = new Plc([{ name: 'MAIN.st', text: CLIENT(clientKey, identity) }], { ...OPTS, net })
    expect(errors(server)).toEqual([]); expect(errors(client)).toEqual([])
    for (let i = 0; i < 12; i++) server.scan()
    for (let i = 0; i < 40; i++) { server.scan(); client.scan() }
    return { server, client, net }
  }

  it('connects two PLCs that share a secret', () => {
    const { server, client } = pair('s3cret-key', 's3cret-key')
    expect([v(client, 'MAIN.nState'), v(client, 'MAIN.answer'), v(client, 'MAIN.nErr')]).toEqual([30, 'ok:hello', 0])
    expect(v(server, 'MAIN.hSocket.remoteAddr.sAddr')).toBe('127.0.0.1')
    expect(v(client, 'MAIN.h.remoteAddr.nPort')).toBe(8883)
    expect(v(client, 'MAIN.nLate')).toBe(0x8080)            // TCPADSERROR_TLS_INVALID_STATE
  })

  it('refuses a wrong secret, a wrong identity and a client without TLS', () => {
    const wrongKey = pair('s3cret-key', 'other-key')
    expect([v(wrongKey.client, 'MAIN.nState'), v(wrongKey.client, 'MAIN.nErr')]).toEqual([99, 0x8089])       // TCPADSERROR_TLS_HANDSHAKE_FAIL
    const wrongName = pair('s3cret-key', 's3cret-key', 'line2')
    expect(v(wrongName.client, 'MAIN.nErr')).toBe(0x8089)
    // from outside: without TLS, with the wrong secret, with the right one
    const { net, server } = pair('s3cret-key', 's3cret-key')
    expect(net.hostConnect(8883)).toBeNull()
    expect(net.hostConnect(8883, { identity: 'line1', key: 'nope' })).toBeNull()
    const conn = net.hostConnect(8883, { identity: 'line1', key: 's3cret-key' })!
    expect(conn).not.toBeNull()
    void server
  })

  it('uses certificates: each side must have been given what the other asks for', () => {
    const src = (ca: boolean, cert: boolean, noCheck: boolean) => prog(`
      mk, mkL : FB_TlsSocketCreate; ca : FB_TlsSocketAddCa; cert, certL : FB_TlsSocketSetCert; con : FB_TlsSocketConnect; lis : FB_TlsSocketListen;
      h, hL : T_HSOCKET; n : INT; flags : ST_TlsConnectFlags; noPath : FB_TlsSocketAddCa; nNoPath : UDINT;`, `
      n := n + 1;
      flags.bNoServerCertCheck := ${noCheck ? 'TRUE' : 'FALSE'};
      mkL(bListener := TRUE, bExecute := TRUE); IF n = 2 THEN hL := mkL.hSocket; END_IF
      certL(hSocket := hL, sCertPath := 'c:\\\\certs\\\\server.crt', sKeyPath := 'c:\\\\certs\\\\server.key', bExecute := n >= 3);
      lis(nLocalPort := 443, hListener := hL, bExecute := n >= 5);
      mk(bExecute := TRUE); IF n = 2 THEN h := mk.hSocket; END_IF
      ${ca ? "ca(hSocket := h, sCaPath := 'c:\\\\certs\\\\ca.crt', bExecute := n >= 3);" : ''}
      ${cert ? "cert(hSocket := h, sCertPath := 'c:\\\\certs\\\\client.crt', sKeyPath := 'c:\\\\certs\\\\client.key', bExecute := n >= 3);" : ''}
      noPath(hSocket := h, sCaPath := '', bExecute := n >= 3); nNoPath := noPath.nErrId;
      con(sRemoteHost := 'plc.example', nRemotePort := 443, flags := flags, hSocket := h, bExecute := n >= 8);`)
    const result = (ca: boolean, cert: boolean, noCheck = false) => { const plc = good(src(ca, cert, noCheck), 12); return [v(plc, 'MAIN.con.bError'), v(plc, 'MAIN.con.nErrId'), v(plc, 'MAIN.nNoPath')] }
    expect(result(true, true)).toEqual([false, 0, 0x8081])           // an empty path: the CA certificate is not found
    expect(result(false, true)).toEqual([true, 0x8087, 0x8081])      // nothing to check the server against
    expect(result(false, true, true)).toEqual([false, 0, 0x8081])    // told not to check
    expect(result(true, false)).toEqual([true, 0x8087, 0x8081])      // the server asks for a client certificate
  })
})

describe('MQTT 5', () => {
  const SETUP = `
    IF NOT bSet THEN bSet := TRUE; c.sClientId := 'unit-1'; END_IF
    c.Execute(TRUE);`

  it('sends and receives user properties, a content type and subscription identifiers', () => {
    const plc = start(prog(`c : FB_IotMqtt5Client; m : FB_IotMqtt5Message; pub : FB_IotMqtt5PublishProperties; sub : FB_IotMqtt5SubscribeProperties;
      bSet, bSubscribed, bSent, bRetainOk : BOOL; sTopic : STRING := 'plant/line1/state'; sFilter : STRING := 'plant/#'; sPayload : STRING(80) := 'running';
      sRcv, sType, sName0, sValue0, sByName, sMissing : STRING(80); nProps, nIds : UINT; aIds : ARRAY[1..4] OF UDINT; hr1, hr2, hrAdd : HRESULT; nGot : UDINT;`, SETUP + `
      IF c.bConnected THEN
        bRetainOk := c.fbConnAckProps.bPropertiesAvailable AND c.fbConnAckProps.bRetainAvailable;
        IF NOT bSubscribed THEN
          sub.nSubId := 42;
          bSubscribed := c.Subscribe(sTopic := sFilter, eQoS := TcIotMqttQos.AtLeastOnceDelivery, pProps := sub.pSubscribeProperties);
        ELSIF NOT bSent THEN
          pub.sContentType := 'text/plain'; pub.bPayloadUtf8 := TRUE;
          pub.ClearUserProperties();
          hrAdd := pub.AddUserProperty('shift', 'night');
          pub.AddUserProperty('operator', 'Sven');
          bSent := c.Publish(sTopic := sTopic, pPayload := ADR(sPayload), nPayloadSize := LEN2(ADR(sPayload)) + 1, eQoS := TcIotMqttQos.AtLeastOnceDelivery,
                             bRetain := FALSE, bQueue := FALSE, pProps := pub.pPublishProperties);
        END_IF
      END_IF
      IF c.fbMessageQueue.nQueuedMessages > 0 THEN
        IF c.fbMessageQueue.Dequeue(fbMessage := m) THEN
          nGot := nGot + 1;
          m.GetPayload(pPayload := ADR(sRcv), nPayloadSize := SIZEOF(sRcv), bSetNullTermination := FALSE);
          sType := m.sContentType; nProps := m.nUserPropertyCnt; nIds := m.nSubIdCnt;
          m.GetUserPropertyByIdx(nIdx := 0, pName := ADR(sName0), nNameSize := SIZEOF(sName0), pValue := ADR(sValue0), nValueSize := SIZEOF(sValue0));
          hr1 := m.GetUserPropertyValueByName(sName := 'operator', pValue := ADR(sByName), nValueSize := SIZEOF(sByName));
          hr2 := m.GetUserPropertyValueByName(sName := 'nobody', pValue := ADR(sMissing), nValueSize := SIZEOF(sMissing));
          m.GetSubIds(aSubIds := aIds);
        END_IF
      END_IF`))
    const heard: any[] = []
    plc.mqtt.onPublish(m => heard.push(m))
    for (let i = 0; i < 8; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.bRetainOk'), v(plc, 'MAIN.nGot'), v(plc, 'MAIN.sRcv'), v(plc, 'MAIN.sType'), v(plc, 'MAIN.nProps'), v(plc, 'MAIN.nIds')]).toEqual([true, 1, 'running', 'text/plain', 2, 1])
    expect([v(plc, 'MAIN.sName0'), v(plc, 'MAIN.sValue0'), v(plc, 'MAIN.sByName'), v(plc, 'MAIN.hr1'), v(plc, 'MAIN.hrAdd')]).toEqual(['shift', 'night', 'Sven', 0, 0])
    expect(v(plc, 'MAIN.hr2')).toBeLessThan(0)
    expect(v(plc, 'MAIN.aIds')).toEqual([42, 0, 0, 0])
    expect(heard[0].props).toEqual({ contentType: 'text/plain', utf8: true, user: [['shift', 'night'], ['operator', 'Sven']] })
    // from outside, with properties of its own
    plc.mqtt.publish('plant/line2/state', 'stopped', { props: { contentType: 'text/x-state', user: [['operator', 'Uwe']] } })
    plc.scan(); plc.scan()
    expect([v(plc, 'MAIN.nGot'), v(plc, 'MAIN.sRcv'), v(plc, 'MAIN.sType'), v(plc, 'MAIN.sByName')]).toEqual([2, 'stopped', 'text/x-state', 'Uwe'])
  })

  it('asks and answers: a request names where the answer goes and what comes back with it', () => {
    const plc = start(prog(`req, res : FB_IotMqtt5Client; m, a : FB_IotMqtt5Message; noProps : FB_IotMqtt5PublishProperties;
      n : INT; sAsk : STRING := 'service/add'; sBack : STRING := 'service/add/answers'; sQuestion : STRING(40) := '2+3'; sAnswer : STRING(40);
      sGot, sWhere, sResult : STRING(80); nTicket : UDINT := 7001; nTicketSeen, nTicketBack : UDINT; hr : HRESULT; b1, b2, bAsked, bAnswered : BOOL;`, `
      n := n + 1;
      IF n = 1 THEN req.sClientId := 'asker'; res.sClientId := 'answerer'; END_IF
      req.Execute(TRUE); res.Execute(TRUE);
      IF n = 2 THEN b1 := res.Subscribe(sTopic := sAsk, eQoS := TcIotMqttQos.AtMostOnceDelivery, pProps := NULL); b2 := req.Subscribe(sTopic := sBack, eQoS := TcIotMqttQos.AtMostOnceDelivery, pProps := 0); END_IF
      IF n = 3 THEN
        bAsked := req.Request(sTopic := sAsk, sResponseTopic := sBack, pPayload := ADR(sQuestion), nPayloadSize := LEN2(ADR(sQuestion)) + 1, eQoS := TcIotMqttQos.AtMostOnceDelivery,
                              bRetain := FALSE, bQueue := FALSE, pProps := noProps.pPublishProperties, pCorrelationData := ADR(nTicket), nCorrelationDataSize := SIZEOF(nTicket));
      END_IF
      IF res.fbMessageQueue.nQueuedMessages > 0 AND_THEN res.fbMessageQueue.Dequeue(fbMessage := m) THEN
        m.GetPayload(ADR(sGot), SIZEOF(sGot), FALSE);
        hr := m.GetResponseTopic(pResponseTopic := ADR(sWhere), nResponseTopicSize := SIZEOF(sWhere));
        m.GetCorrelationData(ADR(nTicketSeen), SIZEOF(nTicketSeen));
        sAnswer := '5';
        bAnswered := res.Response(sResponseTopic := sWhere, pPayload := ADR(sAnswer), nPayloadSize := LEN2(ADR(sAnswer)) + 1, eQoS := TcIotMqttQos.AtMostOnceDelivery,
                                  bRetain := FALSE, bQueue := FALSE, pProps := noProps.pPublishProperties, pCorrelationData := ADR(nTicketSeen), nCorrelationDataSize := SIZEOF(nTicketSeen));
      END_IF
      IF req.fbMessageQueue.nQueuedMessages > 0 AND_THEN req.fbMessageQueue.Dequeue(fbMessage := a) THEN
        a.GetPayload(ADR(sResult), SIZEOF(sResult), FALSE);
        a.GetCorrelationData(ADR(nTicketBack), SIZEOF(nTicketBack));
      END_IF`))
    for (let i = 0; i < 8; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.b1'), v(plc, 'MAIN.b2'), v(plc, 'MAIN.bAsked'), v(plc, 'MAIN.bAnswered'), v(plc, 'MAIN.hr')]).toEqual([true, true, true, true, 0])
    expect([v(plc, 'MAIN.sGot'), v(plc, 'MAIN.sWhere'), v(plc, 'MAIN.nTicketSeen'), v(plc, 'MAIN.sResult'), v(plc, 'MAIN.nTicketBack')]).toEqual(['2+3', 'service/add/answers', 7001, '5', 7001])
  })

  it('keeps a client from getting its own messages back when it asks for that, and handles retained messages as asked', () => {
    const plc = start(prog(`a, b : FB_IotMqtt5Client; ma, mb : FB_IotMqtt5Message; sub : FB_IotMqtt5SubscribeProperties; n : INT; t : STRING := 'news'; p : STRING(20) := 'hello';
      nA, nB : UDINT; late : FB_IotMqtt5Client; lateSub : FB_IotMqtt5SubscribeProperties; ml : FB_IotMqtt5Message; nLate : UDINT; kept : STRING := 'kept';`, `
      n := n + 1;
      IF n = 1 THEN a.sClientId := 'a'; b.sClientId := 'b'; late.sClientId := 'late'; END_IF
      a.Execute(TRUE); b.Execute(TRUE); late.Execute(n >= 6);
      IF n = 2 THEN sub.bNoLocal := TRUE; a.Subscribe(sTopic := t, eQoS := TcIotMqttQos.AtMostOnceDelivery, pProps := sub.pSubscribeProperties); b.Subscribe(sTopic := t, eQoS := TcIotMqttQos.AtMostOnceDelivery, pProps := 0); END_IF
      IF n = 3 THEN a.Publish(sTopic := t, pPayload := ADR(p), nPayloadSize := 6, eQoS := TcIotMqttQos.AtMostOnceDelivery, bRetain := FALSE, bQueue := FALSE, pProps := 0); END_IF
      IF n = 4 THEN a.Publish(sTopic := kept, pPayload := ADR(p), nPayloadSize := 6, eQoS := TcIotMqttQos.AtMostOnceDelivery, bRetain := TRUE, bQueue := FALSE, pProps := 0); END_IF
      IF n = 7 THEN lateSub.nRetainHandling := 2; late.Subscribe(sTopic := kept, eQoS := TcIotMqttQos.AtMostOnceDelivery, pProps := lateSub.pSubscribeProperties); END_IF
      IF n = 9 THEN lateSub.nRetainHandling := 0; late.Subscribe(sTopic := kept, eQoS := TcIotMqttQos.AtMostOnceDelivery, pProps := lateSub.pSubscribeProperties); END_IF
      IF a.fbMessageQueue.nQueuedMessages > 0 AND_THEN a.fbMessageQueue.Dequeue(fbMessage := ma) THEN nA := nA + 1; END_IF
      IF b.fbMessageQueue.nQueuedMessages > 0 AND_THEN b.fbMessageQueue.Dequeue(fbMessage := mb) THEN nB := nB + 1; END_IF
      IF late.fbMessageQueue.nQueuedMessages > 0 AND_THEN late.fbMessageQueue.Dequeue(fbMessage := ml) THEN nLate := nLate + 1; END_IF`))
    for (let i = 0; i < 8; i++) plc.scan()
    expect([v(plc, 'MAIN.nA'), v(plc, 'MAIN.nB'), v(plc, 'MAIN.nLate')]).toEqual([0, 1, 0])
    for (let i = 0; i < 4; i++) plc.scan()
    expect(v(plc, 'MAIN.nLate')).toBe(1)
  })
})

describe('XML: FB_XmlDomParser', () => {
  it('reads a document: children by name and attribute, text, numbers, a path', () => {
    const plc = good(prog(`x : FB_XmlDomParser; sDoc : STRING(400) := '<?xml version="1.0"?><!-- a plant --><Plant id="7"><Pump tag="P-101" on="true" flow="12.5">duty &amp; standby</Pump><Pump tag="P-102" on="no"><![CDATA[a < b]]></Pump><Tank><Level unit="%">67</Level></Tank></Plant>';
      doc, root, p1, p2, level, none : SXmlNode; a : SXmlAttribute; rootName, t1, t2, tag2, unit, aName : STRING; flow : LREAL; on1, on2, bad : BOOL; id, lvl : DINT; r : REAL; n1, n2 : UDINT;`, `
      doc := x.ParseDocument(sDoc);
      root := x.GetRootNode(); rootName := x.NodeName(root);
      id := x.AttributeAsInt(x.Attribute(root, 'id'));
      p1 := x.ChildByName(root, 'Pump'); t1 := x.NodeText(p1);
      p2 := x.ChildByAttribute(root, 'tag', 'P-102'); t2 := x.NodeText(p2); tag2 := x.AttributeText(x.Attribute(p2, 'tag'));
      flow := x.AttributeAsDouble(x.Attribute(p1, 'flow')); r := x.AttributeAsFloat(x.Attribute(p1, 'flow'));
      on1 := x.AttributeAsBool(x.Attribute(p1, 'on')); on2 := x.AttributeAsBool(x.Attribute(p2, 'on'));
      level := x.FirstNodeByPath(root, 'Tank/Level'); lvl := x.NodeAsInt(level);
      a := x.Attribute(level, 'unit'); unit := x.AttributeText(a); aName := x.AttributeName(a);
      none := x.ChildByName(root, 'Valve');
      n1 := x.GetNodeTextLength(p1); n2 := x.GetAttributeTextLength(a);
      bad := x.ChildByAttributeAndName(root, 'tag', 'P-102', 'Tank') <> 0;`))
    expect([v(plc, 'MAIN.rootName'), v(plc, 'MAIN.id'), v(plc, 'MAIN.t1'), v(plc, 'MAIN.t2'), v(plc, 'MAIN.tag2')]).toEqual(['Plant', 7, 'duty & standby', 'a < b', 'P-102'])
    expect([v(plc, 'MAIN.flow'), v(plc, 'MAIN.r'), v(plc, 'MAIN.on1'), v(plc, 'MAIN.on2'), v(plc, 'MAIN.lvl'), v(plc, 'MAIN.unit'), v(plc, 'MAIN.aName')]).toEqual([12.5, 12.5, true, false, 67, '%', 'unit'])
    expect([v(plc, 'MAIN.none'), v(plc, 'MAIN.n1'), v(plc, 'MAIN.n2'), v(plc, 'MAIN.bad')]).toEqual([0, 14, 1, false])
    expect(v(plc, 'MAIN.doc')).not.toBe(0)
  })

  it('goes through children and attributes with iterators', () => {
    const plc = good(prog(`x : FB_XmlDomParser; s : STRING(255) := '<L><M n="1">a</M><X/><M n="2">b</M><M n="3" k="z">c</M></L>'; root, node, sib : SXmlNode; it, it2 : SXmlIterator; at : SXmlAttribute;
      all, names, attrs, viaSibling : STRING; n : INT; same, differ : BOOL;`, `
      x.ParseDocument(s); root := x.GetRootNode();
      node := x.ChildrenByName(root, it, 'M');
      WHILE NOT x.IsEnd(it) DO
        node := x.Node(it); all := CONCAT(all, x.NodeText(node)); n := n + 1;
        it := x.Next(it);
      END_WHILE
      it := x.Begin(root); it2 := it; same := x.Compare(it, it2);
      WHILE NOT x.IsEnd(it) DO names := CONCAT(names, x.NodeName(x.Node(it))); it := x.Next(it); END_WHILE
      differ := NOT x.Compare(it, it2);
      at := x.Attributes(x.ChildByAttribute(root, 'n', '3'), it);
      WHILE NOT x.IsEnd(it) DO at := x.AttributeFromIterator(it); attrs := CONCAT(attrs, CONCAT(x.AttributeName(at), CONCAT('=', x.AttributeText(at)))); it := x.Next(it); END_WHILE
      sib := x.Child(root);
      WHILE sib <> 0 DO viaSibling := CONCAT(viaSibling, x.NodeName(sib)); sib := x.NextSiblingByName(sib, 'M'); END_WHILE`))
    expect([v(plc, 'MAIN.all'), v(plc, 'MAIN.n'), v(plc, 'MAIN.names'), v(plc, 'MAIN.attrs'), v(plc, 'MAIN.viaSibling')]).toEqual(['abc', 3, 'MXMM', 'n=3k=z', 'MMM'])
    expect([v(plc, 'MAIN.same'), v(plc, 'MAIN.differ')]).toEqual([true, true])
  })

  it('builds and changes a document and writes it out', () => {
    const plc = good(prog(`x : FB_XmlDomParser; doc, root, pump, copy, first : SXmlNode; a : SXmlAttribute; out, part : STRING(600); small : STRING(10); n, nSmall, len : UDINT; removed, noSuch : BOOL; bDone : BOOL;`, `
      IF NOT bDone THEN
        bDone := TRUE;
        doc := x.GetDocumentNode();
        root := x.AppendNode(doc, 'Plant');
        pump := x.AppendChild(root, 'Pump', 'duty <1>', FALSE);
        x.AppendAttribute(pump, 'tag', 'P-"101"');
        x.AppendAttributeAsBool(pump, 'on', TRUE);
        x.AppendAttributeAsDouble(pump, 'flow', 12.5);
        a := x.AppendAttributeAsInt(pump, 'starts', -3);
        x.InsertAttribute(pump, a, 'spare');
        x.AppendChildAsInt(root, 'Count', 42);
        x.AppendChildAsDouble(root, 'Tenth', 0.1);
        x.AppendChildAsFloat(root, 'Half', 0.5);
        x.AppendChild(root, 'Note', 'a < b', TRUE);
        copy := x.AppendCopy(root, pump);
        x.SetAttribute(x.Attribute(copy, 'tag'), 'P-102');
        x.SetChild(copy, 'standby', FALSE);
        first := x.InsertChild(root, pump, 'First');
        x.AppendNode(root, 'Gone'); removed := x.RemoveChildByName(root, 'Gone'); noSuch := x.RemoveChildByName(root, 'Gone');
        len := x.GetDocumentLength();
        n := x.CopyDocument(out, SIZEOF(out));
        nSmall := x.CopyDocument(small, SIZEOF(small));
        x.CopyNodeXml(copy, part, SIZEOF(part));
      END_IF`))
    expect(v(plc, 'MAIN.out')).toBe('<Plant><First /><Pump tag="P-&quot;101&quot;" on="true" flow="12.5" spare="" starts="-3">duty &lt;1&gt;</Pump><Count>42</Count><Tenth>0.10000000000000001</Tenth><Half>0.5</Half>'
      + '<Note><![CDATA[a < b]]></Note><Pump tag="P-102" on="true" flow="12.5" spare="" starts="-3">standby</Pump></Plant>')
    expect(v(plc, 'MAIN.part')).toBe('<Pump tag="P-102" on="true" flow="12.5" spare="" starts="-3">standby</Pump>')
    expect([v(plc, 'MAIN.n'), v(plc, 'MAIN.len'), v(plc, 'MAIN.nSmall'), v(plc, 'MAIN.small'), v(plc, 'MAIN.removed'), v(plc, 'MAIN.noSuch')]).toEqual([v(plc, 'MAIN.out').length + 1, v(plc, 'MAIN.out').length, 0, '', true, false])
  })

  it('says no to what is not XML, and to files', () => {
    const plc = good(prog(`x : FB_XmlDomParser; a, b, c, d : SXmlNode; s1 : STRING := '<a><b></a>'; s2 : STRING := 'just text'; s3 : STRING := '<a x=1/>'; s4 : STRING := '<ok/>'; f : BOOL; go : BOOL := TRUE; hr : HRESULT; name : STRING := 'c:\\\\doc.xml';`, `
      a := x.ParseDocument(s1); b := x.ParseDocument(s2); c := x.ParseDocument(s3); d := x.ParseDocument(s4);
      f := x.LoadDocumentFromFile(name, go, hrErrorCode => hr);`))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.f')]).toEqual([0, 0, 0, false])
    expect(v(plc, 'MAIN.d')).not.toBe(0)
    expect(v(plc, 'MAIN.hr')).toBeLessThan(0)
  })
})

describe('JSON: FB_JsonSaxReader', () => {
  const HANDLER = `FUNCTION_BLOCK FB_Trace IMPLEMENTS ITcJsonSaxHandler
VAR_INPUT nStopAt : INT; END_VAR
VAR_OUTPUT sTrace : STRING(400); nCalls : INT; END_VAR
METHOD Add : HRESULT
VAR_INPUT s : STRING(80); END_VAR
nCalls := nCalls + 1;
sTrace := CONCAT(sTrace, CONCAT(s, ' '));
IF nStopAt > 0 AND nCalls >= nStopAt THEN Add := 1; END_IF
END_METHOD
METHOD OnStartObject : HRESULT
OnStartObject := Add('{');
END_METHOD
METHOD OnEndObject : HRESULT
OnEndObject := Add('}');
END_METHOD
METHOD OnStartArray : HRESULT
OnStartArray := Add('[');
END_METHOD
METHOD OnEndArray : HRESULT
OnEndArray := Add(']');
END_METHOD
METHOD OnKey : HRESULT
VAR_IN_OUT CONSTANT key : STRING; END_VAR
VAR_INPUT len : UDINT; END_VAR
OnKey := Add(CONCAT(key, CONCAT(':', UDINT_TO_STRING(len))));
END_METHOD
METHOD OnString : HRESULT
VAR_IN_OUT CONSTANT value : STRING; END_VAR
VAR_INPUT len : UDINT; END_VAR
OnString := Add(CONCAT('s=', value));
END_METHOD
METHOD OnBool : HRESULT
VAR_INPUT value : BOOL; END_VAR
OnBool := Add(CONCAT('b=', BOOL_TO_STRING(value)));
END_METHOD
METHOD OnDint : HRESULT
VAR_INPUT value : DINT; END_VAR
OnDint := Add(CONCAT('d=', DINT_TO_STRING(value)));
END_METHOD
METHOD OnUdint : HRESULT
VAR_INPUT value : UDINT; END_VAR
OnUdint := Add(CONCAT('u=', UDINT_TO_STRING(value)));
END_METHOD
METHOD OnLint : HRESULT
VAR_INPUT value : LINT; END_VAR
OnLint := Add(CONCAT('l=', LINT_TO_STRING(value)));
END_METHOD
METHOD OnUlint : HRESULT
VAR_INPUT value : ULINT; END_VAR
OnUlint := Add(CONCAT('ul=', ULINT_TO_STRING(value)));
END_METHOD
METHOD OnLreal : HRESULT
VAR_INPUT value : LREAL; END_VAR
OnLreal := Add(CONCAT('f=', LREAL_TO_STRING(value)));
END_METHOD
METHOD OnNull : HRESULT
OnNull := Add('null');
END_METHOD
METHOD TcAddRef : UDINT
END_METHOD
METHOD TcRelease : UDINT
END_METHOD
METHOD TcQueryInterface : HRESULT
VAR_INPUT iid : REFERENCE TO IID; pipItf : POINTER TO PVOID; END_VAR
END_METHOD
END_FUNCTION_BLOCK
`
  it('tells a handler every piece of a document, in order', () => {
    const plc = good(HANDLER + prog(`r : FB_JsonSaxReader; h : FB_Trace; doc : STRING(255) := '{"name":"P-101","run":true,"n":-5,"big":5000000000,"neg":-5000000000,"count":42,"f":1.5,"list":[1,null]}'; ok : BOOL; hr : HRESULT; bDone : BOOL;`,
      'IF NOT bDone THEN bDone := TRUE; ok := r.Parse(sJson := doc, ipHdl := h, hrErrorCode => hr); END_IF'))
    expect(v(plc, 'MAIN.h.sTrace')).toBe('{ name:4 s=P-101 run:3 b=TRUE n:1 d=-5 big:3 ul=5000000000 neg:3 l=-5000000000 count:5 u=42 f:1 f=1.5 list:4 [ u=1 null ] } ')
    expect([v(plc, 'MAIN.ok'), v(plc, 'MAIN.hr')]).toEqual([true, 0])
  })

  it('stops when the handler says so, and refuses what is not JSON', () => {
    const plc = good(HANDLER + prog(`r : FB_JsonSaxReader; h, h2 : FB_Trace; doc : STRING := '{"a":1,"b":2}'; bad : STRING := '{"a":}'; ok, ok2 : BOOL; hr, hr2 : HRESULT; bDone : BOOL;`,
      'IF NOT bDone THEN bDone := TRUE; h.nStopAt := 3; ok := r.Parse(sJson := doc, ipHdl := h, hrErrorCode => hr); ok2 := r.Parse(sJson := bad, ipHdl := h2, hrErrorCode => hr2); END_IF'))
    expect([v(plc, 'MAIN.h.sTrace'), v(plc, 'MAIN.ok'), v(plc, 'MAIN.hr')]).toEqual(['{ a:1 u=1 ', false, 1])
    expect([v(plc, 'MAIN.h2.sTrace'), v(plc, 'MAIN.ok2')]).toEqual(['', false])
    expect(v(plc, 'MAIN.hr2')).toBeLessThan(0)
  })

  it('decodes dates and bytes written as text', () => {
    const plc = good(prog(`r : FB_JsonSaxReader; dt : DT; okDt, noDt, isIso, isB64, isHex, okB, okH, tooSmall : BOOL; buf : ARRAY[0..7] OF BYTE; n : DINT := 8; hexBuf : ARRAY[0..3] OF BYTE; nHex : DINT := 4; tiny : ARRAY[0..1] OF BYTE; nTiny : DINT := 2; dc : DCTIME;`, `
      okDt := r.DecodeDateTime('2017-04-04T12:42:42', nDT => dt); noDt := r.DecodeDateTime('yesterday');
      r.DecodeDcTime('2000-01-01T00:00:01', nDC => dc);
      isIso := r.IsISO8601TimeFormat('2017-04-04T12:42:42'); isB64 := r.IsBase64('aGVsbG8='); isHex := r.IsHexBinary('0AFF');
      IF n = 8 THEN okB := r.DecodeBase64('aGVsbG8=', ADR(buf), n); END_IF
      IF nHex = 4 THEN okH := r.DecodeHexBinary('0AFF', ADR(hexBuf), nHex); END_IF
      IF nTiny = 2 THEN tooSmall := NOT r.DecodeBase64('aGVsbG8=', ADR(tiny), nTiny); END_IF`))
    expect([v(plc, 'MAIN.okDt'), v(plc, 'MAIN.noDt'), v(plc, 'MAIN.isIso'), v(plc, 'MAIN.isB64'), v(plc, 'MAIN.isHex')]).toEqual([true, false, true, true, true])
    expect(v(plc, 'MAIN.dt')).toBe(Date.UTC(2017, 3, 4, 12, 42, 42) / 1000)
    expect(v(plc, 'MAIN.dc')).toBe(1e9)
    expect([v(plc, 'MAIN.okB'), v(plc, 'MAIN.n'), v(plc, 'MAIN.buf').slice(0, 5)]).toEqual([true, 5, [104, 101, 108, 108, 111]])
    expect([v(plc, 'MAIN.okH'), v(plc, 'MAIN.nHex'), v(plc, 'MAIN.hexBuf').slice(0, 2), v(plc, 'MAIN.tooSmall')]).toEqual([true, 2, [10, 255], true])
  })
})

describe('EtherCAT: states and parameters on a simulated bus', () => {
  const ASK = prog(`get : FB_EcGetSlaveState; set : FB_EcSetSlaveState; master : FB_EcGetMasterState; count : FB_EcGetSlaveCount; all : FB_EcGetAllSlaveStates; conf : FB_EcGetConfSlaves; id : FB_EcGetSlaveIdentity;
    states : ARRAY[0..EC_MAX_SLAVES] OF ST_EcSlaveState; info : ARRAY[0..EC_MAX_SLAVES] OF ST_EcSlaveConfigData;
    n : INT; bOk, bBeckhoff : BOOL; nReq : WORD := EC_DEVICE_STATE_PREOP; nAddr : UINT := 1002; go : BOOL; nErr : UDINT; sName : STRING(31); nState0, nState1 : BYTE;`, `
    n := n + 1;
    get(nSlaveAddr := nAddr, bExecute := n MOD 4 = 1);
    IF NOT get.bBusy THEN bOk := NOT get.bError AND get.state.deviceState = EC_DEVICE_STATE_OP AND get.state.linkState = EC_LINK_STATE_OK; nErr := get.nErrId; END_IF
    set(nSlaveAddr := nAddr, reqState := nReq, bExecute := go);
    master(bExecute := TRUE); count(bExecute := n MOD 4 = 1);
    all(pStateBuf := ADR(states), cbBufLen := SIZEOF(states), bExecute := n MOD 4 = 1);
    conf(pArrEcConfSlaveInfo := ADR(info), cbBufLen := SIZEOF(info), bExecute := n MOD 4 = 1);
    id(nSlaveAddr := 1001, bExecute := n MOD 4 = 1); bBeckhoff := F_CheckVendorId(id.identity);
    sName := info[1].sName; nState0 := states[0].deviceState; nState1 := states[1].deviceState;`)

  it('finds a bus that runs, and follows what happens to a slave', () => {
    const plc = start(ASK)
    plc.ethercat.slave(1001, { name: 'EK1100 coupler', type: 'EK1100', productCode: 0x044c2c52 })
    plc.ethercat.slave(1002, { name: 'EL3064 analogue in', type: 'EL3064', vendorId: 2 })
    for (let i = 0; i < 6; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.bOk'), v(plc, 'MAIN.master.state'), v(plc, 'MAIN.count.nSlaves'), v(plc, 'MAIN.all.nSlaves'), v(plc, 'MAIN.conf.nSlaves')]).toEqual([true, 8, 2, 2, 2])
    expect([v(plc, 'MAIN.sName'), v(plc, 'MAIN.nState0'), v(plc, 'MAIN.nState1'), v(plc, 'MAIN.bBeckhoff'), v(plc, 'MAIN.id.identity.productCode')]).toEqual(['EL3064 analogue in', 8, 8, true, 0x044c2c52])
    // a cable is pulled
    plc.ethercat.slave(1002, { state: 1, link: 1 })
    for (let i = 0; i < 6; i++) plc.scan()
    expect([v(plc, 'MAIN.bOk'), v(plc, 'MAIN.get.state.deviceState'), v(plc, 'MAIN.get.state.linkState'), v(plc, 'MAIN.nState1')]).toEqual([false, 1, 1, 1])
    // and plugged back in; the program then asks for PREOP itself
    plc.ethercat.slave(1002, { state: 8, link: 0 })
    set(plc, 'MAIN.go', true)
    for (let i = 0; i < 6; i++) plc.scan()
    expect([v(plc, 'MAIN.set.currState.deviceState'), v(plc, 'MAIN.get.state.deviceState'), v(plc, 'MAIN.bOk')]).toEqual([2, 2, false])
    plc.reset()
    for (let i = 0; i < 6; i++) plc.scan()
    expect(v(plc, 'MAIN.bOk')).toBe(true)                         // a cold start brings the bus up again
  })

  it('takes a slave nobody described to be there, unless told otherwise', () => {
    const assumed = start(ASK)
    for (let i = 0; i < 6; i++) assumed.scan()
    expect([v(assumed, 'MAIN.bOk'), v(assumed, 'MAIN.nErr')]).toEqual([true, 0])
    const strict = start(ASK)
    strict.ethercat.assumePresent = false
    for (let i = 0; i < 6; i++) strict.scan()
    expect([v(strict, 'MAIN.bOk'), v(strict, 'MAIN.get.bError'), v(strict, 'MAIN.nErr')]).toEqual([false, true, 0x70c])
  })

  it('reads and writes parameters of a slave', () => {
    const plc = start(prog(`rd, missing : FB_EcCoeSdoRead; wr : FB_EcCoeSdoWrite; back : FB_EcCoeSdoReadEx; n : INT; nVendor : UDINT; nFilter : UINT := 500; nBack : UINT; small : BYTE; tooSmall : FB_EcCoeSdoRead;`, `
      n := n + 1;
      rd(nSlaveAddr := 1002, nIndex := 16#1018, nSubIndex := 1, pDstBuf := ADR(nVendor), cbBufLen := SIZEOF(nVendor), bExecute := TRUE);
      missing(nSlaveAddr := 1002, nIndex := 16#9999, nSubIndex := 0, pDstBuf := ADR(nVendor), cbBufLen := SIZEOF(nVendor), bExecute := n > 4);
      tooSmall(nSlaveAddr := 1002, nIndex := 16#1018, nSubIndex := 1, pDstBuf := ADR(small), cbBufLen := SIZEOF(small), bExecute := n > 4);
      wr(nSlaveAddr := 1002, nIndex := 16#8000, nSubIndex := 16#15, pSrcBuf := ADR(nFilter), cbBufLen := SIZEOF(nFilter), bExecute := n > 2);
      back(nSlaveAddr := 1002, nIndex := 16#8000, nSubIndex := 16#15, pDstBuf := ADR(nBack), cbBufLen := SIZEOF(nBack), bExecute := n > 5, bCompleteAccess := FALSE);`))
    plc.ethercat.object(1002, 0x1018, 1, [2, 0, 0, 0])
    for (let i = 0; i < 9; i++) plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.nVendor'), v(plc, 'MAIN.rd.cbRead'), v(plc, 'MAIN.rd.bError')]).toEqual([2, 4, false])
    expect([v(plc, 'MAIN.missing.bError'), v(plc, 'MAIN.missing.nErrId'), v(plc, 'MAIN.tooSmall.nErrId')]).toEqual([true, 0x70c, 0x705])
    expect([v(plc, 'MAIN.wr.bError'), v(plc, 'MAIN.nBack'), v(plc, 'MAIN.back.cbRead')]).toEqual([false, 500, 2])
    expect(plc.ethercat.read(1002, 0x8000, 0x15)).toEqual([0xf4, 0x01])
  })

  it('has the small helpers: one character from its code, an address as bytes', () => {
    const plc = good(prog(`s : STRING; c : BYTE; a : AMSADDR; id : T_AmsNetId; none : STRING := 'x';`, `
      s := CONCAT(F_ToCHR(72), F_ToCHR(105)); c := F_ToASC('A'); none := F_ToCHR(0);
      a.netId[0] := 5; a.netId[1] := 39; a.netId[2] := 16; a.netId[3] := 2; a.netId[4] := 1; a.netId[5] := 1; a.port := 1001;
      id := F_CreateAmsNetId(nIds := a.netId);`))
    expect([v(plc, 'MAIN.s'), v(plc, 'MAIN.c'), v(plc, 'MAIN.none'), v(plc, 'MAIN.id')]).toEqual(['Hi', 65, '', '5.39.16.2.1.1'])
  })
})

// ───────── the event logger ─────────

import { EventLog, eventClassesIn, eventClassesSt } from '../src/engine/libs/eventlogger'

const TSPROJ = `<TcSmProject><DataTypes>
  <DataType>
    <Name GUID="{A2DF9140-A915-47B1-9901-35CC79B09E92}" PersistentType="true">PumpEvents</Name>
    <DisplayName TxtId=""><![CDATA[Pump station]]></DisplayName>
    <EventId><Name Id="1">Started</Name><DisplayName TxtId=""><![CDATA[Pump {0} started at {1} %]]></DisplayName><Severity>Info</Severity></EventId>
    <EventId><Name Id="2">HighLevel</Name><DisplayName TxtId=""><![CDATA[Level too high: it's above {0}]]></DisplayName><Severity>Error</Severity></EventId>
    <EventId><Name Id="3">Tripped</Name><DisplayName TxtId=""><![CDATA[Pump tripped]]></DisplayName><Severity>Critical</Severity></EventId>
  </DataType>
  <DataType><Name GUID="{11111111-2222-3333-4444-555555555555}">Other</Name><EventId><Name Id="9">Note</Name><DisplayName><![CDATA[A note]]></DisplayName><Severity>Verbose</Severity></EventId></DataType>
  <DataType><Name GUID="{99999999-0000-0000-0000-000000000000}">ST_NotAnEventClass</Name></DataType>
</DataTypes></TcSmProject>`
const TC_EVENTS = { name: 'TC_EVENTS.st', text: eventClassesSt(eventClassesIn(TSPROJ)) }
const withEvents = (text: string, opts: any = {}) => { const plc = new Plc([{ name: 'MAIN.st', text }, TC_EVENTS], { ...OPTS, ...opts }); expect(errors(plc)).toEqual([]); return plc }

describe('the event logger: Tc3_EventLogger', () => {
  it('reads the event classes of a TwinCAT project', () => {
    const defs = eventClassesIn(TSPROJ)
    expect(defs.map(d => [d.name, d.guid, d.display, d.events.length])).toEqual([['PumpEvents', '{A2DF9140-A915-47B1-9901-35CC79B09E92}', 'Pump station', 3], ['Other', '{11111111-2222-3333-4444-555555555555}', '', 1]])
    expect(defs[0].events[1]).toEqual({ name: 'HighLevel', id: 2, display: "Level too high: it's above {0}", severity: 'Error' })
  })

  it('sends a message with a source, arguments and its text', () => {
    const plc = withEvents(prog(`fbMsg : FB_TcMessage; fbSource : FB_TcSourceInfo; fbPlain : FB_TcMessage; n : INT; hr, hrEarly : HRESULT; sText, sClass, sJson : STRING(255); bSame, bOther : BOOL; nId : UDINT; sev : TcEventSeverity; nSent : ULINT;`, `
      n := n + 1;
      IF n = 1 THEN
        hrEarly := fbMsg.Send(0);                       // not created yet
        fbSource.sName := 'Station A'; fbSource.ExtendName('/P-101');
        hr := fbMsg.CreateEx(TC_EVENTS.PumpEvents.Started, fbSource);
        fbMsg.ipArguments.Clear().AddString('P-101').AddLReal(62.5);
        fbMsg.SetJsonAttribute('{"shift":"night"}');
        fbMsg.Send(0);
        fbMsg.RequestEventText(1033, sText, SIZEOF(sText)); fbMsg.RequestEventClassName(1033, sClass, SIZEOF(sClass)); fbMsg.GetJsonAttribute(sJson, SIZEOF(sJson));
        bSame := fbMsg.EqualsToEventEntryEx(TC_EVENTS.PumpEvents.Started); bOther := fbMsg.EqualsToEventEntryEx(TC_EVENTS.PumpEvents.Tripped);
        nId := fbMsg.nEventId; sev := fbMsg.eSeverity; nSent := fbMsg.nTimeSent;
        fbPlain.Create(TC_EVENTS.Other.Note.uuidEventClass, TC_EVENTS.Other.Note.nEventId, TC_EVENTS.Other.Note.eSeverity, 0);
        fbPlain.Send(0);
      END_IF`))
    const heard: any[] = []
    plc.events.onEvent(e => heard.push(e))
    plc.scan(); plc.scan()
    expect(plc.fault).toBeNull()
    expect(heard.map(e => [e.kind, e.className, e.eventName, e.eventId, e.severity, e.source, e.text])).toEqual([
      ['message', 'PumpEvents', 'Started', 1, 1, 'Station A/P-101', 'Pump P-101 started at 62.5 %'],
      ['message', 'Other', 'Note', 9, 0, 'MAIN.fbPlain', 'A note'],
    ])
    // the events are also in the PLC's messages, next to what ADSLOGSTR writes
    expect(plc.log.map(l => [l.level, l.msg])).toEqual([['hint', 'Info: Pump P-101 started at 62.5 %  (Station A/P-101)'], ['hint', 'Verbose: A note  (MAIN.fbPlain)']])
    expect(heard[0].args).toEqual(['P-101', 62.5])
    expect(heard[0].json).toBe('{"shift":"night"}')
    expect(heard[0].time).toBe(OPTS.startTime)
    expect([v(plc, 'MAIN.sText'), v(plc, 'MAIN.sClass'), v(plc, 'MAIN.sJson')]).toEqual(['Pump P-101 started at 62.5 %', 'Pump station', '{"shift":"night"}'])
    expect([v(plc, 'MAIN.bSame'), v(plc, 'MAIN.bOther'), v(plc, 'MAIN.nId'), v(plc, 'MAIN.sev'), v(plc, 'MAIN.hr')]).toEqual([true, false, 1, 1, 0])
    expect(v(plc, 'MAIN.hrEarly')).toBeLessThan(0)
    expect(v(plc, 'MAIN.nSent')).toBeGreaterThan(0)
    expect(plc.events.logged.length).toBe(2)
  })

  it('raises, confirms and clears an alarm', () => {
    const plc = withEvents(prog(`fbAlarm, fbQuick : FB_TcAlarm; fbLogger : FB_TcEventLogger; bRaise, bConfirm, bClear, bMade : BOOL; hrTwice : HRESULT;
      bRaised, bActive, bViaLogger : BOOL; eState : TcEventConfirmationState; tRaised : ULINT;`, `
      IF NOT bMade THEN bMade := TRUE; fbAlarm.CreateEx(TC_EVENTS.PumpEvents.HighLevel, TRUE, 0); fbQuick.CreateEx(TC_EVENTS.PumpEvents.Tripped, FALSE, 0); END_IF
      IF bRaise THEN bRaise := FALSE; fbAlarm.ipArguments.Clear().AddDInt(80); fbAlarm.Raise(0); hrTwice := fbAlarm.Raise(0); fbQuick.Raise(0); END_IF
      IF bConfirm THEN bConfirm := FALSE; fbAlarm.Confirm(0); END_IF
      IF bClear THEN bClear := FALSE; fbAlarm.Clear(0, FALSE); fbQuick.Clear(0, FALSE); END_IF
      bRaised := fbAlarm.bRaised; bActive := fbAlarm.bActive; eState := fbAlarm.eConfirmationState; tRaised := fbAlarm.nTimeRaised;
      bViaLogger := fbLogger.IsAlarmRaisedEx(TC_EVENTS.PumpEvents.HighLevel, 0);`))
    const heard: string[] = []
    plc.events.onEvent(e => heard.push(`${e.kind} ${e.eventName}: ${e.text}`))
    const state = () => [v(plc, 'MAIN.bRaised'), v(plc, 'MAIN.bActive'), v(plc, 'MAIN.eState'), v(plc, 'MAIN.bViaLogger')]
    plc.scan()
    expect(state()).toEqual([false, false, 4, false])                 // Reset
    set(plc, 'MAIN.bRaise', true); plc.scan(); plc.scan()
    expect(state()).toEqual([true, true, 2, true])                    // WaitForConfirmation
    expect(v(plc, 'MAIN.hrTwice')).toBe(1)                            // raised already: nothing new is logged
    expect(v(plc, 'MAIN.tRaised')).toBeGreaterThan(0)
    expect(plc.events.activeAlarms().map(a => [a.eventId, a.source, a.raised, a.confirmation])).toEqual([[2, 'MAIN.fbAlarm', true, 2], [3, 'MAIN.fbQuick', true, 0]])
    // cleared before anybody confirmed it: it stays active until that is done
    set(plc, 'MAIN.bClear', true); plc.scan(); plc.scan()
    expect(state()).toEqual([false, true, 2, false])
    set(plc, 'MAIN.bConfirm', true); plc.scan(); plc.scan()
    expect(state()).toEqual([false, false, 3, false])                 // Confirmed
    expect(heard).toEqual(["raised HighLevel: Level too high: it's above 80", 'raised Tripped: Pump tripped', "cleared HighLevel: Level too high: it's above 80", 'cleared Tripped: Pump tripped', "confirmed HighLevel: Level too high: it's above 80"])
    plc.reset()
    expect([plc.events.logged.length, plc.events.activeAlarms().length]).toEqual([0, 0])
  })

  it('tells a listener what passes its filter', () => {
    const LISTENER = `FUNCTION_BLOCK FB_Count EXTENDS FB_ListenerBase2
VAR_OUTPUT nMessages, nRaised, nCleared, nConfirmed : INT; sLast, sSource : STRING(255); nArgs : UDINT; END_VAR
METHOD OnMessageSent : HRESULT
VAR_INPUT fbEvent : REFERENCE TO FB_TcEvent; END_VAR
nMessages := nMessages + 1;
fbEvent.RequestEventText(1033, sLast, SIZEOF(sLast));
sSource := fbEvent.ipSourceInfo.sName;
END_METHOD
METHOD OnAlarmRaised : HRESULT
VAR_INPUT fbEvent : REFERENCE TO FB_TcEvent; END_VAR
nRaised := nRaised + 1;
END_METHOD
METHOD OnAlarmCleared : HRESULT
VAR_INPUT fbEvent : REFERENCE TO FB_TcEvent; END_VAR
nCleared := nCleared + 1;
END_METHOD
METHOD OnAlarmConfirmed : HRESULT
VAR_INPUT fbEvent : REFERENCE TO FB_TcEvent; END_VAR
nConfirmed := nConfirmed + 1;
END_METHOD
END_FUNCTION_BLOCK
`
    const plc = withEvents(LISTENER + prog(`all, serious, pumpMessages, byName, notPump : FB_Count; fSerious, fPump, fName, fNot, fInner : FB_TcEventFilter; fbLogger : FB_TcEventLogger; fbAlarm : FB_TcAlarm; fbSrc : FB_TcSourceInfo; n : INT; bSer, bAll : BOOL;`, `
      n := n + 1;
      bSer := serious.bSubscribed; bAll := all.bSubscribed;
      IF n = 1 THEN
        all.Subscribe2(0);
        fSerious.Clear().Severity.GreaterThan(TcEventSeverity.Warning);                               serious.Subscribe2(fSerious);
        fPump.Clear().IsMessage().AND_OP().EventClass.EqualTo(TC_EVENTS.PumpEvents.Started.uuidEventClass); pumpMessages.Subscribe2(fPump);
        fName.Clear().Source.Name.Like('%North%').OR_OP().EventId.EqualTo(9);                          byName.Subscribe2(fName);
        fInner.Clear().EventClass.EqualTo(TC_EVENTS.PumpEvents.Started.uuidEventClass);
        fNot.Clear().NOT_OP().FilterExpression(fInner);                                                notPump.Subscribe2(fNot);
        fbAlarm.CreateEx(TC_EVENTS.PumpEvents.Tripped, TRUE, 0);
        fbSrc.sName := 'North station';
      END_IF
      IF n = 2 THEN
        fbLogger.SendMessageEx(TC_EVENTS.PumpEvents.Started, fbSrc, 0, 0);
        fbLogger.SendMessageEx(TC_EVENTS.Other.Note, 0, 0, 0);
        fbAlarm.Raise(0);
      END_IF
      IF n = 4 THEN fbLogger.ConfirmAllAlarms(0); fbLogger.ClearAllAlarms(0, FALSE); END_IF
      IF n = 6 THEN serious.Unsubscribe(); fbLogger.SendMessageEx(TC_EVENTS.PumpEvents.Tripped, 0, 0, 0); END_IF
      all.Execute(); serious.Execute(); pumpMessages.Execute(); byName.Execute(); notPump.Execute();`))
    for (let i = 0; i < 8; i++) plc.scan()
    expect(plc.fault).toBeNull()
    const counts = (name: string) => [v(plc, `MAIN.${name}.nMessages`), v(plc, `MAIN.${name}.nRaised`), v(plc, `MAIN.${name}.nConfirmed`), v(plc, `MAIN.${name}.nCleared`)]
    expect(counts('all')).toEqual([3, 1, 1, 1])
    expect(counts('serious')).toEqual([0, 1, 1, 1])                   // unsubscribed before the last message
    expect(counts('pumpMessages')).toEqual([2, 0, 0, 0])              // messages of the pump class only
    expect(counts('byName')).toEqual([2, 0, 0, 0])                    // the source named North, or event number 9
    expect(counts('notPump')).toEqual([1, 0, 0, 0])                   // everything that is not of the pump class
    expect([v(plc, 'MAIN.pumpMessages.sLast'), v(plc, 'MAIN.byName.sSource')]).toEqual(['Pump tripped', 'MAIN.fbLogger'])
    expect([v(plc, 'MAIN.bSer'), v(plc, 'MAIN.bAll')]).toEqual([false, true])
  })

  it('lets two PLCs share one event log, and clears logged events by a filter', () => {
    const events = new EventLog()
    const sender = withEvents(prog('fbLogger : FB_TcEventLogger; n : INT; settings : FB_TcClearLoggedEventsSettings; f : FB_TcEventFilter; done : BOOL;', `
      n := n + 1;
      IF n = 2 THEN fbLogger.SendMessageEx(TC_EVENTS.PumpEvents.Started, 0, 0, 0); fbLogger.SendMessageEx(TC_EVENTS.Other.Note, 0, 0, 0); END_IF
      IF n = 5 THEN f.Clear().EventId.EqualTo(9); settings.AddFilter(f); done := fbLogger.ClearLoggedEvents(settings); END_IF`), { events })
    const receiver = withEvents(`FUNCTION_BLOCK FB_Hear EXTENDS FB_ListenerBase2\nVAR_OUTPUT n : INT; END_VAR\nMETHOD OnMessageSent : HRESULT\nVAR_INPUT fbEvent : REFERENCE TO FB_TcEvent; END_VAR\nn := n + 1;\nEND_METHOD\nEND_FUNCTION_BLOCK\n`
      + prog('h : FB_Hear; first : BOOL := TRUE;', 'IF first THEN first := FALSE; h.Subscribe2(0); END_IF\nh.Execute();'), { events })
    for (let i = 0; i < 4; i++) { receiver.scan(); sender.scan() }
    expect(v(receiver, 'MAIN.h.n')).toBe(2)
    expect(events.logged.map(e => e.eventName)).toEqual(['Started', 'Note'])
    for (let i = 0; i < 3; i++) { receiver.scan(); sender.scan() }
    expect([v(sender, 'MAIN.done'), events.logged.map(e => e.eventName)]).toEqual([true, ['Started']])
  })

  it('has no event classes without a TwinCAT project, and says so', () => {
    const plc = run(prog('m : FB_TcMessage;', 'm.CreateEx(TC_EVENTS.PumpEvents.Started, 0);'))
    expect(errors(plc)[0]).toBe('Unknown name "TC_EVENTS". It holds the event classes of the TwinCAT project, which are kept in its .tsproj and .tmc files. The firstscan command reads them from there, and found none next to this project')
    // an entry written by hand works all the same; its text is then its number
    const own = good('VAR_GLOBAL CONSTANT\n  evMine : TcEventEntry := (uuidEventClass := (Data1 := 16#12345678, Data2 := 1, Data3 := 2, Data4 := [1, 2, 3, 4, 5, 6, 7, 8]), nEventId := 55, eSeverity := TcEventSeverity.Warning);\nEND_VAR\n'
      + prog('m : FB_TcMessage; s : STRING; first : BOOL := TRUE;', 'IF first THEN first := FALSE; m.CreateEx(evMine, 0); m.Send(0); m.RequestEventText(1033, s, SIZEOF(s)); END_IF'))
    expect(v(own, 'MAIN.s')).toBe('Event 55')
    expect(own.events.logged[0].eventClass).toBe('{12345678-0001-0002-0102-030405060708}')
  })
})

describe('small helpers real projects use', () => {
  it('has the string functions for WSTRING', () => {
    const plc = good(prog(`w : WSTRING := "pump station"; a, b, c, d, e, f, g : WSTRING; n, at : INT;`, `
      n := WLEN(w); at := WFIND(w, "station");
      a := WLEFT(w, 4); b := WRIGHT(w, 7); c := WMID(STR := w, LEN := 3, POS := 6); d := WCONCAT(a, "s");
      e := WDELETE(w, 5, 1); f := WINSERT(w, "ing", 4); g := WREPLACE(w, "tank", 4, 1);`))
    expect([v(plc, 'MAIN.n'), v(plc, 'MAIN.at'), v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.d')]).toEqual([12, 6, 'pump', 'station', 'sta', 'pumps'])
    expect([v(plc, 'MAIN.e'), v(plc, 'MAIN.f'), v(plc, 'MAIN.g')]).toEqual(['station', 'pumping station', 'tank station'])
  })

  it('writes EtherCAT states and product codes as text', () => {
    const plc = good(prog(`st : ST_EcSlaveState; id : ST_EcSlaveIdentity; a, b, c, d, e, none : STRING;`, `
      st.deviceState := EC_DEVICE_STATE_OP; a := F_ConvSlaveStateToString(state := st);
      st.deviceState := EC_DEVICE_STATE_INIT OR EC_DEVICE_STATE_ERROR; st.linkState := EC_LINK_STATE_NOT_PRESENT; b := F_ConvSlaveStateToString(st);
      c := F_ConvStateToString(16#0002); none := F_ConvStateToString(0);
      id.vendorId := 2; id.productCode := 16#1A4B3052; id.revisionNo := 16#00110000; d := F_ConvProductCodeToString(id);
      id.productCode := 16#12345678; e := F_ConvProductCodeToString(id);`))
    expect([v(plc, 'MAIN.a'), v(plc, 'MAIN.b'), v(plc, 'MAIN.c'), v(plc, 'MAIN.none')]).toEqual(['OP ', 'INIT Slave signals error Slave not present ', 'PREOP ', ' '])
    expect([v(plc, 'MAIN.d'), v(plc, 'MAIN.e')]).toEqual(['EL6731-0000-0017', '16#12345678'])
  })

  it('writes distributed clock time as text and reads it back, and turns a string into bytes', () => {
    const plc = good(prog(`dc, back, bad : T_DCTIME64; s : STRING(29); bytes : ARRAY[0..MAX_STRING_LENGTH] OF BYTE; text : T_MaxString; b0, b3, b4 : BYTE;`, `
      dc := SYSTEMTIME_TO_DCTIME64(STRING_TO_SYSTEMTIME('2009-09-16-12:22:44.123'), 456, 0);
      s := DCTIME64_TO_STRING(dc); back := STRING_TO_DCTIME64('2009-09-16-12:22:44.123456000'); bad := STRING_TO_DCTIME64('soon');
      bytes := MAXSTRING_TO_BYTEARR('pump'); b0 := bytes[0]; b3 := bytes[3]; b4 := bytes[4];
      bytes[0] := 16#50; text := BYTEARR_TO_MAXSTRING(bytes);`))
    expect(v(plc, 'MAIN.s').slice(0, 26)).toBe('2009-09-16-12:22:44.123456')
    expect(Math.abs(v(plc, 'MAIN.back') - v(plc, 'MAIN.dc'))).toBeLessThan(200)
    expect([v(plc, 'MAIN.bad'), v(plc, 'MAIN.b0'), v(plc, 'MAIN.b3'), v(plc, 'MAIN.b4'), v(plc, 'MAIN.text')]).toEqual([0, 0x70, 0x70, 0, 'Pump'])
  })
})

describe('motion: parameters, modulo moves, torque and the drive', () => {
  it('reads and writes axis parameters', () => {
    const plc = start(motion(`rd, rd2, rdTarget : MC_ReadParameter; wr, wr2 : MC_WriteParameter; rb : MC_ReadBoolParameter; wb : MC_WriteBoolParameter;
      vMax, enc, target : LREAL; lim : BOOL; step : INT;`, `
      rd(Axis := ax, Enable := TRUE, ParameterNumber := MC_AxisParameter.AxisVeloMax, ReadMode := READMODE_CYCLIC, Value => vMax);
      rd2(Axis := ax, Enable := step > 2, ParameterNumber := MC_AxisParameter.AxisEncoderReferenceSystem, Value => enc);
      rb(Axis := ax, Enable := step > 2, ParameterNumber := EnableLimitPos, Value => lim);
      rdTarget(Axis := ax, Enable := TRUE, ParameterNumber := AxisTargetPosition, ReadMode := READMODE_CYCLIC, Value => target);
      wr(Axis := ax, Execute := step = 1, ParameterNumber := MC_AxisParameter.AxisVeloMax, Value := 750.0);
      wr2(Axis := ax, Execute := step = 1, ParameterNumber := AxisEncoderReferenceSystem, Value := 2.0);
      wb(Axis := ax, Execute := step = 1, ParameterNumber := EnableLimitPos, Value := TRUE);
      step := step + 1;`))
    plc.scan()
    expect(v(plc, 'MAIN.vMax')).toBe(2000)
    for (let i = 0; i < 6; i++) plc.scan()
    expect([v(plc, 'MAIN.vMax'), v(plc, 'MAIN.ax.Simulation.MaxVelocity'), v(plc, 'MAIN.enc'), v(plc, 'MAIN.lim'), v(plc, 'MAIN.rd2.Valid'), v(plc, 'MAIN.rd.Error')]).toEqual([750, 750, 2, true, true, false])
  })

  it('moves within one turn, the way round it is told', () => {
    const plc = start(motion('first : MC_MoveAbsolute; mm : MC_MoveModulo; dir : MC_Direction := MC_Positive_Direction; want : LREAL := 30.0; go : BOOL;', `
      first(Axis := ax, Execute := n > 5, Position := 350.0, Velocity := 1500.0);
      mm(Axis := ax, Execute := go, Position := want, Velocity := 1500.0, Direction := dir);`))
    until(plc, () => v(plc, 'MAIN.first.Done') === true)
    const run = (dir: number, want: number) => {
      set(plc, 'MAIN.go', false); plc.scan()
      set(plc, 'MAIN.dir', dir); set(plc, 'MAIN.want', want); set(plc, 'MAIN.go', true)
      until(plc, () => v(plc, 'MAIN.mm.Done') === true || v(plc, 'MAIN.mm.Error') === true)
      return Math.round(v(plc, 'MAIN.ax.NcToPlc.ActPos') * 1000) / 1000
    }
    expect(run(1, 30)).toBe(390)        // on through 360
    expect(run(3, 350)).toBe(350)       // back, the negative way
    expect(run(2, 10)).toBe(370)        // 20 forward is shorter than 340 back
    expect(run(1, 370 + 360)).toBe(1090) // a full turn on top: 370 is at 10, so 360 to come round to 10 again and 360 more
    expect(run(4, 10)).toBe(1090)
    expect(v(plc, 'MAIN.mm.ErrorID')).toBe(0x4b05)
    // Beckhoff's own examples, from 90: positive to 0 ends at 360, positive to 360 at 720, negative to 360 at -360
    expect(run(3, 280)).toBe(1000)
    expect(run(2, 0)).toBe(1080)
    expect(run(2, 400)).toBe(1080)       // no full turns on the shortest way
    expect(v(plc, 'MAIN.mm.ErrorID')).toBe(0x4b06)
    expect(run(1, -10)).toBe(1080)
    expect(v(plc, 'MAIN.mm.Error')).toBe(true)
  })

  it('answers the torque block, the drive address and the drive reset without a drive', () => {
    const plc = start(motion(`tq : MC_TorqueControl; da : MC_ReadDriveAddress; rs : FB_SoEReset; opt : ST_TorqueControlOptions; go, reset : BOOL; enc : E_NcEncoderType;`, `
      tq(Axis := ax, Execute := go, Torque := 50.0, TorqueRamp := 100.0, VelocityLimitHigh := 120.0, VelocityLimitLow := -120.0, Options := opt);
      da(Axis := ax, Execute := TRUE); enc := da.DriveAddress.NcEncoderType;
      rs(Axis := ax, Execute := reset, NetId := '');`))
    for (let i = 0; i < 10; i++) plc.scan()
    expect([v(plc, 'MAIN.da.Done'), v(plc, 'MAIN.enc'), v(plc, 'MAIN.da.DriveAddress.NcAxisId')]).toEqual([true, 1, 1])
    set(plc, 'MAIN.go', true)
    plc.scan(); plc.scan()
    expect([v(plc, 'MAIN.tq.Busy'), v(plc, 'MAIN.tq.Active'), v(plc, 'MAIN.tq.InTorque')]).toEqual([true, true, false])
    until(plc, () => v(plc, 'MAIN.tq.InTorque') === true)
    expect(v(plc, 'MAIN.ax.NcToPlc.ActVelo')).toBeGreaterThan(100)
    set(plc, 'MAIN.ax.Simulation.Fault', 0x4550)
    until(plc, () => v(plc, 'MAIN.tq.Error') === true)
    expect([v(plc, 'MAIN.tq.ErrorID'), v(plc, 'MAIN.tq.InTorque'), v(plc, 'MAIN.ax.Status.Error')]).toEqual([0x4550, false, true])
    set(plc, 'MAIN.reset', true)
    plc.scan(); plc.scan(); plc.scan()
    expect([v(plc, 'MAIN.rs.Busy'), v(plc, 'MAIN.rs.Error'), v(plc, 'MAIN.ax.Status.Error')]).toEqual([false, false, false])
  })
})

import { Files } from '../src/engine/libs/sysfile'

describe('files: SysFile on a file system in memory', () => {
  it('writes a file, reads it back and tells where it stands', () => {
    const plc = good(prog(`h : SysFile.SysTypes.RTS_IEC_HANDLE; res, resClose, resMissing, eofBefore, eofAfter : SysTypes.RTS_IEC_RESULT;
      sLine : STRING(40) := 'level;42$N'; sBack : STRING(40); nWritten, nRead, nSize, nSize2, nPos : ULINT; hMissing : RTS_IEC_HANDLE; step : INT;`, `
      IF step = 0 THEN
        h := SysFile.SysFileOpen(szFile := 'logs/tank.csv', am := SysFile.ACCESS_MODE.AM_APPEND_PLUS, pResult := ADR(res));
        nWritten := SysFileWrite(hFile := h, pbyBuffer := ADR(sLine), ulSize := INT_TO_ULINT(LEN(sLine)), pResult := ADR(res));
        nWritten := nWritten + SysFileWrite(h, ADR(sLine), INT_TO_ULINT(LEN(sLine)), 0);
        SysFileGetPos(h, ADR(nPos));
        nSize := SysFileGetSizeByHandle(h, 0);
        SysFileSetPos(hFile := h, ulOffset := 9);
        eofBefore := SysFileEOF(h);
        nRead := SysFileRead(hFile := h, pbyBuffer := ADR(sBack), ulSize := 30, pResult := ADR(res));
        eofAfter := SysFileEOF(h);
        resClose := SysFile.SysFileClose(hFile := h);
        nSize2 := SysFileGetSize('logs/tank.csv', 0);
        hMissing := SysFileOpen('nothing.txt', AM_READ, ADR(resMissing));
      END_IF
      step := step + 1;`), 2)
    expect([v(plc, 'MAIN.nWritten'), v(plc, 'MAIN.nPos'), v(plc, 'MAIN.nSize'), v(plc, 'MAIN.nRead'), v(plc, 'MAIN.sBack'), v(plc, 'MAIN.nSize2')]).toEqual([18, 18, 18, 9, 'level;42\n', 18])
    expect([v(plc, 'MAIN.res'), v(plc, 'MAIN.resClose'), v(plc, 'MAIN.eofBefore'), v(plc, 'MAIN.eofAfter'), v(plc, 'MAIN.hMissing'), v(plc, 'MAIN.resMissing')]).toEqual([0, 0, 1, 0, -1, 0x10])
    expect(plc.disk.list()).toEqual(['logs/tank.csv'])
    expect(plc.disk.text('logs/tank.csv')).toBe('level;42\nlevel;42\n')
    expect(plc.disk.openCount).toBe(0)
  })

  it('follows the access modes, and renames, copies, cuts and deletes', () => {
    const disk = new Files()
    disk.write('recipe.txt', 'speed=40')
    const plc = new Plc([{ name: 'MAIN.st', text: prog(`h : RTS_IEC_HANDLE; s : STRING(40); buf : STRING(40) := 'XY'; r : ARRAY[0..9] OF RTS_IEC_RESULT; n, nCopied, nAfter : ULINT; bInvalid : BOOL; done : BOOL;`, `
      IF NOT done THEN
        h := SysFileOpen('recipe.txt', AM_READ, ADR(r[0]));
        n := SysFileRead(h, ADR(s), 40, 0);
        SysFileWrite(h, ADR(buf), 2, ADR(r[1]));           // opened to read only
        SysFileClose(h);
        r[2] := SysFileClose(h);                            // closed already
        bInvalid := h <> SysFile.SysTypes.RTS_INVALID_HANDLE AND SysFileGetSizeByHandle(h, ADR(r[3])) = 0;
        r[4] := SysFileCopy('copy.txt', 'recipe.txt', ADR(nCopied));
        r[5] := SysFileRename('copy.txt', 'old/recipe.bak');
        h := SysFileOpen('old/recipe.bak', AM_READ_PLUS, 0);
        SysFileWrite(h, ADR(buf), 2, 0);                    // over the first two bytes
        SysFileTruncate(h, 5);
        SysFileClose(h);
        h := SysFileOpen('recipe.txt', AM_WRITE, 0);        // a new, empty file
        SysFileClose(h);
        nAfter := SysFileGetSize('recipe.txt', 0);
        r[6] := SysFileDelete('recipe.txt');
        r[7] := SysFileDelete('recipe.txt');
        r[8] := SysDir.CmpErrors.Errors.ERR_INVALID_HANDLE;
        done := TRUE;
      END_IF`) }], { ...OPTS, disk })
    expect(errors(plc)).toEqual([])
    plc.scan()
    expect(plc.fault).toBeNull()
    expect([v(plc, 'MAIN.n'), v(plc, 'MAIN.s'), v(plc, 'MAIN.nCopied'), v(plc, 'MAIN.nAfter'), v(plc, 'MAIN.bInvalid')]).toEqual([8, 'speed=40', 8, 0, true])
    expect(v(plc, 'MAIN.r').slice(0, 9)).toEqual([0, 0x19, 0x14, 0x14, 0, 0, 0, 0x10, 0x14])
    expect(disk.list()).toEqual(['old/recipe.bak'])
    expect(disk.text('old/recipe.bak')).toBe('XYeed')
  })

  it('keeps the files through a reset and closes what was open', () => {
    const plc = good(prog('h : RTS_IEC_HANDLE; s : STRING(10) := \'abc\'; n : INT;', `
      IF n = 0 THEN h := SysFileOpen('a.txt', AM_WRITE, 0); SysFileWrite(h, ADR(s), 3, 0); END_IF
      n := n + 1;`), 2)
    expect(plc.disk.openCount).toBe(1)
    plc.reset()
    expect([plc.disk.openCount, plc.disk.text('a.txt')]).toEqual([0, 'abc'])
  })

  it('tells the project its name and counts the time in 100 ns', () => {
    const plc = good(prog('fbCnt : GETCPUCOUNTER; fbAcc : GETCPUACCOUNT; nLo, nHi, nAcc : UDINT; sName : STRING; nTasks : UDINT; nCycle : UDINT; fbIdx : GETCURTASKINDEX;', `
      fbCnt(cpuCntLoDW => nLo, cpuCntHiDW => nHi); fbAcc(cpuAccountDW => nAcc);
      sName := TwinCAT_SystemInfoVarList._AppInfo.ProjectName; nTasks := _AppInfo.TaskCnt;
      fbIdx(); nCycle := TwinCAT_SystemInfoVarList._TaskInfo[fbIdx.index].CycleCount;`), 4)
    expect([v(plc, 'MAIN.nLo'), v(plc, 'MAIN.nHi'), v(plc, 'MAIN.nAcc'), v(plc, 'MAIN.sName'), v(plc, 'MAIN.nTasks')]).toEqual([plc.timeMs * 10000 - plc.cycleMs * 10000, 0, plc.timeMs * 10000 - plc.cycleMs * 10000, 'FirstScan', 1])
    expect(v(plc, 'MAIN.nCycle')).toBeGreaterThan(0)
  })
})

import { OpcUa } from '../src/engine/libs/opcua'

describe('OPC UA client blocks against a simulated server', () => {
  const URL = 'opc.tcp://localhost:4840'
  /** A program that calls one block after the other; each step is "instance(inputs" and what to do when it is done. */
  const client = (decl: string, steps: [string, string][], before = '') => prog(`step : INT; nErr : UDINT; nFailedAt : INT := -1; hConn, hNode, hMethod : DWORD; info : ST_UASessionConnectInfo; nNs : UINT; id : ST_UANodeID; add : ST_UANodeAdditionalInfo;
    fbConnect : UA_Connect; fbNs : UA_GetNamespaceIndex; fbNode : UA_NodeGetHandle; fbRead : UA_Read; fbWrite : UA_Write; fbRelease : UA_NodeReleaseHandle; fbDisconnect : UA_Disconnect;
    ${decl}`, `${before}
    CASE step OF
${steps.map(([call, then], i) => {
    const inst = call.slice(0, call.indexOf('('))
    return `    ${i}: ${call});
        IF NOT ${inst}.Busy THEN
            ${inst}(Execute := FALSE${/ReferenceDescriptions|DataValues/.test(call) ? call.slice(call.indexOf(', ' + (call.includes('ReferenceDescriptions') ? 'ReferenceDescriptions' : 'DataValues'))) : ''});
            IF ${inst}.Error THEN nErr := ${inst}.ErrorID; nFailedAt := ${i}; step := 99; ELSE ${then} step := step + 1; END_IF
        END_IF`
  }).join('\n')}
    END_CASE`)
  const CONNECT: [string, string] = [`fbConnect(Execute := TRUE, ServerUrl := '${URL}', SessionConnectInfo := info`, 'hConn := fbConnect.ConnectionHdl;']
  const NS = (uri: string): [string, string] => [`fbNs(Execute := TRUE, ConnectionHdl := hConn, NamespaceUri := '${uri}'`, 'nNs := fbNs.NamespaceIndex;']
  const NODE = (name: string): [string, string] => [`fbNode(Execute := id.sIdentifier = '${name}', ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;']
  const setId = (name: string) => `id.nNamespaceIndex := nNs; id.sIdentifier := '${name}'; id.eIdentifierType := eUAIdentifierType_String;`
  const plant = () => {
    const world = new OpcUa()
    const server = world.server(URL)
    const ns = server.namespace('urn:plant')
    server.object(`ns=${ns};s=Tank`)
    server.variable(`ns=${ns};s=Tank.Level`, 'Double', 42.5, { parent: `ns=${ns};s=Tank` })
    server.variable(`ns=${ns};s=Tank.Name`, 'String', 'T-100', { parent: `ns=${ns};s=Tank` })
    server.variable(`ns=${ns};s=Tank.Counts`, 'Int32', [10, 20, 30, 40, 50], { parent: `ns=${ns};s=Tank` })
    server.variable(`ns=${ns};s=Tank.Serial`, 'UInt16', 7, { parent: `ns=${ns};s=Tank`, writable: false })
    server.method(`ns=${ns};s=Tank`, `ns=${ns};s=Tank.Fill`, ['Int16', 'Int32'], ['Int32', 'Int16'], ([a, b]) => [a + b, a * 2])
    return { world, server, ns }
  }
  const start = (src: string, world: OpcUa) => { const plc = new Plc([{ name: 'MAIN.st', text: src }], { ...OPTS, opcua: world }); expect(errors(plc)).toEqual([]); return plc }
  const until = (plc: Plc, max = 400) => { for (let i = 0; i < max; i++) { plc.scan(); const s = v(plc, 'MAIN.step'); if (s === 99 || plc.fault) break } return plc }

  it('connects, finds a namespace and a node, reads and writes', () => {
    const { world, server, ns } = plant()
    const plc = until(start(client(`fLevel : LREAL; sName : STRING(20); nRead : UDINT; fNew : LREAL := 61.25; sNew : STRING(20) := 'T-200'; nIndex : UINT; bEnd : BOOL;`, [
      CONNECT, NS('urn:plant'),
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl; nIndex := nNs;'],
      [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(fLevel), cbData := SIZEOF(fLevel)`, 'nRead := fbRead.cbData_R;'],
      [`fbWrite(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(fNew), cbData := SIZEOF(fNew)`, ''],
      [`fbRelease(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode`, `id.sIdentifier := 'Tank.Name';`],
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;'],
      [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(sName), cbData := SIZEOF(sName)`, ''],
      [`fbWrite(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(sNew), cbData := INT_TO_UDINT(LEN(sNew)) + 1`, ''],
      [`fbDisconnect(Execute := TRUE, ConnectionHdl := hConn`, 'bEnd := TRUE; step := 98;'],
    ], `IF step = 2 AND id.sIdentifier = '' THEN ${setId('Tank.Level')} END_IF`), world))
    expect([v(plc, 'MAIN.nFailedAt'), v(plc, 'MAIN.nErr')]).toEqual([-1, 0])
    expect([v(plc, 'MAIN.nIndex'), v(plc, 'MAIN.fLevel'), v(plc, 'MAIN.nRead'), v(plc, 'MAIN.sName'), v(plc, 'MAIN.bEnd')]).toEqual([ns, 42.5, 8, 'T-100', true])
    expect([server.value(`ns=${ns};s=Tank.Level`), server.value(`ns=${ns};s=Tank.Name`)]).toEqual([61.25, 'T-200'])
    expect(v(plc, 'MAIN.hConn')).toBeGreaterThan(0)
  })

  it('says why a connection, a namespace, a node, a read or a write does not work', () => {
    const { world, server } = plant()
    const run1 = (steps: [string, string][], before = '', prep?: () => void) => { prep?.(); const plc = until(start(client('n : INT; nSmall : INT; nBig : ARRAY[0..9] OF DINT;', steps, before), world)); return [v(plc, 'MAIN.nFailedAt'), v(plc, 'MAIN.nErr')] }
    expect(run1([[`fbConnect(Execute := TRUE, ServerUrl := 'opc.tcp://nowhere:4840', SessionConnectInfo := info`, '']])).toEqual([0, 0xe4dd0110])
    expect(run1([CONNECT, NS('urn:unknown')])).toEqual([1, 0xe4dd0109])
    const node = (name: string, kind = 'eUAIdentifierType_String') => `IF step = 2 THEN id.nNamespaceIndex := nNs; id.sIdentifier := '${name}'; id.eIdentifierType := ${kind}; END_IF`
    const get: [string, string] = [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;']
    expect(run1([CONNECT, NS('urn:plant'), get], node('Tank.Nothing'))).toEqual([2, 0xe4dd0113])
    expect(run1([CONNECT, NS('urn:plant'), get], node('Tank.Level', '0'))).toEqual([2, 0xe4dd0114])
    // a value that does not fit into the variable given, a handle that is not one, a node that cannot be written
    expect(run1([CONNECT, NS('urn:plant'), get, [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(nSmall), cbData := SIZEOF(nSmall)`, '']], node('Tank.Level'))).toEqual([3, 0x705])
    expect(run1([CONNECT, [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := 4711, stNodeAddInfo := add, pVariable := ADR(nSmall), cbData := SIZEOF(nSmall)`, '']])).toEqual([1, 0xe4dd0116])
    expect(run1([[`fbRead(Execute := TRUE, ConnectionHdl := 4711, NodeHdl := 1, stNodeAddInfo := add, pVariable := ADR(nSmall), cbData := SIZEOF(nSmall)`, '']])).toEqual([0, 0xe4dd0112])
    expect(run1([CONNECT, NS('urn:plant'), get, [`fbWrite(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(nSmall), cbData := SIZEOF(nSmall)`, '']], node('Tank.Serial'))).toEqual([3, 0xe4dd0118])
    expect(run1([CONNECT, NS('urn:plant'), get, [`fbWrite(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(nSmall), cbData := SIZEOF(nSmall)`, '']], node('Tank.Level'))).toEqual([3, 0xe4dd0106])
    // a server that wants a name and a password, and one that wants a secured session
    expect(run1([CONNECT], '', () => { server.users.set('operator', 'test-only') })).toEqual([0, 0xe4dd0101])
    expect(run1([CONNECT], `info.stUserIdentTokenType.eUserIdentTokenType := eUAUITT_Username; info.stUserIdentTokenType.sTokenParam1 := 'operator'; info.stUserIdentTokenType.sTokenParam2 := 'test-only';`)).toEqual([-1, 0])
    server.users.clear(); server.requireSecurity = true
    expect(run1([CONNECT], 'info.eSecurityMode := eUASecurityMsgMode_None;')).toEqual([0, 0xe4dd0102])
    expect(run1([CONNECT], 'info.eSecurityMode := eUASecurityMsgMode_Sign_Encrypt; info.eSecurityPolicyUri := eUASecurityPolicy_Basic256Sha256;')).toEqual([-1, 0])
    server.running = false
    expect(run1([CONNECT])).toEqual([0, 0xe4dd0110])
  })

  it('reads and writes a part of an array, and several nodes in one go', () => {
    const { world, server, ns } = plant()
    const plc = until(start(client(`aPart : ARRAY[0..2] OF DINT; aNew : ARRAY[0..1] OF DINT := [-1, -2]; nRead : UDINT;
      fbHandles : UA_NodeGetHandleList; fbList : UA_ReadList; fbFree : UA_NodeReleaseHandleList; ids : ARRAY[1..nMaxNodeIDsInList] OF ST_UANodeID; hdls : ARRAY[1..nMaxNodeIDsInList] OF DWORD;
      adds : ARRAY[1..nMaxNodeIDsInList] OF ST_UANodeAdditionalInfo; sizes : ARRAY[1..nMaxNodeIDsInList] OF UDINT; data : ST_List; nListRead : UDINT; nNodeErr3 : UDINT;`, [
      CONNECT, NS('urn:plant'),
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl; add.nIndexRangeCount := 1; add.stIndexRange[1].nStartIndex := 1; add.stIndexRange[1].nEndIndex := 3;'],
      [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(aPart), cbData := SIZEOF(aPart)`, 'nRead := fbRead.cbData_R; add.stIndexRange[1].nStartIndex := 3; add.stIndexRange[1].nEndIndex := 4;'],
      [`fbWrite(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(aNew), cbData := SIZEOF(aNew)`, `ids[1] := id; ids[1].sIdentifier := 'Tank.Level'; ids[2] := id; ids[2].sIdentifier := 'Tank.Serial'; ids[3] := id; ids[3].sIdentifier := 'Tank.Gone';`],
      [`fbHandles(Execute := TRUE, ConnectionHdl := hConn, NodeIDCount := 3, NodeIDs := ids`, 'hdls := fbHandles.NodeHdls; nNodeErr3 := fbHandles.NodeErrorIDs[3]; sizes[1] := SIZEOF(data.fLevel); sizes[2] := SIZEOF(data.nSerial);'],
      [`fbList(Execute := TRUE, ConnectionHdl := hConn, NodeHdlCount := 2, NodeHdls := hdls, stNodeAddInfo := adds, pVariable := ADR(data), cbData := sizes, cbDataTotal := SIZEOF(data)`, 'nListRead := fbList.cbData_R;'],
      [`fbFree(Execute := TRUE, ConnectionHdl := hConn, NodeHdlCount := 2, NodeHdls := hdls`, 'step := 98;'],
    ], `IF step = 2 AND id.sIdentifier = '' THEN ${setId('Tank.Counts')} END_IF`) + `
{attribute 'pack_mode' := '1'}
TYPE ST_List : STRUCT info : ARRAY[1..2] OF ST_UAReadListReturnInfo; fLevel : LREAL; nSerial : UINT; END_STRUCT END_TYPE`, world))
    expect([v(plc, 'MAIN.nFailedAt'), v(plc, 'MAIN.nErr')]).toEqual([-1, 0])
    expect([v(plc, 'MAIN.aPart'), v(plc, 'MAIN.nRead'), server.value(`ns=${ns};s=Tank.Counts`)]).toEqual([[20, 30, 40], 12, [10, 20, 30, -1, -2]])
    expect([v(plc, 'MAIN.nNodeErr3'), v(plc, 'MAIN.data.fLevel'), v(plc, 'MAIN.data.nSerial'), v(plc, 'MAIN.nListRead'), v(plc, 'MAIN.data.info[1].cbData_R'), v(plc, 'MAIN.data.info[2].nErrorID')]).toEqual([0xe4dd0113, 42.5, 7, 42, 8, 0])
  })

  it('calls a method, the way the sample of the manual lays out its values', () => {
    const { world } = plant()
    const plc = until(start(client(`fbGet : UA_MethodGetHandle; fbCall : UA_MethodCall; fbFree : UA_MethodReleaseHandle; idObject, idMethod : ST_UANodeID;
      inInfo : ARRAY[1..2] OF ST_UAMethodArgInfo; inData : ARRAY[1..6] OF BYTE; outInfo : ARRAY[1..2] OF ST_UAMethodArgInfo; outAll : ST_Out; n1 : INT := 21; n2 : DINT := 42; nBytes : UDINT;`, [
      CONNECT, NS('urn:plant'),
      [`fbGet(Execute := TRUE, ConnectionHdl := hConn, ObjectNodeID := idObject, MethodNodeID := idMethod`, 'hMethod := fbGet.MethodHdl;'],
      [`fbCall(Execute := TRUE, ConnectionHdl := hConn, MethodHdl := hMethod, nNumberOfInputArguments := 2, pInputArgInfo := ADR(inInfo), cbInputArgInfo := SIZEOF(inInfo),
          pInputArgData := ADR(inData), cbInputArgData := SIZEOF(inData), pInputWriteData := 0, cbInputWriteData := 0, nNumberOfOutputArguments := 2, pOutputArgInfo := ADR(outInfo),
          cbOutputArgInfo := SIZEOF(outInfo), pOutputArgInfoAndData := ADR(outAll), cbOutputArgInfoAndData := SIZEOF(outAll)`, 'nBytes := fbCall.cbRead_R;'],
      [`fbFree(Execute := TRUE, ConnectionHdl := hConn, MethodHdl := hMethod`, 'step := 98;'],
    ], `IF step = 2 AND idObject.sIdentifier = '' THEN
        idObject.nNamespaceIndex := nNs; idObject.sIdentifier := 'Tank'; idObject.eIdentifierType := eUAIdentifierType_String;
        idMethod := idObject; idMethod.sIdentifier := 'Tank.Fill';
        inInfo[1].DataType := eUAType_Int16; inInfo[1].ValueRank := -1; inInfo[1].nLenData := SIZEOF(n1);
        inInfo[2].DataType := eUAType_Int32; inInfo[2].ValueRank := -1; inInfo[2].nLenData := SIZEOF(n2);
        MEMCPY(ADR(inData), ADR(n1), SIZEOF(n1)); MEMCPY(ADR(inData) + SIZEOF(n1), ADR(n2), SIZEOF(n2));
        outInfo[1].nLenData := SIZEOF(outAll.out1); outInfo[2].nLenData := SIZEOF(outAll.out2);
      END_IF`) + `
{attribute 'pack_mode' := '1'}
TYPE ST_Out : STRUCT nCount : UDINT; nReserved : ARRAY[1..4] OF BYTE; info : ARRAY[1..2] OF ST_UAMethodArgInfo; out1 : DINT; out2 : INT; END_STRUCT END_TYPE`, world))
    expect([v(plc, 'MAIN.nFailedAt'), v(plc, 'MAIN.nErr')]).toEqual([-1, 0])
    expect([v(plc, 'MAIN.outAll.nCount'), v(plc, 'MAIN.outAll.out1'), v(plc, 'MAIN.outAll.out2'), v(plc, 'MAIN.outAll.info[1].DataType'), v(plc, 'MAIN.outAll.info[2].nLenData'), v(plc, 'MAIN.nBytes')]).toEqual([2, 63, 42, 6, 2, 62])
  })

  it('browses, asks for the state of the connection, and hands values to the history', () => {
    const { world, server, ns } = plant()
    const plc = until(start(client(`fbBrowse : UA_Browse; desc : ST_UABrowseDescription; refs : ARRAY[1..3] OF ST_UAReferenceDescription; nFound, nMore, nFound2 : UDINT; sFirst, sFourth : STRING; eFirst : E_UANodeClassMask;
      fbStatus : UA_ConnectGetStatus; eConn : E_UAConnectionStatus; eServer : E_UAServerState; nLevel : BYTE;
      fbHistory : UA_HistoryUpdate; values : ARRAY[1..3] OF UAHADataValue(ValueSize := SIZEOF(LREAL)); errs : ARRAY[1..3] OF DWORD; f : LREAL; i : INT; nErr2 : DWORD;`, [
      CONNECT, NS('urn:plant'),
      [`fbBrowse(Execute := TRUE, ConnectionHdl := hConn, BrowseDescription := desc, ContinuationPointIn := 0, ReferenceDescriptions := refs`, 'nFound := fbBrowse.cbBrowseResultCount; nMore := fbBrowse.ContinuationPointOut; sFirst := refs[1].stNodeId.stNodeID.sIdentifier; eFirst := refs[1].eNodeClass;'],
      [`fbBrowse(Execute := TRUE, ConnectionHdl := hConn, BrowseDescription := desc, ContinuationPointIn := nMore, ReferenceDescriptions := refs`, 'nFound2 := fbBrowse.cbBrowseResultCount; sFourth := refs[1].stBrowseName;'],
      [`fbStatus(Execute := TRUE, ConnectionHdl := hConn, GetServiceLevel := TRUE`, 'eConn := fbStatus.ConnectionStatus; eServer := fbStatus.ServerState; nLevel := fbStatus.ServiceLevel;'],
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := desc.stStartingNodeId`, 'hNode := fbNode.NodeHdl;'],
      [`fbHistory(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, PerformInsert := TRUE, PerformReplace := FALSE, DataValueCount := 3, DataValues := values, ValueErrorIDs := errs`, 'nErr2 := errs[2]; step := 98;'],
    ], `IF step = 2 AND desc.stStartingNodeId.sIdentifier = '' THEN
        desc.stStartingNodeId.nNamespaceIndex := nNs; desc.stStartingNodeId.sIdentifier := 'Tank'; desc.stStartingNodeId.eIdentifierType := eUAIdentifierType_String;
        desc.eNodeClass := eUANCM_Variable;
        FOR i := 1 TO 3 DO
          f := INT_TO_LREAL(i) * 1.5; values[i].Value := ADR(f); values[i].StatusCode := UAHAUpdateStatusCode.HistorianRaw;
          values[i].SourceTimeStamp := 1000 + INT_TO_ULINT(MIN(i, 2));
        END_FOR
      END_IF`), world))
    expect([v(plc, 'MAIN.nFailedAt'), v(plc, 'MAIN.nErr')]).toEqual([-1, 0])
    // four variables under Tank: three fit, and the fourth comes with the continuation point
    expect([v(plc, 'MAIN.nFound'), v(plc, 'MAIN.nMore'), v(plc, 'MAIN.sFirst'), v(plc, 'MAIN.eFirst'), v(plc, 'MAIN.nFound2'), v(plc, 'MAIN.sFourth')]).toEqual([3, 3, 'Tank.Level', 2, 1, 'Serial'])
    expect([v(plc, 'MAIN.eConn'), v(plc, 'MAIN.eServer'), v(plc, 'MAIN.nLevel')]).toEqual([0, 0, 255])
    // the third value has the time of the second: an insert refuses it
    const kept = server.history.get(`ns=${ns};s=Tank`)!
    expect(kept.map(k => [new DataView(Uint8Array.from(k.value).buffer).getFloat64(0, true), k.sourceTime])).toEqual([[1.5, 1001], [3, 1002]])
    expect([v(plc, 'MAIN.nErr2'), v(plc, 'MAIN.errs[3]')]).toEqual([0, 0xe4dd0001])
  })

  it('makes another PLC a server: its published variables are the nodes', () => {
    const world = new OpcUa()
    const station = new Plc([{ name: 'MAIN.st', text: `TYPE ST_Pump : STRUCT bRun : BOOL; nSpeed : INT; END_STRUCT END_TYPE
PROGRAM MAIN
VAR
  {attribute 'OPC.UA.DA' := '1'}
  nCounter : DINT;
  {attribute 'OPC.UA.DA' := '1'}
  fSetpoint : LREAL := 12.5;
  {attribute 'OPC.UA.DA' := '1'}
  stPump : ST_Pump := (nSpeed := 300);
  {attribute 'OPC.UA.DA' := '1'}
  aTemps : ARRAY[0..3] OF REAL := [1.0, 2.0, 3.0, 4.0];
  nPrivate : INT := 99;
END_VAR
nCounter := nCounter + 1;
END_PROGRAM` }], OPTS)
    expect(errors(station)).toEqual([])
    world.server(URL).expose(station)
    const plc = start(client(`nCount : DINT; fNew : LREAL := 77.0; pump : ST_Pump; nSpeed : INT; aTemps : ARRAY[0..3] OF REAL; nPrivate : INT; names : ARRAY[0..4] OF STRING(40) := ['MAIN.nCounter', 'MAIN.fSetpoint', 'MAIN.stPump', 'MAIN.stPump.nSpeed', 'MAIN.aTemps']; k : INT;`, [
      CONNECT, NS('urn:BeckhoffAutomation:Ua:PLC1'),
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;'],
      [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(nCount), cbData := SIZEOF(nCount)`, `k := 1; id.sIdentifier := names[k];`],
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;'],
      [`fbWrite(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(fNew), cbData := SIZEOF(fNew)`, `k := 2; id.sIdentifier := names[k];`],
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;'],
      [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(pump), cbData := SIZEOF(pump)`, `k := 3; id.sIdentifier := names[k];`],
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;'],
      [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(nSpeed), cbData := SIZEOF(nSpeed)`, `k := 4; id.sIdentifier := names[k];`],
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'hNode := fbNode.NodeHdl;'],
      [`fbRead(Execute := TRUE, ConnectionHdl := hConn, NodeHdl := hNode, stNodeAddInfo := add, pVariable := ADR(aTemps), cbData := SIZEOF(aTemps)`, `id.sIdentifier := 'MAIN.nPrivate';`],
      [`fbNode(Execute := TRUE, ConnectionHdl := hConn, NodeID := id`, 'step := 98;'],
    ], `IF step = 2 AND id.sIdentifier = '' THEN id.nNamespaceIndex := nNs; id.sIdentifier := names[0]; id.eIdentifierType := eUAIdentifierType_String; END_IF`) + '\nTYPE ST_Pump : STRUCT bRun : BOOL; nSpeed : INT; END_STRUCT END_TYPE', world)
    for (let i = 0; i < 60; i++) { station.scan(); plc.scan() }
    // the last step asks for a variable that is not published
    expect([v(plc, 'MAIN.nFailedAt'), v(plc, 'MAIN.nErr')]).toEqual([12, 0xe4dd0113])
    expect(v(plc, 'MAIN.nCount')).toBeGreaterThan(0)
    expect([v(station, 'MAIN.fSetpoint'), v(plc, 'MAIN.pump.nSpeed'), v(plc, 'MAIN.nSpeed'), v(plc, 'MAIN.aTemps')]).toEqual([77, 300, 300, [1, 2, 3, 4]])
  })

  it('ends its sessions when the PLC is reset, and keeps the servers', () => {
    const { world, server, ns } = plant()
    const plc = until(start(client('', [CONNECT, [`fbDisconnect(Execute := FALSE, ConnectionHdl := hConn`, 'step := 98;']]), world), 6)
    const first = v(plc, 'MAIN.hConn')
    expect(first).toBeGreaterThan(0)
    plc.reset()
    const again = until(start(client('fbStatus : UA_ConnectGetStatus;', [[`fbStatus(Execute := TRUE, ConnectionHdl := ${first}, GetServiceLevel := FALSE`, '']]), world))
    expect(v(again, 'MAIN.nErr')).toBe(0xe4dd0112)
    expect(server.value(`ns=${ns};s=Tank.Level`)).toBe(42.5)
    expect(plc.opcua).toBe(world)
  })
})
