// Reading test results out of a PLC: TcUnit-style test suites (see the stand-in library in
// prelude.ts) and the test cases of Beckhoff's Tc3_PlcTestFramework (libs/testframework.ts).

import type { Plc } from './plc'
import { Ref } from './types'

export interface TestResult {
  name: string; finished: boolean; failed: boolean; asserts: number; message: string
  /** Why a test that is not finished is not: said in place of the TcUnit wording. */
  waiting?: string
  /** Who owns the test case (Tc3_PlcTestFramework). */
  owner?: string
}
export interface SuiteResult { name: string; tests: TestResult[] }
export interface TestRun {
  suites: SuiteResult[]; tests: number; failed: number; unfinished: number; done: boolean
  /** Set when the run as a whole did not come to its end: why. */
  incomplete?: string
}

/** The test cases of Tc3_PlcTestFramework, grouped by their category. Null when the project has none. */
function readTestCases(plc: Plc): TestRun | null {
  const g = plc.c.gvls.find(x => x.system && x.byName.has('__ptcases'))
  if (!g) return null
  const count = Number(g.store.__ptcount ?? 0)
  const called = Number(g.store.__ptcalls ?? 0) > 0
  const byCategory = new Map<string, TestResult[]>()
  let tests = 0, failed = 0, unfinished = 0
  for (let i = 0; i < count; i++) {
    const ref = g.store.__ptcases[i]
    const o = ref instanceof Ref ? ref.v : null
    if (!o) continue
    const state = Number(o.__state ?? 0)
    const t: TestResult = {
      name: o.__name || o.$t.raw, finished: state > 1, failed: state > 2, asserts: Number(o.__asserts ?? 0), message: o.__message ?? '',
      waiting: !called ? 'never started: F_CallTestController() was not called' : state === 0 ? 'never started: the test cases before it did not finish' : 'did not finish: neither Succeed() nor a failed assert was reached',
    }
    if (o.__owner) t.owner = o.__owner
    const category = o.__category?.trim() || 'Test cases'
    if (!byCategory.has(category)) byCategory.set(category, [])
    byCategory.get(category)!.push(t)
    tests++
    if (t.failed) failed++
    if (!t.finished) unfinished++
  }
  const suites = [...byCategory].map(([name, list]) => ({ name, tests: list }))
  return { suites, tests, failed, unfinished, done: count > 0 && unfinished === 0 }
}

/** Null when the project has no tests of either kind. */
export function readTests(plc: Plc): TestRun | null {
  const a = readSuites(plc), b = readTestCases(plc)
  if (!a || !b) return a ?? b
  return { suites: [...a.suites, ...b.suites], tests: a.tests + b.tests, failed: a.failed + b.failed, unfinished: a.unfinished + b.unfinished, done: (a.done || a.tests === 0 && a.suites.length === 0) && (b.done || b.tests === 0) }
}

/** Null when the project has no TcUnit test suites. */
function readSuites(plc: Plc): TestRun | null {
  const g = plc.c.gvls.find(x => x.system && x.byName.has('__tcsuites'))
  if (!g) return null
  const count: number = g.store.__tcsuitecount ?? 0
  const suites: SuiteResult[] = []
  let tests = 0, failed = 0, unfinished = 0
  let allCalled = count > 0
  for (let i = 0; i < count; i++) {
    const ref = g.store.__tcsuites[i]
    if (!(ref instanceof Ref)) continue
    const o = ref.v
    if (!o) continue
    if (!o.__calls) allCalled = false
    const list: TestResult[] = []
    for (let k = 0; k < (o.__count ?? 0); k++) {
      const t = o.__tests[k]
      list.push({ name: t.name, finished: !!t.finished, failed: !!t.failed, asserts: t.asserts, message: t.message })
      tests++
      if (t.failed) failed++
      if (!t.finished) unfinished++
    }
    suites.push({ name: o.$t.raw, tests: list })
  }
  return { suites, tests, failed, unfinished, done: allCalled && unfinished === 0 }
}

// ───────── the TcUnit library itself ─────────
// A repository that holds TcUnit as a library project runs the real thing, not the stand-in.
// TcUnit reports through the PLC's messages, so the results are read from there.

