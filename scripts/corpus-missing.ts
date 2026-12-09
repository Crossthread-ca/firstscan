// Which names do real projects use that FirstScan does not know? Compiles every TwinCAT PLC project
// under the given roots and lists the unknown types, blocks and names, most widely used first.
// Usage: npx tsx scripts/corpus-missing.ts corpus [--show N]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { importTcFile, plcprojFiles } from '../src/engine/tcxml'
import { Plc } from '../src/engine/plc'

const args = process.argv.slice(2)
const show = args.includes('--show') ? +args[args.indexOf('--show') + 1] : 80
const roots = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')))
const projFiles: string[] = []
const walk = (d: string) => {
  for (const e of readdirSync(d)) {
    if (e === '.git' || e === 'node_modules') continue
    const p = join(d, e)
    if (statSync(p).isDirectory()) walk(p)
    else if (/\.plcproj$/i.test(e)) projFiles.push(p)
  }
}
roots.forEach(walk)
const missing = new Map<string, { uses: number; projects: Set<string>; kind: string; example: string }>()
let clean = 0, total = 0, errors = 0
for (const dir of [...new Set(projFiles.map(p => dirname(p)))]) {
  const projFile = readdirSync(dir).find(e => /\.plcproj$/i.test(e))!
  const projText = readFileSync(join(dir, projFile), 'utf8')
  const files = plcprojFiles(projText).filter(f => /\.(TcPOU|TcGVL|TcDUT|TcIO)$/i.test(f)).map(f => join(dir, f)).filter(f => existsSync(f))
  const units: { name: string; text: string }[] = []
  for (const f of files) { const u = importTcFile(readFileSync(f, 'utf8'), f); if (!('error' in u)) units.push({ name: u.name + '.st', text: u.text }) }
  if (!units.length) continue
  total++
  let plc: Plc
  try { plc = new Plc(units) } catch { continue }
  const errs = plc.diags.filter(d => d.severity === 'error')
  errors += errs.length
  if (!errs.length) clean++
  for (const e of errs) {
    const m = /^Unknown (type|name|function block|function|interface) "([^"]+)"/.exec(e.msg)
    if (!m) continue
    const key = m[2].toLowerCase()
    const cur = missing.get(key) ?? { uses: 0, projects: new Set<string>(), kind: m[1], example: '' }
    cur.uses++
    cur.projects.add(dir)
    if (!cur.example) cur.example = (units[e.file]?.text.split('\n')[e.line - 1] ?? '').trim().slice(0, 110)
    missing.set(key, cur)
  }
}
console.log(`${total} projects, ${clean} compile cleanly, ${errors} errors, ${missing.size} different unknown names\n`)
console.log('projects  uses  name')
for (const [k, v] of [...missing.entries()].sort((a, b) => b[1].projects.size - a[1].projects.size || b[1].uses - a[1].uses).slice(0, show))
  console.log(`${String(v.projects.size).padStart(8)} ${String(v.uses).padStart(5)}  ${k.padEnd(34)} ${v.kind.padEnd(9)} ${v.example}`)
