// Open the app in a headless browser, optionally run some steps, and save a screenshot.
// Usage: node scripts/shot.mjs <out.png> [--url URL] [--w 1440] [--h 900] [--wait ms] [--theme dark|light] [--eval "js"] [--hash x]
import { chromium } from 'playwright-core'
const a = process.argv.slice(2)
const opt = (k, d) => (a.includes('--' + k) ? a[a.indexOf('--' + k) + 1] : d)
const out = a[0]
const url = opt('url', 'http://localhost:5190/') + (opt('hash', '') ? '#' + opt('hash', '') : '')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const page = await browser.newPage({ viewport: { width: +opt('w', 1440), height: +opt('h', 900) }, deviceScaleFactor: +opt('dpr', 1), colorScheme: opt('theme', 'light') })
const errors = []
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`) })
page.on('pageerror', e => errors.push(`[pageerror] ${e.message}\n${(e.stack || '').split('\n').slice(0, 4).join('\n')}`))
await page.goto(url, { waitUntil: 'load' })
await page.waitForTimeout(+opt('wait', 1500))
const js = opt('eval', '')
if (js) { const r = await page.evaluate(js); if (r !== undefined) console.log('eval:', typeof r === 'string' ? r : JSON.stringify(r)) ; await page.waitForTimeout(+opt('after', 600)) }
await page.screenshot({ path: out, fullPage: a.includes('--full') })
if (errors.length) console.log(errors.slice(0, 12).join('\n'))
console.log('saved', out)
await browser.close()
