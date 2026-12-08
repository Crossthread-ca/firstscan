import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli } from '../src/cli/main'
import { EXAMPLES, exampleFiles } from '../src/examples'
import { exportTwinCat } from '../src/ui/project'

/** Write an example to a temporary folder as TwinCAT object files, the way a project keeps them. */
function sample(id: string, edit?: (path: string, xml: string) => string): string {
  const ex = EXAMPLES.find(e => e.id === id)!
  const dir = mkdtempSync(join(tmpdir(), 'firstscan-'))
  for (const f of exportTwinCat(exampleFiles(ex))) {
    mkdirSync(join(dir, f.path.split('/')[0]), { recursive: true })
    writeFileSync(join(dir, f.path), edit ? edit(f.path, f.xml) : f.xml)
  }
  return dir
}
function run(...argv: string[]) {
  const lines: string[] = []
  const code = cli(argv, { log: s => lines.push(s), color: false })
  return { code, text: lines.join('\n') }
}

describe('the firstscan command', () => {
  it('checks a clean TwinCAT project', () => {
    const r = run('check', sample('tank'))
    expect(r.code).toBe(0)
    expect(r.text).toMatch(/4 files, 0 errors, 0 warnings/)
  })

  it('names the object, the part and the line of an error, as TwinCAT does', () => {
    const dir = sample('pumps', (path, xml) => path.endsWith('FB_CountingPump.TcPOU') ? xml.replace('nStarts := nStarts + 1;', 'nStarts := nStart + 1;') : xml)
    const r = run('check', dir)
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/POUs\/FB_CountingPump\.TcPOU: FB_CountingPump\.Switch \(Impl\), line 2: error: Unknown name "nStart"\. Did you mean nStarts\?/)
    expect(r.text).toMatch(/1 error/)
  })

  it('runs a project and prints the values asked for', () => {
    const r = run('run', sample('blinker'), '--time', '5s', '--watch', 'MAIN.nBlinks,MAIN.tHalf')
    expect(r.code).toBe(0)
    expect(r.text).toMatch(/MAIN\.nBlinks\s+5/)
    expect(r.text).toMatch(/MAIN\.tHalf\s+T#500ms/)
    expect(r.text).toMatch(/500 cycles, 5\.000 s of PLC time/)
  })

  it('reports a fault with its place and exits with 1', () => {
    const r = run('run', sample('bugs'))
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/MAIN \(Impl\), line \d+: fault: This FOR loop never ends/)
  })

  it('runs TcUnit-style tests', () => {
    const ok = run('test', sample('tests'))
    expect(ok.text).toMatch(/✓ Clamp_KeepsValuesInRange  3 asserts/)
    expect(ok.text).toMatch(/2 tests: 2 passed, 0 failed/)
    expect(ok.code).toBe(0)
    const bad = run('test', sample('tests', (path, xml) => xml.replace('Expected := 10, Actual := F_Clamp(15, 0, 10)', 'Expected := 11, Actual := F_Clamp(15, 0, 10)')))
    expect(bad.code).toBe(1)
    expect(bad.text).toMatch(/✗ Clamp_KeepsValuesInRange\n\s+expected 11 but got 10\. above the range/)
    expect(bad.text).toMatch(/2 tests: 1 passed, 1 failed/)
  })

  it('gives JSON for build servers', () => {
    const r = run('test', sample('tests'), '--json')
    const j = JSON.parse(r.text)
    expect(j).toMatchObject({ errors: 0, tests: 2, failed: 0, unfinished: 0 })
    expect(j.suites[0].tests[0]).toMatchObject({ name: 'Clamp_KeepsValuesInRange', finished: true, failed: false })
  })

  it('explains itself on bad input', () => {
    expect(run().code).toBe(2)
    expect(run('check', '/no/such/folder').text).toMatch(/No such file or folder/)
    expect(run('frobnicate', '.').text).toMatch(/Unknown command/)
    expect(run('run', sample('blinker'), '--time', 'soon').text).toMatch(/not a duration/)
  })
})
