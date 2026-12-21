// Click-through test of `firstscan ide` on a project on disk, in a headless browser.
// Usage: npm run build:cli && npm run build:ide && CHROME_PATH=… node scripts/e2e-ide.mjs [outDir]
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const out = process.argv[2] ?? '.'
const bin = resolve('bin/firstscan.mjs')
const dir = mkdtempSync(join(tmpdir(), 'firstscan-e2e-'))
const at = p => join(dir, 'Line', p), read = p => readFileSync(at(p), 'utf8')
const made = spawnSync(process.execPath, [bin, 'new', 'Line'], { cwd: dir, encoding: 'utf8' })
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra && !ok ? '  ' + extra : ''}`); if (!ok) failed++ }
check('firstscan new makes a project', made.status === 0 && existsSync(at('Line.plcproj')), made.stdout + made.stderr)
const twice = spawnSync(process.execPath, [bin, 'new', 'Line'], { cwd: dir, encoding: 'utf8' })
check('but never over an existing one', twice.status === 1)

const server = spawn(process.execPath, [bin, 'ide', 'Line', '--no-open', '--port', process.env.PORT ?? '5187'], { cwd: dir })
let printed = ''
server.stdout.on('data', d => { printed += d }); server.stderr.on('data', d => { printed += d })
const until = async (what, ms = 6000) => { const t = Date.now(); for (;;) { const v = await what(); if (v) return v; if (Date.now() - t > ms) return null; await new Promise(r => setTimeout(r, 60)) } }
const url = await until(() => /http:\/\/127\.0\.0\.1:\d+\/\?key=\S+/.exec(printed)?.[0])
if (!url) { console.log(printed); process.exit(1) }

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
page.setDefaultTimeout(5000)
const problems = []
page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()) })
page.on('pageerror', e => problems.push('pageerror: ' + e.message))
const text = sel => page.locator(sel).first().innerText()
const has = async (sel, re, ms) => !!(await until(async () => re.test((await page.locator(sel).allInnerTexts()).join('\n')), ms))
const save = () => page.keyboard.press('ControlOrMeta+s')
const shot = n => page.screenshot({ path: `${out}/${n}.png` })
try {
  await page.goto(url)
  check('the project opens', await has('.ex-title', /^Line$/), await text('body'))
  check('the key is not left in the address', !/key=/.test(page.url()), page.url())
  check('the tree shows its files', await has('.ex-tree', /POUs[\s\S]*MAIN/))
  check('it compiles', await has('.problems-head', /No problems/), await text('.problems'))

  // edit and save: one line changes on disk
  const before = read('POUs/MAIN.TcPOU')
  await page.locator('.cm-line', { hasText: 'nCycles := nCycles + 1;' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' // edited')
  check('unsaved work is marked', await has('#save', /Save/) && (await page.locator('.tab .unsaved').count()) === 1 && !(await page.locator('#save').isDisabled()))
  check('nothing is written before saving', read('POUs/MAIN.TcPOU') === before)
  await save()
  check('saving writes the file', !!(await until(() => read('POUs/MAIN.TcPOU') === before.replace('nCycles + 1;', 'nCycles + 1; // edited'))))
  check('and clears the mark', !!(await until(async () => (await page.locator('.tab .unsaved').count()) === 0)))

  // changed by something else
  writeFileSync(at('POUs/MAIN.TcPOU'), read('POUs/MAIN.TcPOU').replace('// edited', '// from outside'))
  check('a change from outside is loaded', await has('.cm-content', /from outside/))
  await page.locator('.cm-line', { hasText: 'from outside' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' and mine')
  writeFileSync(at('POUs/MAIN.TcPOU'), read('POUs/MAIN.TcPOU').replace('// from outside', '// other'))
  check('a clash is announced', await has('.editor-note', /changed on disk while you were editing/))
  await save()
  await page.waitForTimeout(300)
  check('and nothing is overwritten', /\/\/ other/.test(read('POUs/MAIN.TcPOU')))
  await shot('ide-conflict')
  await page.locator('.editor-note .btn', { hasText: 'Keep mine' }).click()
  await page.locator('.cm-content').click()
  await save()
  check('keeping mine saves mine', !!(await until(() => /from outside and mine/.test(read('POUs/MAIN.TcPOU')))))

  // a new function block and a test suite, used from MAIN
  const add = async (kind, name) => {
    await page.locator('.ex-head button[title="Add a file"]').click()
    await page.locator('.choice', { hasText: kind }).click()
    await page.locator('#new-name').fill(name)
    await page.locator('.dialog .btn.primary').click()
    await until(async () => (await page.locator('.dialog').count()) === 0)
  }
  await add('Function block', 'FB_Valve')
  check('a new file is on disk and in the project', existsSync(at('POUs/FB_Valve.TcPOU')) && /POUs\\FB_Valve\.TcPOU/.test(read('Line.plcproj')))
  await add('Function block', 'FB_Valve_Test')
  await page.locator('.cm-content').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')
  await page.evaluate(() => navigator.clipboard).catch(() => {})
  const suite = "FUNCTION_BLOCK FB_Valve_Test EXTENDS FB_TestSuite\nVAR\n    fbValve : FB_Valve;\nEND_VAR\nOpens();\nWrong();\n\nMETHOD Opens\nTEST('Opens');\nfbValve(bEnable := TRUE);\nAssertTrue(fbValve.bDone, 'it did not open');\nTEST_FINISHED();\nEND_METHOD\n\nMETHOD Wrong\nTEST('Wrong');\nAssertEquals_INT(Expected := 1, Actual := 2, Message := 'one is not two');\nTEST_FINISHED();\nEND_METHOD\nEND_FUNCTION_BLOCK\n"
  await page.locator('.cm-content').evaluate((n, t) => { const d = new DataTransfer(); d.setData('text/plain', t); n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) }, suite)
  await save()
  check('methods are saved as methods', !!(await until(() => /<Method Name="Opens"[\s\S]*<Method Name="Wrong"/.test(read('POUs/FB_Valve_Test.TcPOU')))))
  await page.locator('.ex-name', { hasText: 'MAIN' }).click()
  await page.locator('.cm-line', { hasText: 'nCycles : UDINT' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('\nfbTest : FB_Valve_Test;')
  await page.locator('.cm-line', { hasText: 'nCycles := nCycles + 1' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('\nTcUnit.RUN();')
  check('the project with tests compiles', await has('.problems-head', /No problems/), await text('.problems'))

  await page.locator('.tool-tab', { hasText: 'Tests' }).click()
  await page.locator('#run-tests').click()
  check('the tests run', await has('.test-sum', /1 of 2 passed, 1 failed/), await text('.tool-body'))
  check('a failure says why', /one is not two/.test(await text('.test.bad')))
  await shot('ide-tests')
  await page.locator('.test.bad').click()
  check('and leads to the test', await has('.tab.active', /FB_Valve_Test/))

  // moving around
  await page.locator('.cm-line', { hasText: 'fbValve : FB_Valve;' }).click()
  await page.keyboard.press('End')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('F12')
  check('F12 goes to the declaration', await has('.tab.active', /^FB_Valve$/m), await text('.tab.active'))
  await page.keyboard.press('ControlOrMeta+p')
  await page.locator('#quick-open').fill('opens')
  await page.keyboard.press('Enter')
  check('quick open finds a method', await has('.tab.active', /FB_Valve_Test/))
  await page.keyboard.press('ControlOrMeta+Shift+f')
  await page.locator('#ex-query').fill('bEnable')
  check('search looks in all files', await has('.ex-hits', /3 results[\s\S]*FB_Valve[\s\S]*FB_Valve_Test/), await text('.ex-hits'))
  await shot('ide-search')
  await page.locator('.explorer .tool-tab', { hasText: 'Files' }).click()

  // rename and delete
  await page.locator('.ex-row', { hasText: /FB_Valve$/ }).hover()
  await page.locator('button[title="Rename FB_Valve"]').click()
  await page.locator('#rename-to').fill('FB_Gate')
  await page.keyboard.press('Enter')
  check('renaming renames the file', !!(await until(() => existsSync(at('POUs/FB_Gate.TcPOU')) && !existsSync(at('POUs/FB_Valve.TcPOU')) && /FB_Gate\.TcPOU/.test(read('Line.plcproj')))))
  check('uses of the old name are errors now', await has('.problems', /FB_Valve/))
  await page.locator('.ex-row', { hasText: /FB_Valve_Test$/ }).hover()
  await page.locator('button[title="Delete FB_Valve_Test"]').click()
  await page.locator('.dialog .btn.primary').click()
  check('deleting deletes it', !!(await until(() => !existsSync(at('POUs/FB_Valve_Test.TcPOU')) && !/FB_Valve_Test/.test(read('Line.plcproj')))))

  // text that does not fit into the file
  await page.locator('.ex-name', { hasText: 'FB_Gate' }).click()
  await page.locator('.cm-line', { hasText: 'END_FUNCTION_BLOCK' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('\nPROGRAM Second\nEND_PROGRAM')
  await save()
  check('a second object in a file is refused, with a reason', await has('.editor-note', /Not saved\. .*one object/), await text('.editor-note'))
  await shot('ide-refused')

  // unsaved edits come back
  await page.waitForTimeout(800)
  await page.reload()
  check('unsaved edits are back after a reload', await has('.ex-row', /FB_Gate/) && !!(await until(async () => (await page.locator('.ex-row .unsaved').count()) >= 1)))
  check('nothing was left behind on disk', readdirSync(at('POUs')).sort().join() === 'FB_Gate.TcPOU,MAIN.TcPOU', readdirSync(at('POUs')).join())
  check('no errors in the browser console', problems.length === 0, problems.slice(0, 3).join(' | '))

  server.kill('SIGINT')
  check('it says so when the server is gone', await has('.toast', /not running any more/, 9000))
} catch (e) {
  failed++
  console.log('FAIL ' + e.message.split('\n').slice(0, 6).join('\n     '))
  await shot('ide-failed')
}
await browser.close()
server.kill()
rmSync(dir, { recursive: true, force: true })
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