/** Does the project bring the TcUnit library along as source? */
export function hasRealTcUnit(plc: Plc): boolean {
  return plc.c.gvls.some(g => !g.system && g.ns === 'tcunit' && g.raw.toLowerCase() === 'gvl_tcunit')
}

/** What TcUnit wrote, as a test run. `done` once its closing summary is there. */
export function parseTcUnitLog(lines: string[]): TestRun {
  const suites: SuiteResult[] = []
  const failures = new Map<string, string>()
  let suite: SuiteResult | null = null, test: TestResult | null = null
  let done = false, total = -1, failedTotal = -1
  for (const line of lines) {
    let m: RegExpExecArray | null
    if ((m = /^FAILED TEST '([^']*)@([^']*)',\s*(.*)$/.exec(line))) { const k = `${m[1]}@${m[2]}`; if (!failures.has(k)) failures.set(k, m[3]) }
    else if ((m = /^\| Test suite ID=\d+ '(.*)'$/.exec(line))) { suite = { name: m[1], tests: [] }; suites.push(suite); test = null }
    else if ((m = /^\| Test name=(.*)$/.exec(line)) && suite) { test = { name: m[1], finished: true, failed: false, asserts: 0, message: '' }; suite.tests.push(test) }
    else if ((m = /^\| Test status=(\w+), number of asserts=(\d+)/.exec(line)) && test) { test.failed = m[1] === 'FAIL'; test.asserts = +m[2]; if (m[1] === 'SKIP') test.message = 'skipped' }
    else if ((m = /^\| Tests: (\d+)/.exec(line))) total = +m[1]
    else if ((m = /^\| Failed tests: (\d+)/.exec(line))) failedTotal = +m[1]
    else if (/^\| =+TESTS FINISHED RUNNING=+/.test(line)) done = true
  }
  for (const s of suites) for (const t of s.tests) if (t.failed) t.message = failures.get(`${s.name}@${t.name}`) ?? t.message
  // without the extended results there is no list of tests: the failures are what is known
  if (!suites.length && failures.size) {
    const bySuite = new Map<string, TestResult[]>()
    for (const [k, why] of failures) {
      const [s, t] = k.split('@')
      if (!bySuite.has(s)) bySuite.set(s, [])
      bySuite.get(s)!.push({ name: t, finished: true, failed: true, asserts: 0, message: why })
    }
    for (const [name, tests] of bySuite) suites.push({ name, tests })
  }
  const listed = suites.reduce((n, s) => n + s.tests.length, 0)
  const failed = failedTotal >= 0 ? failedTotal : suites.reduce((n, s) => n + s.tests.filter(t => t.failed).length, 0)
  return { suites, tests: total >= 0 ? total : listed, failed, unfinished: 0, done }
}

function runRealTcUnit(plc: Plc, timeoutMs: number): TestRun {
  const seen = new WeakSet<object>()
  const lines: string[] = []
  let closing = -1
  const maxCycles = Math.ceil(timeoutMs / plc.cycleMs)
  for (let i = 0; i < maxCycles; i++) {
    const ok = plc.scan()
    for (const l of plc.log) if (!seen.has(l)) { seen.add(l); lines.push(l.msg) }
    if (!ok) break
    // the summary ends with a line of ====; a few cycles more let the last messages out
    if (closing < 0 && lines.some(l => /^\| =+TESTS FINISHED RUNNING=+/.test(l))) closing = i
    if (closing >= 0 && i - closing > 20) break
  }
  const run = parseTcUnitLog(lines)
  if (!run.done) run.incomplete = plc.fault ? 'TcUnit stopped before it had run all tests' : 'TcUnit did not report the end of the test run in the time given. A longer --timeout may be all it needs'
  return run
}

/** Scan until every test has finished, or until the simulated time runs out. */
export function runTests(plc: Plc, timeoutMs = 30000): TestRun | null {
  if (hasRealTcUnit(plc)) return runRealTcUnit(plc, timeoutMs)
  if (!readTests(plc)) return null
  let run: TestRun | null = null
  const maxCycles = Math.ceil(timeoutMs / plc.cycleMs)
  for (let i = 0; i < maxCycles; i++) {
    if (!plc.scan()) break
    // reading results every cycle would be wasteful: check often at first, then every 10 cycles
    if (i < 20 || i % 10 === 0) { run = readTests(plc); if (run?.done) return run }
  }
  return readTests(plc)
}
