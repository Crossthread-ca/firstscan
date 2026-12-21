// Saving, tried on real TwinCAT files: npx tsx scripts/corpus-save.ts corpus [1/4]
// (1/4: only the first of four equal parts, so that four can run side by side)
// Every object is saved unchanged, and then once for every body and declaration it has, with a line added to
// that one. The file must differ in that place only, and must read back as the text that was saved.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { importTcFile } from '../src/engine/tcxml'
import { SaveError, saveTcFile } from '../src/engine/tcsave'

const files: string[] = []
const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(TcPOU|TcGVL|TcDUT|TcIO)$/i.test(e)) files.push(p) } }
walk(process.argv[2] ?? 'corpus')
const [part, parts] = (process.argv[3] ?? '1/1').split('/').map(Number)
files.splice(0, files.length, ...files.filter((_, i) => i % parts === part - 1))

let edits = 0, good = 0, drawings = 0
const bad = new Map<string, string[]>()
const fail = (why: string, where: string) => { if (!bad.has(why)) bad.set(why, []); bad.get(why)!.push(where) }
const lines = (s: string) => s.split(/\r?\n/)
for (const f of files) {
  const xml = readFileSync(f, 'utf8')
  const u = importTcFile(xml)
  if ('error' in u) { fail('not read: ' + u.error.replace(/^\S+ /, ''), f); continue }
  try { if (saveTcFile(xml, u.text) !== xml) fail('changed by saving it unchanged', f) } catch (e) { fail('unchanged: ' + (e as Error).message, f); continue }
  // the splitter itself, which an unchanged text does not reach: a space at the end is no change either
  try { if (saveTcFile(xml, u.text + '\n') !== xml) fail('changed by a line break at the end', f) } catch (e) { fail('line break: ' + (e as Error).message.replace(/\b[A-Z]\w*_\w+\b/g, 'X'), f) }
  const text = lines(u.text)
  u.parts.forEach((p, i) => {
    edits++
    const isImpl = p.label.endsWith('(Impl)')
    const mark = isImpl ? 'nFirstScanMark := 1;' : '// FirstScan mark'
    // into a body: as its first line. Into a declaration: after its first line that is a header
    let at = p.line - 1
    if (!isImpl) {
      const end = (u.parts[i + 1]?.line ?? text.length + 1) - 1
      let k = at
      while (k < end && !/^\s*(VAR|TYPE|STRUCT|METHOD|PROPERTY|PROGRAM|FUNCTION|INTERFACE)/i.test(text[k])) k++
      at = Math.min(k + 1, end)
    }
    const next = [...text.slice(0, at), mark, ...text.slice(at)].join('\n')
    let out: string
    try { out = saveTcFile(xml, next) } catch (e) {
      if (e instanceof SaveError && /drawing/.test(e.message)) { drawings++; good++; return }
      fail('edit: ' + (e as Error).message.replace(/\b\w*_\w+\b/g, 'X'), `${f} ${p.label}`); return
    }
    const back = importTcFile(out)
    const squeeze = (x: string) => x.replace(/\n[ \t]*(?=\n)/g, '')   // an empty line on top of a declaration may come or go
    if ('error' in back || squeeze(back.text) !== squeeze(next)) { fail('does not read back as saved', `${f} ${p.label}`); return }
    // everything outside the edited place is still there: taking the mark out gives the old file, but for line ids
    const plain = (s: string) => s.replace(/[ \t]*<LineIds[\s\S]*?<\/LineIds>\r?\n?/g, '').replace(/nFirstScanMark := 1;|\/\/ FirstScan mark/, '').replace(/\s+/g, '')
      // three files keep code as plain text, not CDATA. The edited piece becomes CDATA, which says the same
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).replace(/&(quot|apos);/g, (_, q) => (q === 'quot' ? '"' : "'")).replace(/<ST\/>/g, '<ST></ST>')
    if (plain(out) !== plain(xml)) { fail('changed something else too', `${f} ${p.label}`); return }
    good++
  })
}
console.log(`${files.length} files, ${edits} edits: ${good} saved as asked (${drawings} of them refused because the body is a drawing)`)
for (const [why, where] of [...bad].sort((a, b) => b[1].length - a[1].length)) console.log(`${String(where.length).padStart(5)}  ${why}\n         ${where.slice(0, 3).join('\n         ')}`)
