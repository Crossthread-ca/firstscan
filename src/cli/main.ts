// The firstscan command: check, run and test Structured Text projects without a PLC.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { importFiles, type Incoming, type ProjectFile } from '../engine/loader'
import { Plc } from '../engine/plc'
import { locate } from '../engine/tcxml'
import { readTests, runTests } from '../engine/tcunit'
import { formatValue, typeName } from '../engine/types'

import { VERSION } from '../version'
export { VERSION }

const HELP = `firstscan ${VERSION}
Check, run and test TwinCAT-style Structured Text without a PLC.

Usage
  firstscan check <path>             Report errors and warnings. Exit code 1 if there are errors.
  firstscan run   <path> [options]   Run the project and print what it did.
  firstscan test  <path> [options]   Run TcUnit-style test suites. Exit code 1 if a test fails.
  firstscan gateway [options]        Start the gateway: live tags, trends and alarms in the browser.
                                     See firstscan gateway --help.

<path> is a TwinCAT PLC project folder (with a .plcproj), a folder of
.TcPOU / .TcGVL / .TcDUT / .TcIO or .st files, or a single file.

Options
  --time <t>        run: how long to run, in PLC time (default 1s). Examples: 500ms, 10s, 2m
  --cycles <n>      run: number of cycles instead of --time
  --cycle <ms>      task cycle time in milliseconds (default 10)
  --watch <a,b,c>   run: variables to print at the end, e.g. MAIN.nCount,GVL.bReady
  --timeout <t>     test: give up after this much PLC time (default 30s)
  --werror          check: treat warnings as errors
  --json            print the result as JSON
  --help, --version
`

export interface Out { log: (s: string) => void; color: boolean }

const WANTED = /\.(TcPOU|TcGVL|TcDUT|TcIO|st|exp)$/i
const SKIP_DIR = /^(\.git|node_modules|_Boot|_CompileInfo|_Libraries|dist|corpus)$/i

function walk(dir: string, out: string[]) {
  for (const e of readdirSync(dir).sort()) {
    const p = join(dir, e)
    let st
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) { if (!e.startsWith('.') && !SKIP_DIR.test(e)) walk(p, out) }
    else if (WANTED.test(e) || /\.plcproj$/i.test(e)) out.push(p)
  }
}

interface Project { name: string; root: string; files: ProjectFile[]; notes: string[] }

