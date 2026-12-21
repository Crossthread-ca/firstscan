// A clip of the robot cell, drawn frame by frame: usage: node scripts/robot/clip.mjs out.mp4 WxH [light|dark] [seconds]
// Needs the dev server (URL) and ffmpeg. Somebody steps into the cell halfway through.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
const [out, size = '1080x1350', theme = 'dark', secs = '15'] = process.argv.slice(2)
const [w, h] = size.split('x').map(Number), FPS = 60
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] })
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: theme })
page.on('pageerror', e => console.log('pageerror', e.message))
await page.goto((process.env.URL ?? 'http://localhost:5230/') + 'scripts/robot/stage.html')
await page.waitForFunction(() => window.view, null, { timeout: 8000 })
await page.evaluate(async ([w, h]) => {
  await document.fonts.ready
  m.startPressed = true; run(0.3); m.startPressed = false
  // begin with ten boxes on the pallet and the arm on its way to the next one
  const step = plc.lookup('MAIN.eStep')
  while (!(m.placed === 10 && step.get() === 1)) run(0.01)
  const c = document.createElement('canvas'); c.width = w; c.height = h
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'
  window.shoot = async i => {
    const t = i / 60
    m.inside = t > 6.85 && t < 9.2; m.startPressed = t > 9.7 && t < 10
    window.frame(60)
    g.drawImage(view.parts.renderer.domElement, 0, 0, w, h)
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.96)), a = new Uint8Array(await b.arrayBuffer())
    let s = ''; for (let k = 0; k < a.length; k += 32768) s += String.fromCharCode(...a.subarray(k, k + 32768))
    return btoa(s)
  }
}, [w, h])
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] })
const t0 = Date.now()
for (let i = 0; i < +secs * FPS; i++) { const b = Buffer.from(await page.evaluate(i => window.shoot(i), i), 'base64'); if (!ff.stdin.write(b)) await new Promise(r => ff.stdin.once('drain', r)) }
ff.stdin.end(); await new Promise(r => ff.on('close', r))
console.log(out, ((Date.now() - t0) / 1000).toFixed(0) + ' s', await page.evaluate(() => JSON.stringify({ placed: m.placed, dropped: m.dropped, crash: m.crash })))
await browser.close()
