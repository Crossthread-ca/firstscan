// End-to-end smoke test in a real (headless) browser. Usage: node scripts/e2e.mjs [outDir]
import { chromium } from 'playwright-core'
import { writeFileSync } from 'node:fs'
const out = process.argv[2] ?? '.'
const url = process.env.URL ?? 'http://localhost:5190/'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
const page = await ctx.newPage()
const problems = []
page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()) })
page.on('pageerror', e => problems.push('pageerror: ' + e.message))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`); if (!ok) failed++ }
const text = sel => page.locator(sel).first().innerText()
const shot = name => page.screenshot({ path: `${out}/${name}.png` })

await page.goto(url + '#blinker')
await page.waitForTimeout(1500)
check('starts running', (await text('.pill')) === 'RUN')
const c1 = await text('.count')
await page.waitForTimeout(600)
check('cycle counter advances', (await text('.count')) !== c1)
check('watch shows variables', (await page.locator('.wrow').count()) >= 5)
check('inline values in the editor', (await page.locator('.iv').count()) >= 3)

// break the code, then fix it: an error list, then back to normal
await page.locator('.cm-line', { hasText: 'fbClock(IN := NOT fbClock.Q' }).click()
await page.keyboard.press('End')
await page.keyboard.type('\nnOops := 1;')
await page.waitForTimeout(900)
check('an error is reported', /1 error/.test(await text('.problems-head')), await text('.problems-head'))
check('the error names the problem', /Unknown name "nOops"/.test(await text('.problem')), await text('.problem'))
check('the PLC keeps running the old code', (await text('.pill')) === 'RUN')
await shot('e2e-error')
for (let i = 0; i < 12; i++) await page.keyboard.press('Backspace')
await page.waitForTimeout(900)
check('the error is gone', /No problems/.test(await text('.problems-head')), await text('.problems-head'))

// change the blink time while it runs
const before = await text('.count')
await page.locator('.cm-line', { hasText: 'tHalf    : TIME := T#500MS' }).click()
await page.keyboard.press('Home')
await page.keyboard.press('Shift+End')
await page.keyboard.type('tHalf    : TIME := T#100MS;')
await page.waitForTimeout(1200)
check('the edit compiles', /No problems/.test(await text('.problems-head')), (await text('.problems')).replace(/\n/g, ' | ').slice(0, 200))
const msgs = await page.evaluate(() => { document.querySelectorAll('.tool-tab')[1].click(); return document.querySelector('.msg-list').innerText })
check('online change is announced', /Online change/.test(msgs), msgs.slice(0, 90).replace(/\n/g, ' '))
check('the cycle counter was not reset', parseInt((await text('.count')).replace(/\D/g, '')) > parseInt(before.replace(/\D/g, '')))
await page.evaluate(() => document.querySelectorAll('.tool-tab')[0].click())
await page.waitForTimeout(2500)
// measured in PLC time, so a busy computer does not change the result
const sample = async () => ({ n: parseInt(await page.locator('.wrow', { hasText: 'nBlinks' }).locator('.val').innerText()), t: parseFloat((await text('.count')).split('·')[1]) })
const s1 = await sample()
await page.waitForTimeout(1500)
const s2 = await sample()
const rate = (s2.n - s1.n) / (s2.t - s1.t)
check('the lamp now blinks about 4.5 times a second', rate > 3.9 && rate < 5.1, `${rate.toFixed(2)} per PLC second`)

// write a value from the watch list
const row = page.locator('.wrow', { hasText: 'nBlinks' })
await row.locator('.val').click()
await page.locator('#watch-edit').fill('500')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
check('a typed value is written', parseInt(await row.locator('.val').innerText()) >= 500, await row.locator('.val').innerText())
await shot('e2e-blinker')

// dialogs
await page.locator('button[title^="What FirstScan"]').click()
check('about dialog opens', /runs Structured Text/.test(await text('.dialog h2')))
await shot('e2e-about')
await page.keyboard.press('Escape')
await page.locator('button', { hasText: 'Export' }).click()
check('export lists TwinCAT files', /POUs\/MAIN\.TcPOU/.test(await page.locator('#export-pick').innerText()))
await page.locator('#export-pick').selectOption({ label: 'POUs/MAIN.TcPOU' })
check('export shows TwinCAT XML', /<TcPlcObject/.test(await page.locator('#export-text').inputValue()))
await shot('e2e-export')
await page.keyboard.press('Escape')
await page.locator('.tab-add').click()
await page.locator('#new-name').fill('FB_Valve')
await page.locator('.dialog .btn.primary').click()
await page.waitForTimeout(700)
check('a new file is added', /FB_Valve/.test(await text('.tabs')))
check('the new file compiles', /No problems/.test(await text('.problems-head')), (await text('.problems')).replace(/\n/g, ' | ').slice(0, 400))

// share link round trip
await page.locator('button', { hasText: 'Share' }).click()
await page.waitForTimeout(300)
const link = await page.evaluate(() => location.href)
check('share puts the project in the address', /#p=/.test(link), `${link.length} chars`)
const page2 = await ctx.newPage()
await page2.goto(link)
await page2.waitForTimeout(1500)
check('the link opens the same project, running', /FB_Valve/.test(await page2.locator('.tabs').innerText()) && (await page2.locator('.pill').innerText()) === 'RUN')
await page2.close()

// open a TwinCAT file
const tc = `<?xml version="1.0" encoding="utf-8"?>\n<TcPlcObject Version="1.1.0.1"><POU Name="MAIN" Id="{d14d6247-3ce3-459f-be22-6ee3520279ed}" SpecialFunc="None"><Declaration><![CDATA[PROGRAM MAIN\nVAR\n    nFromTwinCAT : INT;\nEND_VAR]]></Declaration><Implementation><ST><![CDATA[nFromTwinCAT := nFromTwinCAT + 2;]]></ST></Implementation></POU></TcPlcObject>`
writeFileSync(`${out}/MAIN.TcPOU`, tc)
await page.locator('#import-files').setInputFiles(`${out}/MAIN.TcPOU`)
await page.waitForTimeout(500)
if (await page.locator('.dialog').count()) await page.locator('.dialog .btn', { hasText: 'New project' }).click()
await page.waitForTimeout(900)
check('a .TcPOU file opens', /nFromTwinCAT/.test(await text('.cm-content')))
await page.locator('.btn.primary').first().click()
await page.waitForTimeout(700)
check('and runs', parseInt(await page.locator('.wrow', { hasText: 'nFromTwinCAT' }).locator('.val').innerText()) > 10)

// a machine: the motor starter driven with the mouse
await page.goto(url + '#motor')
await page.reload()
await page.waitForTimeout(1200)
if (await page.locator('.dialog').count()) await page.keyboard.press('Escape')
const start = page.locator('.sc-btn.green')
const box = await start.boundingBox()
if (!box) { check('motor scene is shown', false) } else {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down(); await page.waitForTimeout(300); await page.mouse.up()
  await page.waitForTimeout(1500)
  check('pressing Start runs the motor', /TRUE/.test(await page.locator('.wrow', { hasText: 'bMotor' }).innerText()))
  check('the first goal is ticked', (await page.locator('.goal.done').count()) >= 1)
  await page.locator('.sc-estop').click()
  await page.waitForTimeout(500)
  check('the emergency stop stops it', /FALSE/.test(await page.locator('.wrow', { hasText: 'bMotor' }).locator('.bv').innerText()))
  await shot('e2e-motor')
}
check('no errors in the browser console', problems.length === 0, problems.slice(0, 3).join(' | '))
await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