/** One project per .plcproj found; without one, everything under the path is one project. */
export function loadProjects(path: string): Project[] {
  const abs = resolve(path)
  if (!existsSync(abs)) throw new Error(`No such file or folder: ${path}`)
  const read = (p: string): Incoming => ({ path: p, text: readFileSync(p, 'utf8') })
  if (statSync(abs).isFile()) {
    if (/\.plcproj$/i.test(abs)) return loadProjects(dirname(abs))
    const r = importFiles([read(abs)])
    return [{ name: basename(abs), root: dirname(abs), files: r.files, notes: r.notes }]
  }
  const all: string[] = []
  walk(abs, all)
  const projs = all.filter(p => /\.plcproj$/i.test(p))
  if (!projs.length) {
    const r = importFiles(all.map(read))
    return [{ name: basename(abs), root: abs, files: r.files, notes: r.notes }]
  }
  return projs.map(pp => {
    const root = dirname(pp)
    const inside = all.filter(p => p.startsWith(root + '/') || p.startsWith(root + '\\'))
    // paths relative to the project folder, so the .plcproj build list can be matched
    const r = importFiles(inside.map(p => ({ path: relative(root, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') })))
    return { name: basename(pp).replace(/\.plcproj$/i, ''), root, files: r.files, notes: r.notes }
  })
}

function parseDuration(s: string): number {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i.exec(s.trim())
  if (!m) throw new Error(`"${s}" is not a duration. Write it like 500ms, 10s or 2m`)
  const unit = (m[2] ?? 's').toLowerCase()
  return parseFloat(m[1]) * (unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60000 : 3600000)
}

/** Where a message sits, the way TwinCAT's error list names it. */
function where(p: Project, fileIdx: number, line: number, col: number): string {
  const f = p.files[fileIdx]
  if (!f) return p.name
  const path = f.path ?? f.name
  if (f.parts) {
    const at = locate(f.parts, line)
    if (at) return `${path}: ${at.label}, line ${at.line}`
  }
  return `${path}:${line}:${col}`
}

export function cli(argv: string[], out: Out): number {
  const args = [...argv]
  const flag = (name: string) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true }
  const opt = (name: string) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; if (v === undefined) throw new Error(`${name} needs a value`); args.splice(i, 2); return v }
  const c = (code: string, s: string) => (out.color ? `\x1b[${code}m${s}\x1b[0m` : s)
  const red = (s: string) => c('31', s), green = (s: string) => c('32', s), yellow = (s: string) => c('33', s), dim = (s: string) => c('2', s), bold = (s: string) => c('1', s)
  try {
    if (flag('--version') || flag('-v')) { out.log(VERSION); return 0 }
    if (flag('--help') || flag('-h') || !args.length) { out.log(HELP); return args.length ? 0 : 2 }
    const json = flag('--json'), werror = flag('--werror')
    const cycleMs = +(opt('--cycle') ?? 10)
    if (!(cycleMs > 0)) throw new Error('--cycle must be a positive number of milliseconds')
    const time = opt('--time'), cycles = opt('--cycles'), watch = opt('--watch'), timeout = opt('--timeout')
    const [cmd, path, ...rest] = args
    if (!['check', 'run', 'test'].includes(cmd)) throw new Error(`Unknown command "${cmd}". Use check, run or test (see firstscan --help)`)
    if (!path) throw new Error(`${cmd} needs a path: firstscan ${cmd} <folder or file>`)
    if (rest.length) throw new Error(`Unexpected "${rest[0]}"`)
    const projects = loadProjects(path)
    let exit = 0
    const results: any[] = []
    for (const p of projects) {
      const many = projects.length > 1
      if (!p.files.length) {
        if (!json) out.log(`${many ? bold(p.name) + ': ' : ''}${yellow('no Structured Text files found')}`)
        results.push({ project: p.name, files: 0 })
        continue
      }
      const plc = new Plc(p.files.map(f => ({ name: f.name + '.st', text: f.text })), { cycleMs })
      const errors = plc.diags.filter(d => d.severity === 'error'), warnings = plc.diags.filter(d => d.severity === 'warning')
      const res: any = {
        project: p.name, files: p.files.length,
        errors: errors.length, warnings: warnings.length,
        problems: plc.diags.map(d => ({ severity: d.severity, file: p.files[d.file]?.path ?? p.files[d.file]?.name, where: where(p, d.file, d.line, d.col), message: d.msg })),
        notes: p.notes,
      }
      results.push(res)
      if (!json) {
        if (many) out.log(bold(`\n${p.name}`) + dim(`  ${relative(process.cwd(), p.root) || '.'}`))
        for (const n of p.notes) out.log(`${yellow('note')}: ${n}`)
        for (const d of plc.diags) out.log(`${where(p, d.file, d.line, d.col)}: ${d.severity === 'error' ? red('error') : yellow('warning')}: ${d.msg}`)
      }
      if (errors.length || (werror && warnings.length)) exit = 1
      if (cmd === 'check' || errors.length) {
        if (!json) {
          const summary = `${p.files.length} file${p.files.length === 1 ? '' : 's'}, ${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`
          out.log(errors.length ? red(summary) : warnings.length ? yellow(summary) : green(summary))
          if (errors.length && cmd !== 'check') out.log(dim(`The project has errors, so it was not ${cmd === 'run' ? 'run' : 'tested'}.`))
        }
        continue
      }
      const fault = () => {
        const f = plc.fault
        if (!f) return null
        return { where: where(p, f.file, f.line, f.col), pou: f.pou, message: f.msg, cycle: plc.cycle }
      }
      if (cmd === 'run') {
        if (!plc.entry.length) { if (!json) out.log(yellow('There is no PROGRAM, so nothing runs.')); res.ran = false; continue }
        const n = cycles !== undefined ? Math.max(0, Math.floor(+cycles)) : Math.ceil(parseDuration(time ?? '1s') / cycleMs)
        for (let i = 0; i < n; i++) if (!plc.scan()) break
        res.cycles = plc.cycle
        res.timeMs = plc.timeMs
        res.log = plc.log.map(l => ({ timeMs: l.timeMs, level: l.level, message: l.msg }))
        res.fault = fault()
        const paths = watch ? watch.split(',').map(s => s.trim()).filter(Boolean) : []
        const values: Record<string, string> = {}
        if (paths.length) {
          for (const w of paths) { const s = plc.lookup(w); values[w] = s ? formatValue(s.type, s.get()) : '(not found)' }
        } else {
          // nothing asked for: the plain variables of the programs that ran
          for (const root of plc.symbols()) {
            if (root.kind !== 'program' || !plc.entry.some(e => e.raw === root.name)) continue
            for (const s of root.children!()) {
              const k = s.type.k
              if (k === 'bool' || k === 'int' || k === 'real' || k === 'time' || k === 'string' || k === 'enum') values[s.path] = formatValue(s.type, s.get())
            }
          }
        }
        res.values = values
        if (!json) {
          for (const l of plc.log) out.log(`${dim((l.timeMs / 1000).toFixed(3) + ' s')}  ${l.level === 'error' ? red(l.msg) : l.level === 'warn' ? yellow(l.msg) : l.msg}`)
          const width = Math.max(0, ...Object.keys(values).map(k => k.length))
          for (const [k, v] of Object.entries(values)) out.log(`${k.padEnd(width)}  ${v}`)
          out.log(dim(`${plc.cycle} cycles, ${(plc.timeMs / 1000).toFixed(3)} s of PLC time at ${cycleMs} ms per cycle`))
          if (plc.fault) out.log(`${res.fault.where}: ${red('fault')}: ${plc.fault.msg}`)
        }
        if (plc.fault) exit = 1
        continue
      }
      // test
      if (!readTests(plc)) {
        if (!json) out.log(yellow('No test suites found. A suite is a function block that EXTENDS FB_TestSuite, called through TcUnit.RUN().'))
        res.tests = 0
        continue
      }
      const run = runTests(plc, parseDuration(timeout ?? '30s'))!
      res.fault = fault()
      res.suites = run.suites
      res.tests = run.tests
      res.failed = run.failed
      res.unfinished = run.unfinished
      res.timeMs = plc.timeMs
      if (!json) {
        for (const s of run.suites) {
          out.log(bold(s.name))
          for (const t of s.tests) {
            if (t.failed) out.log(`  ${red('✗')} ${t.name}\n      ${t.message}`)
            else if (!t.finished) out.log(`  ${yellow('…')} ${t.name}\n      did not finish (TEST_FINISHED was never reached)`)
            else out.log(`  ${green('✓')} ${t.name}${dim(`  ${t.asserts} assert${t.asserts === 1 ? '' : 's'}`)}`)
          }
          if (!s.tests.length) out.log(dim('  no tests ran in this suite'))
        }
        if (plc.fault) out.log(`${res.fault.where}: ${red('fault')}: ${plc.fault.msg}`)
        const passed = run.tests - run.failed - run.unfinished + run.suites.flatMap(s => s.tests).filter(t => t.failed && !t.finished).length
        const line = `${run.tests} test${run.tests === 1 ? '' : 's'}: ${passed} passed, ${run.failed} failed${run.unfinished ? `, ${run.unfinished} did not finish` : ''}`
        out.log((run.failed || run.unfinished || plc.fault ? red(line) : green(line)) + dim(`  (${(plc.timeMs / 1000).toFixed(2)} s of PLC time)`))
      }
      if (run.failed || run.unfinished || plc.fault || run.tests === 0) exit = 1
    }
    if (json) out.log(JSON.stringify(projects.length === 1 ? results[0] : results, null, 2))
    void typeName
    return exit
  } catch (e) {
    out.log(`firstscan: ${(e as Error).message}`)
    return 2
  }
}
