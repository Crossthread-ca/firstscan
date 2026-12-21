// Writes the built-in examples to samples/ as TwinCAT object files, so the command line
// has something to chew on and people can add them to a TwinCAT project.
// Usage: npx tsx scripts/make-samples.ts
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { EXAMPLES, exampleFiles } from '../src/examples'
import { exportUnit } from '../src/engine/tcxml'

const NAMES: Record<string, string> = { tests: 'unit-tests', pumps: 'pump-station', bugs: 'classic-bugs' }
// the files carry random ids; a fixed sequence keeps the samples stable between runs
let n = 0
const stable = (xml: string) => xml.replace(/\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}/g, () => { const h = (++n).toString(16).padStart(12, '0'); return `{f1257ca4-0000-4000-8000-${h}}` })
rmSync('samples', { recursive: true, force: true })
// the ids are counted in this order: newer examples go last, so the files of the older ones stay the same
const NEWER = ['robot']
for (const ex of [...EXAMPLES].sort((a, b) => NEWER.indexOf(a.id) - NEWER.indexOf(b.id))) {
  if (ex.id === 'blank') continue
  const dir = join('samples', NAMES[ex.id] ?? ex.id)
  for (const f of exampleFiles(ex)) {
    for (const e of exportUnit(f.name, f.text)) {
      const p = join(dir, e.path)
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, '﻿' + stable(e.xml))
    }
  }
  console.log(dir)
}
