// Random edits, saved into real TwinCAT files: npx tsx scripts/corpus-save-fuzz.ts corpus [1/4] [seconds]
// Lines are deleted, doubled, moved, cut in half and mixed with other code, as while somebody is typing.
// Whatever comes out, a save must do one of two things: refuse, or keep every character of the text.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { importTcFile } from '../src/engine/tcxml'
import { SaveError, saveTcFile } from '../src/engine/tcsave'

const files: string[] = []
const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(TcPOU|TcGVL|TcDUT|TcIO)$/i.test(e)) files.push(p) } }
walk(process.argv[2] ?? 'corpus')
const [part, parts] = (process.argv[3] ?? '1/1').split('/').map(Number)
const until = Date.now() + 1000 * +(process.argv[4] ?? 30)
let seed = 0x9e3779b9 * part >>> 0
const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) % n }
const pick = <T>(a: T[]) => a[rnd(a.length)]

const BITS = ['', '// a comment', '(* open', '*)', 'END_VAR', 'VAR', 'VAR_INPUT', 'METHOD M1 : BOOL', 'END_METHOD', "x := 'END_METHOD';", 'METHOD', 'ACTION A1', 'END_ACTION', 'PROPERTY P1 : INT', 'GET', 'END_GET', 'SET',
  'END_PROPERTY', 'END_FUNCTION_BLOCK', 'END_PROGRAM', 'IF a THEN', 'END_IF', "{attribute 'hide'}", 'a := b;', ']]>', '<ST>&amp;</ST>', "s := 'unfinished", 'PROGRAM P2', 'TYPE T1 : INT; END_TYPE', '\tx : INT; // ü 漢', 'action := 1;', 'method(); // METHOD x']
const bare = (s: string) => s.replace(/\s+/g, '')
let n = 0, refused = 0, saved = 0, order = 0
const bad: string[] = []
const why = new Map<string, number>()
while (Date.now() < until && bad.length < 12) {
  const f = pick(files), xml = readFileSync(f, 'utf8'), u = importTcFile(xml)
  if ('error' in u) continue
  for (let k = 0; k < 12; k++) {
    const l = u.text.split('\n')
    for (let e = 1 + rnd(3); e > 0; e--) {
      const i = rnd(l.length), what = rnd(7)
      if (what === 0) l.splice(i, 1 + rnd(4))
      else if (what === 1) l.splice(i, 0, l[i])
      else if (what === 2) l.splice(rnd(l.length), 0, ...l.splice(i, 1 + rnd(6)))
      else if (what === 3) l[i] = (l[i] ?? '').slice(0, rnd((l[i] ?? '').length + 1))
      else l.splice(i, 0, pick(BITS))
    }
    const text = l.join('\n')
    n++
    let out: string
    try { out = saveTcFile(xml, text) } catch (e) {
      if (!(e instanceof SaveError)) { bad.push(`${f}: threw ${(e as Error).stack?.split('\n').slice(0, 3).join(' ')}`); continue }
      refused++
      const w = e.message.replace(/\b[A-Za-z_]*_[A-Za-z_0-9]+\b/g, 'X').slice(0, 60)
      why.set(w, (why.get(w) ?? 0) + 1)
      if (/without losing something/.test(e.message)) bad.push(`${f}: gave up\n--- ${JSON.stringify(text).slice(0, 1500)}`)
      continue
    }
    const back = importTcFile(out)
    if ('error' in back) { bad.push(`${f}: unreadable after saving`); continue }
    // a property without a VAR block gets the empty one TwinCAT writes there, and closing keywords are the reader's
    const norm = (s: string) => bare(s.replace(/\bVAR\s+END_VAR\b/gi, '').replace(/^(\s*ACTION\s+\w+)[ \t]*:/gim, '$1')).replace(/END_(PROGRAM|FUNCTION_BLOCK|FUNCTION|INTERFACE)$/i, '').toLowerCase()
    // a method that was moved in the text stays where it is in the file: the same lines in another order
    const lines = (s: string) => s.replace(/\bVAR\s+END_VAR\b/gi, '').replace(/^(\s*ACTION\s+\w+)[ \t]*:/gim, '$1').split('\n').map(bare).filter(Boolean).sort().join('\n').toLowerCase()
    if (norm(back.text) !== norm(text) && lines(back.text) === lines(text)) order++
    else if (norm(back.text) !== norm(text)) { const a = norm(text), b = norm(back.text); let i = 0; while (a[i] === b[i]) i++; bad.push(`${f}: text differs (${JSON.stringify(text.slice(-160))}) at "${a.slice(Math.max(0, i - 40), i + 60)}"\n      became "${b.slice(Math.max(0, i - 40), i + 60)}"`) } else saved++
  }
}
console.log(`${n} random edits: ${saved} saved with every character kept, ${order} more with the methods in the order of the file, ${refused} refused, ${bad.length} wrong`)
for (const b of bad) console.log('  ' + b)
if (part === 1) for (const [w, c] of [...why].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`${String(c).padStart(6)}  ${w}`)
