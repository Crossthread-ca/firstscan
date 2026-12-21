// firstscan sysml: turn a SysML v2 model into Structured Text, and check its requirements.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Plc } from '../engine/plc'
import { exportUnit } from '../engine/tcxml'
import { checkModel, describeCheck } from '../sysml/check'
import { translateSysml } from '../sysml/translate'
import type { Out } from './main'

export const SYSML_HELP = `firstscan sysml <file.sysml> [options]
Turn a SysML v2 model into Structured Text, and check the requirements in it.

It reads a part of SysML v2: parts, attributes, ports, enums, state machines and requirements.
What it does not read is an error with the line; nothing is left out in silence. See docs/sysml.md.

  --st              print the Structured Text
  --out <folder>    write it as TwinCAT files (.TcPOU, .TcGVL, .TcDUT)
  --check           try every combination of the inputs from every state the program can reach,
                    and show how a requirement can be broken. Exit code 1 if one can.

With --check
  --step <t>        PLC time between two scans, e.g. 10ms (default: the longest up to 100ms that
                    fits every duration in the model)
  --depth <n>       stop after n scans in a row
  --limit <t>       stop after this much time (default 60s)

  --json            print the result as JSON
`

function milliseconds(s: string, what: string): number {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m)$/i.exec(s.trim())
  const ms = m ? parseFloat(m[1]) * ({ ms: 1, s: 1000, m: 60000 } as Record<string, number>)[m[2].toLowerCase()] : NaN
  if (!(ms > 0)) throw new Error(`${what} needs a duration like 10ms, 1s or 2m`)
  return ms
}

export function sysml(argv: string[], out: Out): number {
  const args = [...argv]
  const flag = (n: string) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true }
  const opt = (n: string) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; if (v === undefined) throw new Error(`${n} needs a value`); args.splice(i, 2); return v }
  const c = (code: string, s: string) => (out.color ? `\x1b[${code}m${s}\x1b[0m` : s)
  try {
    if (flag('--help') || flag('-h') || !args.length) { out.log(SYSML_HELP); return argv.length ? 0 : 2 }
    const st = flag('--st'), check = flag('--check'), json = flag('--json'), folder = opt('--out')
    const step = opt('--step'), depth = opt('--depth'), limit = opt('--limit')
    const stepMs = step === undefined ? undefined : milliseconds(step, '--step')
    if (stepMs !== undefined && !Number.isInteger(stepMs)) throw new Error('--step needs whole milliseconds')
    if (depth !== undefined && !/^[1-9]\d*$/.test(depth)) throw new Error('--depth needs a number of scans')
    const [file, ...rest] = args
    if (!file) throw new Error('Which model? firstscan sysml <file.sysml>')
    if (rest.length) throw new Error(`Unexpected "${rest[0]}"`)
    let src: string
    try { src = readFileSync(file, 'utf8') } catch { throw new Error(`Cannot read ${file}`) }

    const m = translateSysml(src)
    const errors = m.problems.filter(p => p.severity === 'error')
    if (!json) for (const p of m.problems) out.log(`${file}:${p.line}:${p.col}: ${p.severity === 'error' ? c('31', 'error') : c('33', 'note')}: ${p.msg}`)
    if (!m.ok) {
      if (json) out.log(JSON.stringify({ file, ok: false, problems: m.problems }, null, 2))
      else out.log(c('31', `${errors.length} error${errors.length === 1 ? '' : 's'}, so nothing was translated`))
      return 1
    }
    const plc = new Plc(m.files.map(f => ({ name: f.name + '.st', text: f.text })))
    const wrong = plc.diags.find(d => d.severity === 'error')
    if (wrong) throw new Error(`The generated code does not compile (${m.files[wrong.file]?.name}, line ${wrong.line}: ${wrong.msg}). This is a bug in FirstScan`)

    const written: string[] = []
    if (folder !== undefined) for (const f of m.files) for (const x of exportUnit(f.name, f.text)) {
      const path = join(folder, x.path)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, x.xml)
      written.push(x.path)
    }
    const result = check ? checkModel(m, { stepMs, maxDepth: depth === undefined ? undefined : +depth, maxMs: limit === undefined ? undefined : milliseconds(limit, '--limit') }) : null
    const words = result && describeCheck(result)
    if (json) {
      out.log(JSON.stringify({ file, ok: true, problems: m.problems, files: m.files, written, inputs: m.inputs, outputs: m.outputs, requirements: m.requirements, machines: m.machines, check: result }, null, 2))
      return words && !words.ok ? 1 : 0
    }
    if (st) for (const f of m.files) out.log(`${c('2', `// ───── ${f.name}`)}\n${f.text}`)
    const n = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`
    const blocks = m.files.filter(f => f.name.startsWith('FB_')).length
    out.log(`${basename(file)}: ${n(blocks, 'function block')}, ${n(m.machines.length, 'state machine')}, ${n(m.inputs.length, 'input')}, ${n(m.outputs.length, 'output')}, ${n(m.requirements.length, 'requirement')} to check. The code compiles.`)
    if (folder !== undefined) out.log(`Written to ${folder}: ${written.join(', ')}`)
    if (words) {
      out.log('')
      for (const l of words.found) out.log(l.startsWith('BROKEN') ? c('31', l) : l.startsWith('HOLDS') ? c('32', l) : l)
      if (!m.requirements.length) out.log(c('33', 'The model has no requirement that is claimed with satisfy or assert, so this only looked for ways to stop the PLC.'))
      out.log('')
      for (const l of words.covered) out.log(l)
      return words.ok ? 0 : 1
    }
    if (!st && folder === undefined) out.log('Add --st to see the code, --out <folder> to write TwinCAT files, --check to try the requirements.')
    return 0
  } catch (e) {
    out.log(`firstscan: ${(e as Error).message}`)
    return 2
  }
}
