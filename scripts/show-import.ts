// Print the FirstScan text of one TwinCAT file around a line. Usage: npx tsx scripts/show-import.ts <file> <line> [context]
import { readFileSync } from 'node:fs'
import { importTcFile } from '../src/engine/tcxml'
const [f, line, ctx] = process.argv.slice(2)
const u = importTcFile(readFileSync(f, 'utf8'), f)
if ('error' in u) { console.log(u.error); process.exit(1) }
const lines = u.text.split('\n'); const L = +line, C = +(ctx ?? 6)
for (let i = Math.max(0, L - 1 - C); i < Math.min(lines.length, L + C); i++) console.log(`${i + 1 === L ? '>' : ' '}${String(i + 1).padStart(6)} ${lines[i]}`)
