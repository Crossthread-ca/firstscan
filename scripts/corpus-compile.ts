// Compile every TwinCAT PLC project (a folder with a .plcproj) under the given roots and tally the errors.
// Usage: npx tsx scripts/corpus-compile.ts corpus [--show N] [--only substring]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { importTcFile, plcprojFiles } from '../src/engine/tcxml'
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
let totalFiles = 0, cleanProjects = 0, crashed = 0, totalErr = 0
for (const dir of [...new Set(projects)]) {
  if (only && !dir.includes(only)) continue
  // only what the project actually builds
  const projFile = readdirSync(dir).find(e => /\.plcproj$/i.test(e))!
  const files = plcprojFiles(readFileSync(join(dir, projFile), 'utf8')).filter(f => /\.(TcPOU|TcGVL|TcDUT|TcIO)$/i.test(f)).map(f => join(dir, f)).filter(f => existsSync(f))
  const units = []
  for (const f of files) {
    const u = importTcFile(readFileSync(f, 'utf8'), f)
    if ('error' in u) continue
    units.push({ name: u.name + '.st', text: u.text })
  }
  totalFiles += units.length
  const t0 = Date.now()
  let plc: Plc
  try { plc = new Plc(units) } catch (e) { crashed++; console.log(`CRASH ${dir}: ${(e as Error).stack?.split('\n').slice(0, 4).join(' | ')}`); continue }
  const errs = plc.diags.filter(d => d.severity === 'error')
  totalErr += errs.length
  if (!errs.length) cleanProjects++
  const internal = errs.filter(e => /internal error/i.test(e.msg))
  for (const e of internal) console.log(`INTERNAL ${dir}: ${e.msg}`)
  console.log(`${String(units.length).padStart(4)} files ${String(errs.length).padStart(5)} errors ${String(Date.now() - t0).padStart(5)} ms  ${dir.replace(/^corpus\//, '')}`)
  for (const e of errs) {
    const key = e.msg.replace(/"[^"]*"/g, '"…"').replace(/\b\d+\b/g, 'N').slice(0, 110)
    const cur = tally.get(key) ?? { n: 0, ex: '' }
    cur.n++
    if (!cur.ex) cur.ex = `${units[e.file]?.name}:${e.line}  ${e.msg.slice(0, 160)}\n        | ${(units[e.file]?.text.split('\n')[e.line - 1] ?? '').trim().slice(0, 140)}`
    tally.set(key, cur)
  }
}
console.log(`\n${totalFiles} files in ${new Set(projects).size} projects: ${cleanProjects} projects compile cleanly, ${crashed} crashed, ${totalErr} errors`)
for (const [k, v] of [...tally.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, show)) console.log(`\n${String(v.n).padStart(5)} × ${k}\n        ${v.ex}`)
