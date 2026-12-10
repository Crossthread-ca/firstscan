// Compile every TwinCAT PLC project (a folder with a .plcproj) under the given roots and tally the errors.
// A project is compiled together with the library projects it refers to, when they are in the same repository.
// Usage: npx tsx scripts/corpus-compile.ts corpus [--show N] [--only substring] [--no-libraries]
import { readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { loadProjects } from '../src/cli/main'
import { Plc } from '../src/engine/plc'

const args = process.argv.slice(2)
const show = args.includes('--show') ? +args[args.indexOf('--show') + 1] : 30
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : ''
const roots = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')))
const projects: string[] = []
const walk = (d: string, out: string[], re: RegExp) => {
  for (const e of readdirSync(d)) {
    if (e === '.git' || e === 'node_modules') continue
    const p = join(d, e)
    if (statSync(p).isDirectory()) walk(p, out, re)
    else if (re.test(e)) out.push(p)
  }
}
const projFiles: string[] = []
roots.forEach(r => walk(r, projFiles, /\.plcproj$/i))
for (const p of projFiles) projects.push(dirname(p))
const tally = new Map<string, { n: number; ex: string }>()
let totalFiles = 0, cleanProjects = 0, crashed = 0, totalErr = 0, libErr = 0, withLibs = 0, cleanWithLibs = 0, spare = 0
for (const dir of [...new Set(projects)]) {
  if (only && !dir.includes(only)) continue
  // only what the project actually builds, and the libraries it refers to
  const proj = loadProjects(dir, { libraries: !args.includes('--no-libraries') }).find(p => p.root === join(process.cwd(), dir) || p.root === dir) ?? loadProjects(dir)[0]
  const units = proj.files.map(f => ({ name: f.name + '.st', text: f.text, library: f.library }))
  const own = units.filter(u => !u.library).length
  totalFiles += own
  const t0 = Date.now()
  let plc: Plc
  try { plc = new Plc(units, { namespace: proj.namespace }) } catch (e) { crashed++; console.log(`CRASH ${dir}: ${(e as Error).stack?.split('\n').slice(0, 4).join(' | ')}`); continue }
  const errs = plc.diags.filter(d => d.severity === 'error')
  const inLibs = errs.filter(e => units[e.file]?.library).length
  totalErr += errs.length - inLibs
  libErr += inLibs
  spare += plc.unused.filter(e => e.severity === 'error').length
  if (proj.libraries.length) withLibs++
  if (!errs.length) { cleanProjects++; if (proj.libraries.length) cleanWithLibs++ }
  const internal = errs.filter(e => /internal error/i.test(e.msg))
  for (const e of internal) console.log(`INTERNAL ${dir}: ${e.msg}`)
  console.log(`${String(own).padStart(4)} files ${String(errs.length - inLibs).padStart(5)} errors ${String(Date.now() - t0).padStart(5)} ms  ${dir.replace(/^corpus\//, '')}${proj.libraries.length ? `  [+ ${proj.libraries.map(l => l.name).join(', ')}: ${inLibs} errors]` : ''}`)
  for (const e of errs) {
    const key = e.msg.replace(/"[^"]*"/g, '"…"').replace(/\b\d+\b/g, 'N').slice(0, 110)
    const cur = tally.get(key) ?? { n: 0, ex: '' }
    cur.n++
    if (!cur.ex) cur.ex = `${units[e.file]?.name}:${e.line}  ${e.msg.slice(0, 160)}\n        | ${(units[e.file]?.text.split('\n')[e.line - 1] ?? '').trim().slice(0, 140)}`
    tally.set(key, cur)
  }
}
console.log(`\n${totalFiles} files in ${new Set(projects).size} projects: ${cleanProjects} projects compile cleanly, ${crashed} crashed, ${totalErr} errors of their own, ${libErr} inside libraries`)
console.log(`${withLibs} projects use library projects from their repository; ${cleanWithLibs} of those compile cleanly`)
console.log(`${spare} problems are in parts of libraries that the project does not use, and are not counted`)
for (const [k, v] of [...tally.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, show)) console.log(`\n${String(v.n).padStart(5)} × ${k}\n        ${v.ex}`)
