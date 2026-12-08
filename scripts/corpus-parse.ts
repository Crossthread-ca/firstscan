// Parse every TwinCAT object file under the given folders and report what the parser rejects.
// Usage: npx tsx scripts/corpus-parse.ts corpus/TcUnit [more folders] [--show N] [--grep text]
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { importTcFile } from '../src/engine/tcxml'
import { parseFile } from '../src/engine/parser'

const args = process.argv.slice(2)
const show = args.includes('--show') ? +args[args.indexOf('--show') + 1] : 15
const grep = args.includes('--grep') ? args[args.indexOf('--grep') + 1] : ''
const roots = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')))
const files: string[] = []
const walk = (d: string) => {
  for (const e of readdirSync(d)) {
    if (e === '.git' || e === 'node_modules') continue
    const p = join(d, e)
    const s = statSync(p)
    if (s.isDirectory()) walk(p)
    else if (/\.(TcPOU|TcGVL|TcDUT|TcIO)$/i.test(e)) files.push(p)
  }
}
roots.forEach(walk)
let ok = 0, bad = 0, notSt = 0, importErr = 0
const msgs = new Map<string, { n: number; ex: string }>()
for (const f of files) {
  const u = importTcFile(readFileSync(f, 'utf8'), f)
  if ('error' in u) { importErr++; continue }
  if (u.warnings.length) { notSt++; continue }
  const r = parseFile(u.text, 0, u.name)
  const errs = r.diags.filter(d => d.severity === 'error')
  if (!errs.length) { ok++; continue }
  bad++
  const e = errs[0]
  const line = u.text.split('\n')[e.line - 1] ?? ''
  const key = e.msg.replace(/"[^"]*"/g, '"…"').replace(/\b[A-Za-z_][A-Za-z0-9_]*\b(?= :)/g, 'X')
  const cur = msgs.get(key) ?? { n: 0, ex: '' }
  cur.n++
  if (!cur.ex || (grep && e.msg.includes(grep))) cur.ex = `${f.split('/').slice(-1)[0]}:${e.line}:${e.col}  ${e.msg}\n      | ${line.trim().slice(0, 150)}`
  msgs.set(key, cur)
}
console.log(`${files.length} files: ${ok} parse cleanly, ${bad} with errors, ${notSt} not Structured Text, ${importErr} unreadable`)
for (const [k, v] of [...msgs.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, show)) console.log(`\n${String(v.n).padStart(4)} × ${k}\n      ${v.ex}`)
