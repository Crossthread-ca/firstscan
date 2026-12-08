// Run a .st file for N cycles and print diagnostics plus the variables of MAIN.
// Usage: npx tsx scripts/try.ts file.st [cycles]
import { readFileSync } from 'node:fs'
import { Plc } from '../src/engine/plc'
import { formatValue, typeName } from '../src/engine/types'
const [f, n] = process.argv.slice(2)
const text = readFileSync(f, 'utf8')
const plc = new Plc([{ name: 'MAIN.st', text }])
for (const d of plc.diags) console.log(`${d.severity} ${d.line}:${d.col} ${d.msg}`)
if (plc.ok) {
  for (let i = 0; i < +(n ?? 1); i++) if (!plc.scan()) break
  if (plc.fault) console.log(`FAULT line ${plc.fault.line} in ${plc.fault.pou}: ${plc.fault.msg}`)
  const dump = (syms: any[], ind: string, depth: number) => {
    for (const s of syms) {
      const kids = s.children && depth < 3 ? s.children() : null
      console.log(`${ind}${s.name} : ${typeName(s.type)} = ${formatValue(s.type, s.get())}`)
      if (kids && kids.length <= 12) dump(kids, ind + '  ', depth + 1)
    }
  }
  dump(plc.symbols(), '', 0)
  for (const l of plc.log) console.log(`[${l.level}] ${l.msg}`)
}
