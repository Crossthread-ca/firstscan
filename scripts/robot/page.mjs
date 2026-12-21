// The real playground page with the robot cell open: a picture, the frame rate, and what gets loaded when.
// Usage: node scripts/robot/page.mjs outDir url [light|dark] [WxH] [scale] [seconds]
import { chromium } from 'playwright-core'
const [out, url, theme = 'light', size = '1440x900', scale = '2', secs = '7'] = process.argv.slice(2)
const [w, h] = size.split('x').map(Number)
const args = process.env.NOGL ? ['--disable-gpu', '--disable-3d-apis'] : process.env.SOFT ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']
const browser = await chromium.launch({ channel: 'chrome', args })
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: +scale, colorScheme: theme })
const loaded = []
page.on('pageerror', e => console.log('pageerror', e.message))
page.on('console', m => { if (m.type() === 'error') console.log('console', m.text().slice(0, 200)) })
page.on('response', async r => { if (/\.(js|css|ts)(\?|$)/.test(r.url())) loaded.push([r.url().split('/').pop().slice(0, 50), +(r.headers()['content-length'] ?? 0)]) })
await page.goto(url); await page.waitForTimeout(1500)
const before = loaded.length
console.log('at start:', loaded.length < 12 ? JSON.stringify(loaded) : `${loaded.length} files; three.js among them: ${loaded.some(l => /three|robot3d/.test(l[0]))}`)
const how = await page.evaluate(() => { const s = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'robot')); if (s) { s.value = 'robot'; s.dispatchEvent(new Event('change', { bubbles: true })); return 'select' } location.hash = 'robot'; return 'hash' })
if (!await page.waitForSelector('.r3', { timeout: 3000 }).catch(() => null)) { await page.getByText('Robot cell').first().click({ timeout: 3000 }).catch(e => console.log('could not open it:', e.message.slice(0, 120))) }
await page.waitForTimeout(1500)
console.log('opened by', how, '| loaded after opening:', JSON.stringify(loaded.slice(before).filter(l => /three|robot|Pass|Orbit/.test(l[0])).slice(0, 5)))
await page.locator('.r3 .go').click({ timeout: 3000 }).catch(e => console.log('no start button', e.message.slice(0, 100)))
const fps = await page.evaluate(async s => { const t = []; await new Promise(done => { const t0 = performance.now(); const f = n => { t.push(n); n - t0 < s * 1000 ? requestAnimationFrame(f) : done() }; requestAnimationFrame(f) }); const d = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b); return { fps: +(1000 * d.length / (t[t.length - 1] - t[0])).toFixed(1), median: d[d.length >> 1].toFixed(1), p99: d[d.length * 0.99 | 0].toFixed(1), canvas: (c => c && [c.width, c.height])(document.querySelector('.r3-canvas')) } }, +secs)
console.log(JSON.stringify(fps), await page.locator('.goals').innerText().then(t => t.replace(/\n+/g, ' | ')).catch(() => 'no goals'))
await page.screenshot({ path: `${out}/page-${process.env.NAME ?? theme}.png` })
await browser.close()
