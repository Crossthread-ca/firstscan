// Click-through test of the gateway in a headless browser.
// Usage: node scripts/e2e-gateway.mjs <url> <admin password> [outDir]   (the gateway must be running)
import { chromium } from 'playwright-core'
const [url, password, out = '.'] = process.argv.slice(2)
// the flags let a headless browser without a graphics card draw the 3D view
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const problems = []
// the 401 comes from the wrong password this test types on purpose
page.on('console', m => { if (m.type() === 'error' && !/401/.test(m.text())) problems.push('console: ' + m.text()) })
page.on('pageerror', e => problems.push('pageerror: ' + e.message))
const models = []
page.on('response', r => { if (r.url().endsWith('.glb')) models.push(r.status()) })
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`); if (!ok) failed++ }
const text = sel => page.locator(sel).first().innerText()
const shot = name => page.screenshot({ path: `${out}/${name}.png` })

await page.goto(url)
await page.waitForTimeout(800)
if (password) {
  check('asks for a sign-in', (await page.locator('#login-pass').count()) === 1)
  await page.locator('#login-name').fill('admin')
  await page.locator('#login-pass').fill('not-the-password')
  await page.locator('.gw-login .btn.primary').click()
  await page.waitForTimeout(900)
  check('refuses a wrong password', /Wrong name or password/.test(await text('.form-err')))
  await page.locator('#login-pass').fill(password)
  await page.locator('.gw-login .btn.primary').click()
  await page.waitForTimeout(1500)
}
check('shows the overview', (await text('.gw-bar h1')) === 'Overview')
check('the device is running', /RUNNING/.test(await text('.gw-device')), await text('.gw-device .gw-detail'))
check('pinned values are live', parseFloat(await text('.gw-big')) > 0, await text('.gw-tile'))
await page.waitForTimeout(3500)
await shot('gw-overview')

await page.goto(url + '#process'); await page.waitForTimeout(1200)
check('the process screen draws the station', (await page.locator('.gw-stage svg').count()) === 1)
const svgText = sel => page.locator(sel).first().textContent()
const levelText = () => page.locator('.gw-stage .sc-readout', { hasText: '%' }).first().textContent()
// several readings: two alone can match when the level turns around in between
const levels = []
for (let i = 0; i < 6; i++) { levels.push(await levelText()); await page.waitForTimeout(700) }
check('the level moves', new Set(levels).size > 1, levels.join(' → '))
await page.locator('#sp-GVL_HMI\\.fStartLevel').fill('55')
await page.locator('#sp-GVL_HMI\\.fStartLevel').press('Tab')
await page.waitForTimeout(700)
await shot('gw-process')
// the 3D view: its models arrive, the labels show, and it switches back
await page.locator('.gw-view-switch .btn', { hasText: '3D' }).click()
await page.waitForSelector('.gw-3d-label', { timeout: 30000 }).catch(() => {})
await page.waitForTimeout(1500)
check('the 3D view shows the station', (await page.locator('.gw-3d canvas').count()) === 1 && (await page.locator('.gw-3d-label').count()) === 6, `${await page.locator('.gw-3d-label').count()} labels`)
check('the 3D view got its models', models.length >= 5 && models.every(s => s === 200), models.join(' '))
check('the 3D view shows the level', /V-100 · \d+\.\d %/.test(await text('.gw-3d-label.big')), await text('.gw-3d-label.big'))
await shot('gw-process-3d')
await page.locator('.gw-view-switch .btn', { hasText: 'Diagram' }).click()
await page.waitForTimeout(700)
check('and switches back to the diagram', (await page.locator('.gw-stage svg').count()) === 1 && (await page.locator('.gw-3d').count()) === 0)
// trip both pumps: faults, then alarms
await page.locator('.gw-simbox .btn', { hasText: 'Trip P-101A' }).click()
await page.locator('.gw-simbox .btn', { hasText: 'Trip P-101B' }).click()

await page.goto(url + '#tags'); await page.waitForTimeout(800)
check('lists the tags', (await page.locator('.gw-table.tags tbody tr').count()) > 40)
await page.locator('#tag-filter').fill('fStartLevel')
await page.waitForTimeout(300)
check('the setpoint written on the process screen arrived', /55/.test(await text('.gw-table.tags tbody tr .gw-val')), await text('.gw-table.tags tbody tr .gw-val'))
await page.locator('.gw-table.tags .gw-val.editable').first().click()
await page.locator('#tag-edit').fill('70')
await page.keyboard.press('Enter')
await page.waitForTimeout(700)
check('a value can be written from the tag list', /70/.test(await text('.gw-table.tags tbody tr .gw-val')))
await page.locator('#tag-filter').fill('')
await shot('gw-tags')

await page.goto(url + '#trends'); await page.waitForTimeout(2500)
check('draws trends', (await page.locator('.gw-legend').count()) >= 3)
await shot('gw-trends')

// by now the pumps have failed to start or tripped
await page.waitForTimeout(25000)
await page.goto(url + '#alarms'); await page.waitForTimeout(1200)
const active = await page.locator('.gw-alarm').count()
check('alarms came up after the pumps were tripped', active >= 1, `${active} active`)
check('the bell shows new alarms', /new alarm/.test(await text('.gw-bell')), await text('.gw-bell'))
await shot('gw-alarms')
await page.locator('.gw-alarm .btn', { hasText: 'Acknowledge' }).first().click()
await page.waitForTimeout(900)
check('an alarm can be acknowledged', /acknowledged by|Acknowledged/.test(await text('.gw-page')))

await page.goto(url + '#audit'); await page.waitForTimeout(900)
check('the audit log has the writes', /write/.test(await text('.gw-table')) && /fStartLevel/.test(await text('.gw-table')))
await shot('gw-audit')
if (password) {
  await page.goto(url + '#users'); await page.waitForTimeout(900)
  check('accounts can be managed', /admin/.test(await text('.gw-table')))
}
// put the plant back in order
await page.goto(url + '#process'); await page.waitForTimeout(900)
await page.locator('.gw-simbox .btn', { hasText: 'Trip P-101A' }).click()
await page.locator('.gw-simbox .btn', { hasText: 'Trip P-101B' }).click()
await page.locator('.btn', { hasText: 'Reset faults' }).click()
check('no errors in the browser console', problems.length === 0, problems.slice(0, 3).join(' | '))
await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
