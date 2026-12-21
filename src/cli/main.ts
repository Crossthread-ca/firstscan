// The firstscan command: check, run and test Structured Text projects without a PLC.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { isBuiltInLibrary } from '../engine/compiler'
import { eventClassesIn, eventClassesSt, type EventClassDef } from '../engine/libs/eventlogger'
import { neededProjectTypes, projectTypesIn, type ProjectTypeDef } from '../engine/tctypes'
import { declared, isBuiltInName } from '../engine/libs'
import { importFiles, type Incoming, type ProjectFile } from '../engine/loader'
import { Plc } from '../engine/plc'
import { locate, plcprojInfo, type PlcprojInfo } from '../engine/tcxml'
import { hasRealTcUnit, readTests, runTests } from '../engine/tcunit'
import { formatValue, typeName } from '../engine/types'

import { VERSION } from '../version'
export { VERSION }

const HELP = `firstscan ${VERSION}
Check, run and test TwinCAT-style Structured Text without a PLC.

Usage
  firstscan check <path>             Report errors and warnings. Exit code 1 if there are errors.
  firstscan run   <path> [options]   Run the project and print what it did.
  firstscan test  <path> [options]   Run TcUnit-style test suites. Exit code 1 if a test fails.
  firstscan ide   [folder]           Edit, run and test the project in the browser, saving to its files.
  firstscan new   <name>             Make a new TwinCAT PLC project.
  firstscan gateway [options]        Start the gateway: live tags, trends and alarms in the browser.
                                     See firstscan gateway --help.
  firstscan sysml <file.sysml>       Turn a SysML v2 model into Structured Text and check its
                                     requirements. See firstscan sysml --help.

<path> is a TwinCAT PLC project folder (with a .plcproj), a folder of
.TcPOU / .TcGVL / .TcDUT / .TcIO or .st files, or a single file.

Options
  --time <t>        run: how long to run, in PLC time (default 1s). Examples: 500ms, 10s, 2m
  --cycles <n>      run: number of cycles instead of --time
  --cycle <ms>      task cycle time in milliseconds (default 10)
  --watch <a,b,c>   run: variables to print at the end, e.g. MAIN.nCount,GVL.bReady
  --timeout <t>     test: give up after this much PLC time (default 30s)
  --werror          check: treat warnings as errors
  --libraries       list every problem inside the library projects the project refers to
  --no-libraries    do not look for the library projects the project refers to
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

/** A library project that was compiled together with the project. */
export interface UsedLibrary { name: string; namespace: string; path: string; files: number }
export interface Project {
  name: string; root: string; files: ProjectFile[]; notes: string[]
  /** The project's own library name, when its .plcproj gives one. */
  namespace?: string
  libraries: UsedLibrary[]
  /** Libraries it refers to that FirstScan has no version of and found no project for. */
  missing: string[]
}

/** The files a .plcproj builds, with paths relative to `from` in messages. */
function projectFiles(proj: string, from: string, all?: string[]): { files: ProjectFile[]; notes: string[] } {
  const root = dirname(proj)
  let inside = all?.filter(p => p.startsWith(root + '/') || p.startsWith(root + '\\'))
  if (!inside) { inside = []; walk(root, inside) }
  // paths relative to the project folder, so the .plcproj build list can be matched
  const r = importFiles(inside.map(p => ({ path: relative(root, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') })))
  if (from !== root) for (const f of r.files) if (f.path) f.path = relative(from, join(root, f.path)).replace(/\\/g, '/')
  return r
}

/** Where library projects are looked for: the repository the project is in, or else the folder that was given. */
function searchRoot(start: string, given: string): string {
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d
    if (dirname(d) === d) break
  }
  return start.startsWith(given) ? given : start
}

/** Every .plcproj under a folder, by the names it goes by as a library. */
function libraryIndex(top: string): Map<string, { path: string; info: PlcprojInfo }> {
  const found: string[] = []
  const look = (dir: string, depth: number) => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isDirectory()) { if (depth < 14 && !e.name.startsWith('.') && !SKIP_DIR.test(e.name)) look(join(dir, e.name), depth + 1) }
      else if (/\.plcproj$/i.test(e.name)) found.push(join(dir, e.name))
    }
  }
  look(top, 0)
  const index = new Map<string, { path: string; info: PlcprojInfo }>()
  for (const path of found) {
    let info: PlcprojInfo
    try { info = plcprojInfo(readFileSync(path, 'utf8')) } catch { continue }
    for (const n of [...info.names, basename(path).replace(/\.plcproj$/i, '')]) if (!index.has(n.toLowerCase())) index.set(n.toLowerCase(), { path, info })
  }
  return index
}

const indexes = new Map<string, ReturnType<typeof libraryIndex>>()

/** Add the library projects a project refers to (and those they refer to) to its files. */
function addLibraries(p: Project, proj: string, given: string) {
  const own = plcprojInfo(readFileSync(proj, 'utf8'))
  p.namespace = own.namespace || undefined
  const top = searchRoot(p.root, given)
  let index = indexes.get(top)
  if (!index) indexes.set(top, index = libraryIndex(top))
  // TcUnit is open source: a repository that holds the library itself gets the real one, not FirstScan's stand-in
  const real = (name: string) => name.toLowerCase() === 'tcunit' && index!.has('tcunit') && resolve(index!.get('tcunit')!.path) !== resolve(proj)
  const wanted = own.refs.filter(r => !isBuiltInLibrary(r.name) || real(r.name))
  if (!wanted.length) return
  const seen = new Set<string>([resolve(proj)])
  const queue = [...wanted]
  for (let i = 0; i < queue.length; i++) {
    const ref = queue[i]
    const hit = index.get(ref.name.toLowerCase())
    if (!hit) { if (!p.missing.includes(ref.name)) p.missing.push(ref.name); continue }
    if (seen.has(resolve(hit.path))) continue
    seen.add(resolve(hit.path))
    const namespace = hit.info.namespace || ref.namespace
    const r = projectFiles(hit.path, p.root)
    for (const f of r.files) p.files.push({ ...f, library: namespace })
    p.libraries.push({ name: ref.name, namespace, path: relative(p.root, hit.path).replace(/\\/g, '/'), files: r.files.length })
    for (const next of hit.info.refs) if ((!isBuiltInLibrary(next.name) || real(next.name)) && !queue.some(q => q.name.toLowerCase() === next.name.toLowerCase())) queue.push(next)
  }
}

/**
 * The event classes of the TwinCAT project a PLC project belongs to, as the file TC_EVENTS that
 * TwinCAT generates for the PLC code. They are kept in the .tsproj and in .tmc files, in the
 * folder of the PLC project or the one above it.
 */
function addEventClasses(p: Project) {
  if (p.files.some(f => f.name.toLowerCase() === 'tc_events')) return
  const defs: EventClassDef[] = []
  for (const dir of [p.root, dirname(p.root)]) {
    let entries: string[]
    try { entries = readdirSync(dir).sort() } catch { continue }
    for (const e of entries) {
      if (!/\.(tsproj|tmc)$/i.test(e)) continue
      let text: string
      try { text = readFileSync(join(dir, e), 'utf8') } catch { continue }
      if (!text.includes('<EventId')) continue
      for (const d of eventClassesIn(text)) if (!defs.some(x => x.name.toLowerCase() === d.name.toLowerCase())) defs.push(d)
    }
  }
  if (!defs.length) return
  p.files.push({ name: 'TC_EVENTS', text: eventClassesSt(defs), path: '(event classes of the TwinCAT project)', readOnly: true })
  p.notes.push(`${defs.length} event class${defs.length === 1 ? '' : 'es'} of the TwinCAT project ${defs.length === 1 ? 'is' : 'are'} there as TC_EVENTS: ${defs.map(d => d.name).join(', ')}.`)
}

/** The .xti files of an I/O configuration, at most a few thousand. */
function xtiFiles(dir: string, out: string[], depth = 0) {
  if (depth > 8 || out.length > 4000) return
  let entries: string[]
  try { entries = readdirSync(dir).sort() } catch { return }
  for (const e of entries) {
    const p = join(dir, e)
    let st
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) { if (!e.startsWith('.') && e !== 'node_modules') xtiFiles(p, out, depth + 1) }
    else if (/\.xti$/i.test(e)) out.push(p)
  }
}

/**
 * The types that terminals and devices generated are kept in the TwinCAT project, not in the PLC
 * project. The ones this project mentions and does not declare are added as a file of their own.
 */
function addProjectTypes(p: Project) {
  if (p.files.some(f => f.name.toLowerCase() === 'tc_types')) return
  // the folder with the .tsproj: the PLC project's own, or up to two above it
  let home = ''
  for (let dir = p.root, i = 0; i < 3 && !home; dir = dirname(dir), i++) {
    try { if (readdirSync(dir).some(e => /\.tsproj$/i.test(e))) home = dir } catch { /* not readable */ }
  }
  if (!home) return
  const sources: string[] = []
  try { for (const e of readdirSync(home).sort()) if (/\.tsproj$/i.test(e)) sources.push(join(home, e)) } catch { return }
  xtiFiles(home, sources)
  const words = new Set<string>()
  for (const f of p.files) for (const m of f.text.matchAll(/[A-Za-z_]\w*/g)) words.add(m[0].toLowerCase())
  const own = new Set<string>()
  for (const f of p.files) for (const n of declared(f.text).keys()) own.add(n)
  const defs: ProjectTypeDef[] = []
  for (const s of sources) {
    let text: string
    try { if (statSync(s).size > 64 * 1024 * 1024) continue; text = readFileSync(s, 'utf8') } catch { continue }
    if (!text.includes('<DataType')) continue
    for (const d of projectTypesIn(text)) if (!defs.some(x => x.name.toLowerCase() === d.name.toLowerCase())) defs.push(d)
  }
  const need = neededProjectTypes(defs, n => words.has(n), n => own.has(n) || isBuiltInName(n))
  if (!need.length) return
  p.files.push({ name: 'TC_TYPES', text: need.map(d => d.st).join('\n\n') + '\n', path: '(data types of the TwinCAT project)', readOnly: true })
  const names = need.map(d => d.name)
  p.notes.push(`${need.length} data type${need.length === 1 ? '' : 's'} that the TwinCAT project keeps outside the PLC (made by terminals and devices) ${need.length === 1 ? 'was' : 'were'} read from its I/O configuration: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}.`)
}

/** One project per .plcproj found; without one, everything under the path is one project. */
export function loadProjects(path: string, opts: { libraries?: boolean } = {}): Project[] {
  const abs = resolve(path)
  if (!existsSync(abs)) throw new Error(`No such file or folder: ${path}`)
  const read = (p: string): Incoming => ({ path: p, text: readFileSync(p, 'utf8') })
  if (statSync(abs).isFile()) {
    if (/\.plcproj$/i.test(abs)) return loadProjects(dirname(abs), opts)
    const r = importFiles([read(abs)])
    return [{ name: basename(abs), root: dirname(abs), files: r.files, notes: r.notes, libraries: [], missing: [] }]
  }
  const all: string[] = []
  walk(abs, all)
  const projs = all.filter(p => /\.plcproj$/i.test(p))
  if (!projs.length) {
    const r = importFiles(all.map(read))
    return [{ name: basename(abs), root: abs, files: r.files, notes: r.notes, libraries: [], missing: [] }]
  }
  return projs.map(pp => {
    const root = dirname(pp)
    const r = projectFiles(pp, root, all)
    const p: Project = { name: basename(pp).replace(/\.plcproj$/i, ''), root, files: r.files, notes: r.notes, libraries: [], missing: [] }
    addEventClasses(p)
    if (opts.libraries !== false) addLibraries(p, pp, abs)
    addProjectTypes(p)
    return p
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
    const json = flag('--json'), werror = flag('--werror'), listLibraries = flag('--libraries'), noLibraries = flag('--no-libraries')
    const cycleMs = +(opt('--cycle') ?? 10)
    if (!(cycleMs > 0)) throw new Error('--cycle must be a positive number of milliseconds')
    const time = opt('--time'), cycles = opt('--cycles'), watch = opt('--watch'), timeout = opt('--timeout')
    const [cmd, path, ...rest] = args
    if (!['check', 'run', 'test'].includes(cmd)) throw new Error(`Unknown command "${cmd}". Use ide, new, check, run, test, gateway or sysml (see firstscan --help)`)
    if (!path) throw new Error(`${cmd} needs a path: firstscan ${cmd} <folder or file>`)
    if (rest.length) throw new Error(`Unexpected "${rest[0]}"`)
    const projects = loadProjects(path, { libraries: !noLibraries })
    let exit = 0
    const results: any[] = []
    for (const p of projects) {
      const many = projects.length > 1
      if (!p.files.length) {
        if (!json) out.log(`${many ? bold(p.name) + ': ' : ''}${yellow('no Structured Text files found')}`)
        results.push({ project: p.name, files: 0 })
        continue
      }
      const plc = new Plc(p.files.map(f => ({ name: f.name + '.st', text: f.text, library: f.library })), { cycleMs, namespace: p.namespace, projectName: p.name })
      // what is wrong in the project's own files, and what is wrong inside the libraries it refers to
      const inLibrary = (d: { file: number }) => p.files[d.file]?.library
      const mine = plc.diags.filter(d => !inLibrary(d))
      const errors = mine.filter(d => d.severity === 'error'), warnings = mine.filter(d => d.severity === 'warning')
      const libErrors = plc.diags.filter(d => inLibrary(d) && d.severity === 'error')
      // and what is wrong in parts of a library that the project does not use: that does not stop it
      const notUsed = plc.unused.filter(d => d.severity === 'error')
      // the project's own objects: not those of libraries, and not what was written for it (TC_EVENTS)
      const ownFiles = p.files.filter(f => !f.library && !f.readOnly).length
      const res: any = {
        project: p.name, files: ownFiles,
        errors: errors.length, warnings: warnings.length,
        problems: mine.map(d => ({ severity: d.severity, file: p.files[d.file]?.path ?? p.files[d.file]?.name, where: where(p, d.file, d.line, d.col), message: d.msg })),
        notes: p.notes,
      }
      if (p.libraries.length) {
        res.libraries = p.libraries.map(l => ({ ...l, errors: libErrors.filter(d => inLibrary(d) === l.namespace).length, errorsInUnusedParts: notUsed.filter(d => inLibrary(d) === l.namespace).length }))
        res.libraryProblems = libErrors.map(d => ({ library: inLibrary(d), file: p.files[d.file]?.path ?? p.files[d.file]?.name, where: where(p, d.file, d.line, d.col), message: d.msg }))
      }
      if (p.missing.length) res.librariesNotFound = p.missing
      results.push(res)
      if (!json) {
        if (many) out.log(bold(`\n${p.name}`) + dim(`  ${relative(process.cwd(), p.root) || '.'}`))
        for (const n of p.notes) out.log(`${yellow('note')}: ${n}`)
        for (const d of mine) out.log(`${where(p, d.file, d.line, d.col)}: ${d.severity === 'error' ? red('error') : yellow('warning')}: ${d.msg}`)
        for (const l of p.libraries) {
          const errs = libErrors.filter(d => inLibrary(d) === l.namespace)
          out.log(`${errs.length ? red('library') : dim('library')} ${l.name}${dim(`  ${l.path}, ${l.files} files`)}${errs.length ? red(`  ${errs.length} error${errs.length === 1 ? '' : 's'} inside it`) : ''}`)
          const shown = listLibraries ? errs : errs.slice(0, 3)
          for (const d of shown) out.log(`  ${where(p, d.file, d.line, d.col)}: ${red('error')}: ${d.msg}`)
          if (shown.length < errs.length) out.log(dim(`  and ${errs.length - shown.length} more. List them all with --libraries`))
          const spare = notUsed.filter(d => inLibrary(d) === l.namespace)
          if (spare.length) {
            out.log(dim(`  ${spare.length} problem${spare.length === 1 ? '' : 's'} in parts of it that this project does not use${listLibraries ? ':' : ' (not counted)'}`))
            if (listLibraries) for (const d of spare) out.log(dim(`    ${where(p, d.file, d.line, d.col)}: ${d.msg}`))
          }
        }
        if (p.missing.length && (errors.length || libErrors.length)) {
          out.log(`${yellow('note')}: the project refers to ${p.missing.length === 1 ? 'a library' : 'libraries'} FirstScan has no version of and found no project for: ${p.missing.join(', ')}`)
        }
      }
      if (errors.length || libErrors.length || (werror && warnings.length)) exit = 1
      if (cmd === 'check' || errors.length || libErrors.length) {
        if (!json) {
          const summary = `${ownFiles} file${ownFiles === 1 ? '' : 's'}, ${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`
            + (libErrors.length ? `, ${libErrors.length} error${libErrors.length === 1 ? '' : 's'} in libraries` : '')
          out.log(errors.length || libErrors.length ? red(summary) : warnings.length ? yellow(summary) : green(summary))
          if ((errors.length || libErrors.length) && cmd !== 'check') out.log(dim(`The project has errors, so it was not ${cmd === 'run' ? 'run' : 'tested'}.`))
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
      if (!hasRealTcUnit(plc) && !readTests(plc)) {
        if (!json) out.log(yellow('No tests found. A TcUnit suite is a function block that EXTENDS FB_TestSuite, called through TcUnit.RUN(). A test case of Tc3_PlcTestFramework is one that EXTENDS FB_TestCaseBase, with F_CallTestController() called in every cycle.'))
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
            else if (!t.finished) out.log(`  ${yellow('…')} ${t.name}\n      ${t.waiting ?? 'did not finish (TEST_FINISHED was never reached)'}`)
            else out.log(`  ${green('✓')} ${t.name}${dim(`  ${t.asserts} assert${t.asserts === 1 ? '' : 's'}`)}`)
          }
          if (!s.tests.length) out.log(dim('  no tests ran in this suite'))
        }
        if (plc.fault) out.log(`${res.fault.where}: ${red('fault')}: ${plc.fault.msg}`)
        if (run.incomplete) out.log(yellow(run.incomplete))
        const passed = run.tests - run.failed - run.unfinished + run.suites.flatMap(s => s.tests).filter(t => t.failed && !t.finished).length
        const line = `${run.tests} test${run.tests === 1 ? '' : 's'}: ${passed} passed, ${run.failed} failed${run.unfinished ? `, ${run.unfinished} did not finish` : ''}`
        out.log((run.failed || run.unfinished || run.incomplete || plc.fault ? red(line) : green(line)) + dim(`  (${(plc.timeMs / 1000).toFixed(2)} s of PLC time)`))
      }
      if (run.incomplete) res.incomplete = run.incomplete
      if (run.failed || run.unfinished || run.incomplete || plc.fault || run.tests === 0) exit = 1
    }
    if (json) out.log(JSON.stringify(projects.length === 1 ? results[0] : results, null, 2))
    void typeName
    return exit
  } catch (e) {
    out.log(`firstscan: ${(e as Error).message}`)
    return 2
  }
}
