// Pictures of the robot cell at chosen moments. Usage: node scripts/robot/shots.mjs outDir [WxH] [light|dark] t1,t2,... [scale]
// Needs the dev server; URL points at it.
import { chromium } from 'playwright-core'
const [out = '.', size = '1200x700', theme = 'dark', times = '4,6', scale = '1'] = process.argv.slice(2)
const [w, h] = size.split('x').map(Number)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : 'chrome', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] })
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: +scale, colorScheme: theme })
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(m.type(), m.text().slice(0, 300)) })
page.on('pageerror', e => console.log('pageerror', e.message))
await page.goto((process.env.URL ?? 'http://localhost:5230/') + 'scripts/robot/stage.html')
await page.waitForFunction(() => window.view, null, { timeout: 8000 })
console.log(await page.evaluate(() => { const g = document.querySelector('canvas').getContext('webgl2'); const i = g.getExtension('WEBGL_debug_renderer_info'); return g.getParameter(i ? i.UNMASKED_RENDERER_WEBGL : g.RENDERER) }))
await page.evaluate(() => { m.startPressed = true; run(0.3); m.startPressed = false; simmed = m.time; })
let t = 0.3
for (const at of times.split(',').map(Number)) {
  await page.evaluate(([t, at, x]) => {
    if (at - t > 3) { run(at - t - 3); t = at - 3 }
    m.inside = x
    simmed = 0; const base = m.time; const n = Math.round((at - t) * 60)
    // frame() counts from its own clock: keep the two in step
    window.simmed = window.__c ?? 0
    for (let i = 0; i < n; i++) window.frame(60)
    window.__c = window.simmed
  }, [t, at, !!process.env.INSIDE])
  t = at
  await page.screenshot({ path: `${out}/${theme}-${size}-${String(at).replace('.', '_')}.png` })
}
console.log(await page.evaluate(() => { const i = view.parts.renderer.info; i.autoReset = false; i.reset(); window.frame(60); return JSON.stringify(i.render) }))
await browser.close()
