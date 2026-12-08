// Trend drawing: stepped traces over clock time, one lane per tag.

export interface TrendSeries { label: string; unit?: string; bool: boolean; t: number[]; v: number[]; color: string }

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
const clock = (t: number, withSeconds: boolean) => {
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}${withSeconds ? ':' + p(d.getSeconds()) : ''}`
}
export const palette = () => [css('--accent', '#d9530a'), css('--true', '#1565d8'), css('--run', '#15803d'), '#9b6bdf', '#17a2b8', css('--warn', '#a15c07')]

export function fmtNum(v: number): string {
  const a = Math.abs(v)
  return a >= 1000 ? v.toFixed(0) : a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : v.toFixed(3)
}

export class Trend {
  private cursor: number | null = null
  private series: TrendSeries[] = []
  private from = 0
  private to = 1
  constructor(private canvas: HTMLCanvasElement, private onCursor?: (values: (number | null)[], t: number | null) => void) {
    canvas.addEventListener('mousemove', e => { this.cursor = e.offsetX; this.draw() })
    canvas.addEventListener('mouseleave', () => { this.cursor = null; this.draw() })
  }
  set(series: TrendSeries[], from: number, to: number) { this.series = series; this.from = from; this.to = to; this.draw() }

  draw() {
    const cv = this.canvas
    const w = cv.parentElement!.clientWidth
    const lanes = this.series.map(s => (s.bool ? 30 : 96))
    const h = lanes.reduce((a, b) => a + b + 10, 0) + 24
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr)
      cv.style.width = w + 'px'; cv.style.height = h + 'px'
    }
    const ctx = cv.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const line = css('--line', '#ddd'), ink3 = css('--ink-3', '#888'), ink = css('--ink', '#000'), panel = css('--panel', '#fff')
    const span = Math.max(1, this.to - this.from)
    const X = (t: number) => ((t - this.from) / span) * w
    ctx.font = '11px "JetBrains Mono Variable", ui-monospace, monospace'
    ctx.textBaseline = 'middle'
    // time grid
    const steps = [1000, 5000, 15000, 30000, 60000, 300000, 600000, 1800000, 3600000, 7200000]
    const step = steps.find(s => span / s <= 9) ?? 14400000
    const plotH = h - 24
    for (let t = Math.ceil(this.from / step) * step; t <= this.to; t += step) {
      const x = Math.round(X(t)) + 0.5
      ctx.strokeStyle = line; ctx.lineWidth = 1
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, plotH); ctx.stroke()
      const label = clock(t, step < 60000)
      const tw = ctx.measureText(label).width
      if (x - tw / 2 > 2 && x + tw / 2 < w - 2) { ctx.fillStyle = ink3; ctx.fillText(label, x - tw / 2, plotH + 12) }
    }
    const cursorT = this.cursor !== null ? this.from + (this.cursor / w) * span : null
    const readout: (number | null)[] = []
    let y = 0
    this.series.forEach((s, si) => {
      const laneH = lanes[si]
      const top = y + 6, bottom = y + laneH - 4
      ctx.strokeStyle = line; ctx.lineWidth = 1
      ctx.beginPath(); ctx.moveTo(0, y + laneH + 5.5); ctx.lineTo(w, y + laneH + 5.5); ctx.stroke()
      let min = Infinity, max = -Infinity
      for (let i = 0; i < s.v.length; i++) { if (s.t[i] < this.from - span * 0.05) continue; if (s.v[i] < min) min = s.v[i]; if (s.v[i] > max) max = s.v[i] }
      if (s.bool) { min = 0; max = 1 }
      else if (min === Infinity) { min = 0; max = 1 }
      else {
        const lo = min
        const pad = max - min < 1e-9 ? Math.max(1, Math.abs(max) * 0.1) : (max - min) * 0.1
        min -= pad; max += pad
        if (lo >= 0 && min < 0) min = 0
      }
      const Y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top)
      ctx.beginPath()
      let started = false, py = 0, at: number | null = null
      for (let i = 0; i < s.t.length; i++) {
        const x = Math.max(0, X(s.t[i])), yy = Y(s.v[i])
        if (cursorT !== null && s.t[i] <= cursorT) at = s.v[i]
        if (!started) { ctx.moveTo(x, yy); started = true } else { ctx.lineTo(x, py); ctx.lineTo(x, yy) }
        py = yy
      }
      if (started) ctx.lineTo(w, py)
      ctx.strokeStyle = s.color; ctx.lineWidth = 1.7; ctx.lineJoin = 'round'
      ctx.stroke()
      if (started) {
        // a light fill under the trace
        ctx.lineTo(w, bottom + 2); ctx.lineTo(Math.max(0, X(s.t[0])), bottom + 2); ctx.closePath()
        ctx.globalAlpha = s.bool ? 0.16 : 0.07; ctx.fillStyle = s.color; ctx.fill(); ctx.globalAlpha = 1
      }
      if (!s.bool) {
        for (const [label, ly] of [[fmtNum(max), top + 6], [fmtNum(min), bottom - 6]] as [string, number][]) {
          const tw = ctx.measureText(label).width
          ctx.globalAlpha = 0.85; ctx.fillStyle = panel; ctx.fillRect(1, ly - 7, tw + 7, 14); ctx.globalAlpha = 1
          ctx.fillStyle = ink3; ctx.fillText(label, 4, ly)
        }
      }
      readout.push(at)
      y += laneH + 10
    })
    if (this.cursor !== null && cursorT !== null) {
      const x = Math.round(this.cursor) + 0.5
      ctx.strokeStyle = ink; ctx.globalAlpha = 0.5; ctx.lineWidth = 1
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, plotH); ctx.stroke(); ctx.globalAlpha = 1
      const label = clock(cursorT, true)
      const tw = ctx.measureText(label).width + 10
      const lx = Math.min(w - tw, Math.max(0, x - tw / 2))
      ctx.fillStyle = ink; ctx.fillRect(lx, plotH + 3, tw, 18)
      ctx.fillStyle = panel; ctx.fillText(label, lx + 5, plotH + 12)
    }
    this.onCursor?.(readout, cursorT)
  }
}

/** A tiny trend for a tile. */
export function sparkline(cv: HTMLCanvasElement, t: number[], v: number[], color: string) {
  const w = cv.clientWidth || 160, h = cv.clientHeight || 36
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  cv.width = w * dpr; cv.height = h * dpr
  const ctx = cv.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  if (t.length < 2) return
  let min = Math.min(...v), max = Math.max(...v)
  if (max - min < 1e-9) { min -= 1; max += 1 }
  const X = (x: number) => ((x - t[0]) / (t[t.length - 1] - t[0])) * (w - 2) + 1
  const Y = (y: number) => h - 3 - ((y - min) / (max - min)) * (h - 6)
  ctx.beginPath()
  for (let i = 0; i < t.length; i++) { if (i === 0) ctx.moveTo(X(t[i]), Y(v[i])); else ctx.lineTo(X(t[i]), Y(v[i])) }
  ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.stroke()
  ctx.lineTo(w - 1, h); ctx.lineTo(1, h); ctx.closePath()
  ctx.globalAlpha = 0.1; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1
  ctx.beginPath(); ctx.arc(X(t[t.length - 1]), Y(v[v.length - 1]), 2.6, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill()
}
