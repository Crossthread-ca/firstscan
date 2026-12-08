// Reading the results of TcUnit-style test suites out of a PLC (see the stand-in library in prelude.ts).

import type { Plc } from './plc'
import { Ref } from './types'

export interface TestResult { name: string; finished: boolean; failed: boolean; asserts: number; message: string }
export interface SuiteResult { name: string; tests: TestResult[] }
export interface TestRun { suites: SuiteResult[]; tests: number; failed: number; unfinished: number; done: boolean }

/** Null when the project has no test suites. */
export function readTests(plc: Plc): TestRun | null {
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

/** Scan until every test has finished, or until the simulated time runs out. */
export function runTests(plc: Plc, timeoutMs = 30000): TestRun | null {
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
