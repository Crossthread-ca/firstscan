// The place the pump station stands in: a fenced gravel lease on the prairie under an open
// sky, with the wells the oil comes from on one side and the plant it goes to on the other.
//
// Everything here is made when the view starts, from shapes and from pictures painted in the
// browser. It adds no files to fetch.

import * as THREE from 'three'

export interface SiteOptions {
  /** The concrete under the skid: where it starts and ends along x, and half its width. */
  slab: { x0: number; x1: number; halfWidth: number }
  /** Places on the concrete that have seen some oil, as [x, z]. */
  stains?: [number, number][]
  /** Where the inlet line comes out of the ground and where the outlet line goes back in (both on z = 0). */
  inletX: number
  outletX: number
  /**
   * A plainer picture, for a computer that draws without a graphics card (a remote desktop, a
   * virtual machine): smaller pictures, no tufts of grass, no floodlights at dusk.
   */
  plain?: boolean
}

export interface Site {
  /** The sun. It casts the shadows. */
  sun: THREE.DirectionalLight
  /** Day, or dusk with the lights on. */
  setDusk(dusk: boolean): void
  /** Called for every picture: the time in ms, the seconds since the last picture, and how hard the wells flow (0 to 1). */
  update(now: number, dt: number, wells: number): void
  dispose(): void
}

// ── the plan of the place, in metres. x runs the way the oil flows, y is up. ──
const PAD = { x0: -16.5, x1: 17.5, z0: -16, z1: 16 }             // the gravel
const FENCE = { x0: -15, x1: 16, z0: -14.5, z1: 14.5, h: 2.1 }
const GATE = { x0: 3.5, x1: 9.5 }                                 // in the side at z1
const ROAD = { x: 6.5, to: 250, width: 6 }                        // from the gate to the range road
const HOUSE = { x: -9.6, z: -10.2, w: 4.6, d: 3.0, h: 2.7 }        // the control building
const JACKS: [number, number][] = [[-95, -22], [-165, 38], [-140, -105]]
const PLANT: [number, number] = [185, -75]
const FARM: [number, number] = [150, 215]
const POWER_Z = -34
const FLAT = 280            // the land is level this far out, so nothing near has to follow a slope
const EDGE = 1150           // where the land ends
const LAND = 2400           // the side of the square that the picture of the land covers
const FIELD_X = [-1200, -930, -660, -380, -140, 110, 430, 700, 960, 1200]
const FIELD_Z = [-1200, -940, -700, -450, -230, 10, 250, 520, 790, 1050, 1200]

type Ctx = CanvasRenderingContext2D
type Noise = (x: number, y: number, period?: number) => number
const TAU = Math.PI * 2
const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x))
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** Random numbers that come out the same every time, so the place looks the same on every visit. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Smooth noise between 0 and 1. With a `period` it repeats, for pictures that are laid side by side. */
function makeNoise(seed: number): Noise {
  const r = rng(seed), v = new Float32Array(65536)
  for (let i = 0; i < v.length; i++) v[i] = r()
  return (x, y, period = 256) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
    const x0 = ((xi % period) + period) % period, x1 = (x0 + 1) % period
    const y0 = ((yi % period) + period) % period, y1 = (y0 + 1) % period
    const a = v[((y0 & 255) << 8) | (x0 & 255)], b = v[((y0 & 255) << 8) | (x1 & 255)]
    const c = v[((y1 & 255) << 8) | (x0 & 255)], d = v[((y1 & 255) << 8) | (x1 & 255)]
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
  }
}

/** Noise laid over itself at finer and finer sizes: clouds, stains, the mottle of a field. */
function fbm(n: Noise, x: number, y: number, octaves = 4, period = 256) {
  let sum = 0, amp = 0.5, total = 0
  for (let o = 0; o < octaves; o++) { sum += n(x, y, period) * amp; total += amp; x *= 2; y *= 2; period *= 2; amp *= 0.5 }
  return sum / total
}

function canvas(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  return [c, c.getContext('2d', { willReadFrequently: true })!]
}

/** Paints a picture one dot at a time. */
function pixels(g: Ctx, w: number, h: number, paint: (x: number, y: number, out: Uint8ClampedArray, i: number) => void) {
  const img = g.createImageData(w, h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) paint(x, y, img.data, (y * w + x) * 4)
  g.putImageData(img, 0, 0)
}

/** Draws something that may hang over the edge of a repeating picture, so that it comes back in on the other side. */
function wrapped(size: number, x: number, y: number, margin: number, draw: (x: number, y: number) => void) {
  for (const dx of x < margin ? [0, size] : x > size - margin ? [0, -size] : [0])
    for (const dy of y < margin ? [0, size] : y > size - margin ? [0, -size] : [0]) draw(x + dx, y + dy)
}

/**
 * A picture with see-through parts, from a canvas. A canvas forgets the colour of a dot that is
 * fully see-through, and the edges then blur towards black; here those dots get `fill` instead.
 */
function cutout(c: HTMLCanvasElement, fill: [number, number, number]) {
  const w = c.width, h = c.height, src = c.getContext('2d')!.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, o = ((h - 1 - y) * w + x) * 4, solid = src[i + 3] > 24
    for (let k = 0; k < 3; k++) out[o + k] = solid ? src[i + k] : fill[k]
    out[o + 3] = src[i + 3]
  }
  return dataTexture(out, w, h)
}
function dataTexture(data: Uint8Array, w: number, h: number, colour = true) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat)
  if (colour) t.colorSpace = THREE.SRGBColorSpace
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}
/** A picture as plain numbers, one dot at a time. */
function raster(w: number, h: number, paint: (x: number, y: number, out: Uint8Array, i: number) => void) {
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) paint(x, y, out, (y * w + x) * 4)
  return out
}
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)))

// ── pictures ──

/** Grass, as light and dark around a middle grey: the land's own picture gives the colour. One tile is 5 m. */
function paintGrass(n: Noise, r: () => number) {
  const S = 512, [c, g] = canvas(S, S)
  pixels(g, S, S, (x, y, out, i) => {
    const a = fbm(n, x / S * 8, y / S * 8, 4, 8), b = fbm(n, x / S * 16 + 40, y / S * 16 + 40, 3, 16)
    const v = 178 + (a - 0.5) * 80 + (r() - 0.5) * 26
    out[i] = v + (b - 0.5) * 34; out[i + 1] = v + (b - 0.5) * 8; out[i + 2] = v - (b - 0.5) * 44; out[i + 3] = 255
  })
  for (let k = 0; k < 11000; k++) {
    const x = r() * S, y = r() * S, len = 4 + r() * 11, ang = -Math.PI / 2 + (r() - 0.5) * 1.7
    g.strokeStyle = r() < 0.5 ? `rgba(250,244,206,${0.22 + r() * 0.36})` : `rgba(62,76,40,${0.22 + r() * 0.36})`
    g.lineWidth = 0.8 + r() * 0.9
    wrapped(S, x, y, 16, (px, py) => { g.beginPath(); g.moveTo(px, py); g.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len); g.stroke() })
  }
  // how bright it is on the whole, so that laying it over the land leaves the land's colour as it was
  const data = g.getImageData(0, 0, S, S).data, sum = [0, 0, 0]
  for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += Math.pow(data[i + k] / 255, 2.2)
  const gain = new THREE.Vector3(...sum.map(s => 1 / (s / (S * S))))
  return { canvas: c, gain }
}

/** Crushed gravel. One tile is 2.4 m. */
function paintGravel(n: Noise, r: () => number) {
  const S = 512, [c, g] = canvas(S, S)
  pixels(g, S, S, (x, y, out, i) => {
    const v = 146 + (fbm(n, x / S * 8 + 9, y / S * 8 + 9, 4, 8) - 0.5) * 40 + (r() - 0.5) * 28
    out[i] = v + 7; out[i + 1] = v + 2; out[i + 2] = v - 9; out[i + 3] = 255
  })
  for (let k = 0; k < 7500; k++) {
    const x = r() * S, y = r() * S, rad = 1 + r() * r() * 4.4, flat = 0.55 + r() * 0.4, turn = r() * Math.PI, tone = 112 + r() * 104
    wrapped(S, x, y, 8, (px, py) => {
      g.fillStyle = 'rgba(38,34,28,0.5)'
      g.beginPath(); g.ellipse(px + 0.9, py + 1.1, rad, rad * flat, turn, 0, TAU); g.fill()
      g.fillStyle = `rgb(${tone + 9},${tone + 3},${tone - 10})`
      g.beginPath(); g.ellipse(px, py, rad, rad * flat, turn, 0, TAU); g.fill()
    })
  }
  return c
}

/** The gravel road: two worn tracks, grass creeping in at the sides. Its edges are cut out. One tile is 6 m long. */
function paintRoad(n: Noise, r: () => number) {
  const S = 256
  return dataTexture(raster(S, S, (x, y, out, i) => {
    const u = x / S, wobble = (fbm(n, 3.3, y / S * 8, 3, 8) - 0.5) * 0.09, wobble2 = (fbm(n, 9.1, y / S * 8, 3, 8) - 0.5) * 0.09
    const inside = smooth(0.07 + wobble, 0.13 + wobble, u) * (1 - smooth(0.87 + wobble2, 0.93 + wobble2, u))
    const track = Math.max(1 - smooth(0.05, 0.13, Math.abs(u - 0.33)), 1 - smooth(0.05, 0.13, Math.abs(u - 0.67)))
    const v = 150 + (fbm(n, x / S * 16, y / S * 16, 3, 16) - 0.5) * 40 + (r() - 0.5) * 44 - track * 16
    out[i] = byte(v + 8); out[i + 1] = byte(v + 3); out[i + 2] = byte(v - 9); out[i + 3] = byte(inside * 255)
  }), S, S)
}

/**
 * Two things about the lease's gravel in one picture. Green: where it ends, a ragged edge.
 * Red: how the years have marked it, with 128 for untouched: darker where trucks drive from the
 * gate to the building and turn, paler where dust settles.
 */
function paintPadWear(n: Noise, w: number, d: number, tracks: [number, number][]) {
  const S = 512, R = 3
  /** How far a point is from the line the trucks drive. */
  const fromTracks = (px: number, pz: number) => {
    let best = Infinity
    for (let k = 1; k < tracks.length; k++) {
      const [ax, az] = tracks[k - 1], [bx, bz] = tracks[k], dx = bx - ax, dz = bz - az
      const t = clamp(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz))
      best = Math.min(best, Math.hypot(px - ax - dx * t, pz - az - dz * t))
    }
    return best
  }
  return dataTexture(raster(S, S, (x, y, out, i) => {
    // the first row of these numbers lies along the side with the gate
    const px = x / (S - 1) * w, pz = (1 - y / (S - 1)) * d
    const qx = Math.abs(px - w / 2) - (w / 2 - R), qz = Math.abs(pz - d / 2) - (d / 2 - R)
    const inside = R - (Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0))
    const wheel = 1 - smooth(0.12, 0.42, Math.abs(fromTracks(px, pz) - 0.85))
    const worn = 1 + (fbm(n, px / 5 + 20, pz / 5 + 20, 4) - 0.5) * 0.34 - wheel * 0.13 - (1 - smooth(0, 3.5, inside)) * 0.12
    out[i] = byte(worn * 128)
    out[i + 1] = byte(smooth(0.2, 1.1, inside + (fbm(n, px / 2.4 + 50, pz / 2.4 + 50, 4) - 0.5) * 2.2) * 255)
    out[i + 3] = 255
  }), S, S, false)
}

/** The concrete under the skid: saw cuts, a worn yellow line round the edge, a few stains. */
function paintSlab(n: Noise, r: () => number, w: number, d: number, stains: [number, number][]) {
  const K = 120, W = Math.round(w * K), H = Math.round(d * K), [c, g] = canvas(W, H)
  pixels(g, W, H, (x, y, out, i) => {
    const v = 172 + (fbm(n, x / 110 + 70, y / 110 + 70, 4) - 0.5) * 44 + (r() - 0.5) * 16
    out[i] = v + 3; out[i + 1] = v; out[i + 2] = v - 7; out[i + 3] = 255
  })
  // grime gathers along the edges
  for (const [x0, y0, x1, y1] of [[0, 0, 0, 0.3 * K], [0, H, 0, H - 0.3 * K], [0, 0, 0.3 * K, 0], [W, 0, W - 0.3 * K, 0]]) {
    const grad = g.createLinearGradient(x0, y0, x1, y1)
    grad.addColorStop(0, 'rgba(74,64,50,0.32)'); grad.addColorStop(1, 'rgba(74,64,50,0)')
    g.fillStyle = grad; g.fillRect(0, 0, W, H)
  }
  for (const [x, z] of stains) for (let k = 0; k < 5; k++) {
    const cx = x * K + (r() - 0.5) * 0.7 * K, cy = z * K + (r() - 0.5) * 0.5 * K, rad = (0.18 + r() * 0.42) * K
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, rad)
    grad.addColorStop(0, 'rgba(46,38,30,0.34)'); grad.addColorStop(0.6, 'rgba(46,38,30,0.16)'); grad.addColorStop(1, 'rgba(46,38,30,0)')
    g.fillStyle = grad; g.fillRect(cx - rad, cy - rad, rad * 2, rad * 2)
  }
  g.strokeStyle = 'rgba(226,180,34,0.85)'; g.lineWidth = 0.09 * K
  g.strokeRect(0.2 * K, 0.2 * K, W - 0.4 * K, H - 0.4 * K)
  for (let k = 0; k < 1400; k++) {       // the paint has worn
    const side = Math.floor(r() * 4), t = r(), j = (r() - 0.5) * 0.1 * K
    const x = side < 2 ? 0.2 * K + t * (W - 0.4 * K) : side === 2 ? 0.2 * K + j : W - 0.2 * K + j
    const y = side < 2 ? (side === 0 ? 0.2 * K + j : H - 0.2 * K + j) : 0.2 * K + t * (H - 0.4 * K)
    g.fillStyle = `rgba(${170 + r() * 14},${168 + r() * 14},${160 + r() * 14},${0.5 + r() * 0.4})`
    g.fillRect(x, y, 2 + r() * 7, 2 + r() * 5)
  }
  g.lineWidth = 2.4
  for (const [x0, y0, x1, y1] of [[W / 3, 0, W / 3, H], [W * 2 / 3, 0, W * 2 / 3, H], [0, H / 2, W, H / 2]]) {
    g.strokeStyle = 'rgba(58,54,48,0.75)'; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke()
    g.strokeStyle = 'rgba(226,224,216,0.3)'; g.beginPath(); g.moveTo(x0 + 2, y0 + 2); g.lineTo(x1 + 2, y1 + 2); g.stroke()
  }
  g.lineWidth = 1
  for (let k = 0; k < 4; k++) {          // hairline cracks
    let x = r() * W, y = r() * H, ang = r() * TAU
    g.strokeStyle = 'rgba(52,48,44,0.4)'; g.beginPath(); g.moveTo(x, y)
    for (let s = 0; s < 50; s++) { ang += (r() - 0.5) * 0.9; x += Math.cos(ang) * 7; y += Math.sin(ang) * 7; g.lineTo(x, y) }
    g.stroke()
  }
  return c
}

/** Chain-link wire, see-through between the wires. One tile is one opening of the mesh. */
function paintChainLink() {
  const S = 64, [c, g] = canvas(S, S)
  g.strokeStyle = '#c9ced3'; g.lineWidth = 6; g.lineCap = 'square'
  for (const [x0, y0, x1, y1] of [[-8, -8, 72, 72], [-8, 72, 72, -8]]) { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke() }
  const t = cutout(c, [201, 206, 211])
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

/** Ribbed sheet metal for the walls of the building. */
function paintSiding() {
  const [c, g] = canvas(64, 16)
  for (let x = 0; x < 64; x++) { const v = 222 + Math.cos(x / 16 * TAU) * 22; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, 0, 1, 16) }
  return c
}

function paintSign() {
  const [c, g] = canvas(512, 320)
  g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, 512, 320)
  g.fillStyle = '#c62828'; g.fillRect(0, 0, 512, 88)
  g.textAlign = 'center'; g.textBaseline = 'middle'
  g.fillStyle = '#fff'; g.font = '800 56px system-ui, sans-serif'; g.fillText('DANGER', 256, 47)
  g.fillStyle = '#1b1f24'; g.font = '800 46px system-ui, sans-serif'; g.fillText('PUMP STATION', 256, 140)
  g.font = '600 30px system-ui, sans-serif'; g.fillText('Pressurized equipment', 256, 200)
  g.fillText('Authorized personnel only', 256, 250)
  g.strokeStyle = '#1b1f24'; g.lineWidth = 6; g.strokeRect(3, 3, 506, 314)
  return c
}

/** A soft round glow, for a lamp seen at dusk. */
function paintGlow() {
  const [c, g] = canvas(128, 128), grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.18, 'rgba(255,255,255,0.55)'); grad.addColorStop(0.5, 'rgba(255,255,255,0.12)'); grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128)
  return c
}

/** A tuft of grass: blades fanning up from the middle of the bottom edge. */
function paintTuft(r: () => number) {
  const S = 256, [c, g] = canvas(S, S)
  for (let k = 0; k < 90; k++) {
    const x0 = S / 2 + (r() - 0.5) * 120, lean = (r() - 0.5) * 170, top = 14 + r() * 170
    g.strokeStyle = r() < 0.6 ? `rgb(${176 + r() * 50},${168 + r() * 46},${104 + r() * 34})` : `rgb(${122 + r() * 34},${136 + r() * 34},${74 + r() * 22})`
    g.lineWidth = 2.2 + r() * 2.6; g.lineCap = 'round'
    g.beginPath(); g.moveTo(x0, S); g.quadraticCurveTo(x0 + lean * 0.2, S * 0.5, x0 + lean, top); g.stroke()
  }
  return cutout(c, [170, 164, 102])
}

/** Orange and white bands for the wind sock. */
function paintSock() {
  const [c, g] = canvas(8, 64)
  for (let k = 0; k < 5; k++) { g.fillStyle = k % 2 ? '#f4f1ea' : '#ee6a1c'; g.fillRect(0, k * 13, 8, 13) }
  return c
}

// ── the sky ──

interface Mood {
  sky: [number, string][]; horizon: string; land: string
  cloudLit: number[]; cloudShade: number[]; cloudFrom: number; stars: boolean
  glow: { wide: number; radius: number; stops: [number, string][] }[]
  sunDir: THREE.Vector3; sunColor: number; sunPower: number
  skyLight: number; groundLight: number; hemi: number; env: number
}
const DAY: Mood = {
  sky: [[0, '#2c68bd'], [0.5, '#5c98da'], [0.82, '#a7c9ec'], [0.97, '#d3dfe8'], [1, '#d3dfe8']], horizon: '#d3dfe8', land: '#7d7a55',
  cloudLit: [255, 255, 255], cloudShade: [170, 182, 200], cloudFrom: 0.52, stars: false,
  glow: [{ wide: 1, radius: 300, stops: [[0, 'rgba(255,250,235,0.9)'], [0.05, 'rgba(255,248,225,0.6)'], [0.3, 'rgba(255,244,214,0.16)'], [1, 'rgba(255,244,214,0)']] }],
  sunDir: new THREE.Vector3(-6, 9, 5).normalize(), sunColor: 0xfff0dc, sunPower: 2.5,
  skyLight: 0xcfe0ff, groundLight: 0x6a6048, hemi: 1.0, env: 0.9,
}
const DUSK: Mood = {
  sky: [[0, '#111a36'], [0.45, '#273763'], [0.76, '#7d6787'], [0.92, '#d2946f'], [1, '#b98c72']], horizon: '#b98c72', land: '#4b4235',
  cloudLit: [255, 168, 108], cloudShade: [72, 64, 98], cloudFrom: 0.5, stars: true,
  glow: [
    { wide: 2.6, radius: 330, stops: [[0, 'rgba(255,190,110,0.9)'], [0.35, 'rgba(255,150,80,0.42)'], [1, 'rgba(255,130,70,0)']] },
    { wide: 1, radius: 70, stops: [[0, 'rgba(255,246,214,1)'], [0.16, 'rgba(255,236,190,0.95)'], [0.3, 'rgba(255,200,130,0.5)'], [1, 'rgba(255,180,110,0)']] },
  ],
  sunDir: new THREE.Vector3(-9, 1.7, -5).normalize(), sunColor: 0xffa868, sunPower: 2.0,
  skyLight: 0xb4b8cc, groundLight: 0x5e5246, hemi: 1.1, env: 0.8,
}

/**
 * The whole sky as one picture, wrapped round the view: the top row is straight up, the middle
 * row is the horizon. Below the horizon comes haze and then the colour of the land, which is
 * what shiny metal reflects from below.
 */
function paintSky(m: Mood, n: Noise, r: () => number) {
  const W = 2048, H = 1024, [c, g] = canvas(W, H)
  const up = g.createLinearGradient(0, 0, 0, H / 2)
  for (const [at, colour] of m.sky) up.addColorStop(at, colour)
  g.fillStyle = up; g.fillRect(0, 0, W, H / 2)
  const down = g.createLinearGradient(0, H / 2, 0, H)
  down.addColorStop(0, m.horizon); down.addColorStop(0.1, m.horizon); down.addColorStop(0.3, m.land); down.addColorStop(1, m.land)
  g.fillStyle = down; g.fillRect(0, H / 2, W, H / 2)
  if (m.stars) for (let k = 0; k < 320; k++) {
    const y = r() * H * 0.36
    g.fillStyle = `rgba(255,255,255,${(1 - y / (H * 0.36)) * (0.3 + r() * 0.6)})`
    g.fillRect(r() * W, y, 1.6, 1.6)
  }
  // the sun and the light round it
  const sunAz = Math.atan2(m.sunDir.z, m.sunDir.x)
  const sx = (sunAz / TAU + 0.5) * W, sy = (0.5 - Math.asin(m.sunDir.y) / Math.PI) * H
  g.save()
  g.beginPath(); g.rect(0, 0, W, H / 2); g.clip()
  g.globalCompositeOperation = 'screen'
  for (const dx of [-W, 0, W]) for (const { wide, radius, stops } of m.glow) {
    g.save(); g.translate(sx + dx, sy); g.scale(wide, 1)
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, radius)
    for (const [at, colour] of stops) grad.addColorStop(at, colour)
    g.fillStyle = grad; g.fillRect(-radius, -radius, radius * 2, radius * 2)
    g.restore()
  }
  g.restore()
  // clouds, from the horizon up to 60 degrees: flat and crowded far away, large overhead
  const CW = 1024, CH = 256, TOP = 60, [cc, cg] = canvas(CW, CH)
  const hz = [parseInt(m.horizon.slice(1, 3), 16), parseInt(m.horizon.slice(3, 5), 16), parseInt(m.horizon.slice(5, 7), 16)]
  pixels(cg, CW, CH, (x, y, out, i) => {
    const az = (x / CW - 0.5) * TAU, el = (1 - (y + 0.5) / CH) * TOP * Math.PI / 180
    const k = Math.cos(el) / (Math.sin(el) + 0.1) * 1.6
    const px = Math.cos(az) * k + 20, pz = Math.sin(az) * k + 20
    const d = fbm(n, px, pz, 5), d2 = fbm(n, px + Math.cos(sunAz) * 0.3, pz + Math.sin(sunAz) * 0.3, 5)
    const lit = clamp(0.55 + (d - d2) * 5 + (m.stars ? (Math.cos(az - sunAz) - 0.4) * 0.5 : 0))
    const haze = (1 - smooth(0, 0.45, el)) * 0.6
    for (let ch = 0; ch < 3; ch++) out[i + ch] = lerp(lerp(m.cloudShade[ch], m.cloudLit[ch], lit), hz[ch], haze)
    out[i + 3] = smooth(m.cloudFrom, m.cloudFrom + 0.16, d) * smooth(0.005, 0.06, el) * 240
  })
  g.drawImage(cc, 0, H / 2 - TOP / 180 * H, W, TOP / 180 * H)
  return c
}

// ── the land ──

/** How high the land is. Level round the station, rolling further out, low hills at the edge. */
function heightOf(n: Noise) {
  return (x: number, z: number) => {
    const r = Math.hypot(x, z)
    if (r <= FLAT) return 0
    const roll = (fbm(n, x / 260 + 7, z / 260 + 3, 3) - 0.5) * 2, far = fbm(n, x / 520 + 31, z / 520 + 9, 3)
    return smooth(FLAT, 520, r) * roll * 7 + smooth(560, 1050, r) * (6 + far * far * 95)
  }
}

interface Tree { x: number; z: number; h: number; spruce: boolean }

/** Where the trees stand: rows planted against the wind, and clumps round water and the farm. */
function plantTrees(r: () => number): Tree[] {
  const trees: Tree[] = []
  const free = (x: number, z: number) =>
    Math.hypot(x, z) > 95 && Math.hypot(x, z) < EDGE - 40 && Math.abs(z - ROAD.to) > 9 && !(Math.abs(x - ROAD.x) < 9 && z > 0 && z < ROAD.to) &&
    Math.abs(z - POWER_Z) > 7 && JACKS.every(([jx, jz]) => Math.hypot(x - jx, z - jz) > 26) && Math.hypot(x - PLANT[0], z - PLANT[1]) > 78
  const one = (x: number, z: number, spruce: boolean) => { if (free(x, z)) trees.push({ x, z, h: spruce ? 5 + r() * 9 : 5 + r() * 8, spruce }) }
  const row = (x0: number, z0: number, x1: number, z1: number, spruce: boolean) => {
    const count = Math.round(Math.hypot(x1 - x0, z1 - z0) / 5.5)
    for (let i = 0; i <= count; i++) if (r() > 0.12) one(lerp(x0, x1, i / count) + (r() - 0.5) * 5, lerp(z0, z1, i / count) + (r() - 0.5) * 7, r() < 0.85 ? spruce : !spruce)
  }
  const clump = (x: number, z: number, radius: number, count: number, spruceShare: number) => {
    for (let i = 0; i < count; i++) { const a = r() * TAU, d = Math.sqrt(r()) * radius; one(x + Math.cos(a) * d, z + Math.sin(a) * d, r() < spruceShare) }
  }
  row(-430, -196, -120, -190, true)
  row(70, -222, 330, -178, false)
  row(-330, 263, -40, 263, false)
  row(-372, -60, -372, 150, true)
  clump(FARM[0] - 22, FARM[1] - 14, 16, 16, 0.5); clump(FARM[0] + 26, FARM[1] + 4, 12, 9, 0.2)
  clump(78, -152, 34, 22, 0.2); clump(-250, 170, 28, 18, 0.3); clump(300, 70, 36, 26, 0.5); clump(40, -310, 50, 40, 0.6)
  for (let k = 0; k < 20; k++) { const a = r() * TAU, d = 330 + r() * 560; clump(Math.cos(a) * d, Math.sin(a) * d, 20 + r() * 50, 8 + Math.floor(r() * 34), r()) }
  return trees
}

/**
 * The land seen from above, as one picture 2,400 m on a side: pasture round the station, fields
 * of grain and canola beyond, the roads, the trails to the wells, a few ponds.
 */
function paintLand(n: Noise, r: () => number, size: number, trees: Tree[], facing: (at: [number, number]) => number) {
  const [c, g] = canvas(size, size), k = size / LAND
  const p = (m: number) => (m / LAND + 0.5) * size
  g.fillStyle = '#84804c'; g.fillRect(0, 0, size, size)
  // fields: everything outside the pasture the station stands in
  const crops = ['#c2ac62', '#c9b93a', '#7d9448', '#a49f58', '#77664f', '#b9a560', '#8c9a52', '#cdbb40']
  for (let i = 0; i < FIELD_X.length - 1; i++) for (let j = 0; j < FIELD_Z.length - 1; j++) {
    const x0 = FIELD_X[i], x1 = FIELD_X[i + 1], z0 = FIELD_Z[j], z1 = FIELD_Z[j + 1]
    if (Math.hypot(clamp(0, x0, x1), clamp(0, z0, z1)) < 235) continue
    g.fillStyle = crops[Math.floor(r() * crops.length)]
    g.fillRect(p(x0) + 2, p(z0) + 2, (x1 - x0) * k - 4, (z1 - z0) * k - 4)
    // the rows the seeder left
    g.save(); g.beginPath(); g.rect(p(x0) + 2, p(z0) + 2, (x1 - x0) * k - 4, (z1 - z0) * k - 4); g.clip()
    g.strokeStyle = r() < 0.5 ? 'rgba(255,250,210,0.1)' : 'rgba(60,50,30,0.1)'; g.lineWidth = 1.2
    const along = r() < 0.5
    for (let s = 0; s < (along ? z1 - z0 : x1 - x0) * k; s += 4) {
      g.beginPath()
      if (along) { g.moveTo(p(x0), p(z0) + s); g.lineTo(p(x1), p(z0) + s) } else { g.moveTo(p(x0) + s, p(z0)); g.lineTo(p(x0) + s, p(z1)) }
      g.stroke()
    }
    g.restore()
  }
  // ponds, with reeds round them
  for (const [x, z, a, b, turn] of [[78, -152, 30, 14, 0.3], [-250, 170, 22, 12, -0.4], [330, -262, 44, 19, 0.1], [-560, -330, 60, 26, 0.5], [520, 380, 50, 30, -0.2]]) {
    g.fillStyle = '#5c6b38'; g.beginPath(); g.ellipse(p(x), p(z), (a + 5) * k, (b + 5) * k, turn, 0, TAU); g.fill()
    g.fillStyle = '#7d93ab'; g.beginPath(); g.ellipse(p(x), p(z), a * k, b * k, turn, 0, TAU); g.fill()
  }
  // where pipe lies under the grass, it grows back a little paler
  g.strokeStyle = 'rgba(196,186,132,0.3)'; g.lineWidth = 7 * k; g.lineCap = 'round'
  for (const [x, z] of JACKS) { g.beginPath(); g.moveTo(p(PAD.x0), p(0)); g.lineTo(p(-60), p(0)); g.lineTo(p(x), p(z)); g.stroke() }
  g.beginPath(); g.moveTo(p(PAD.x1), p(0)); g.lineTo(p(70), p(0)); g.lineTo(p(PLANT[0]), p(PLANT[1])); g.stroke()
  // gravel: the roads, the trails to the wells, the yards
  const gravel = (points: [number, number][], width: number) => {
    for (const [colour, w] of [['rgba(104,112,60,0.55)', width + 5], ['#aba18a', width]] as [string, number][]) {
      g.strokeStyle = colour; g.lineWidth = w * k; g.lineCap = 'butt'; g.lineJoin = 'round'
      g.beginPath(); points.forEach(([x, z], i) => (i ? g.lineTo(p(x), p(z)) : g.moveTo(p(x), p(z)))); g.stroke()
    }
  }
  gravel([[-LAND, ROAD.to], [LAND, ROAD.to]], 7)
  gravel([[-380, -LAND], [-380, LAND]], 7); gravel([[430, -LAND], [430, LAND]], 7)
  gravel([[ROAD.x, PAD.z1 - 1], [ROAD.x, ROAD.to]], ROAD.width - 1)
  gravel([[ROAD.x, 120], [-165, 120], [JACKS[1][0], JACKS[1][1]]], 3.5)
  gravel([[-95, 120], [JACKS[0][0], JACKS[0][1]], [JACKS[2][0], JACKS[2][1]]], 3.5)
  gravel([[PLANT[0], PLANT[1]], [430, PLANT[1]]], 6)
  gravel([[FARM[0], ROAD.to], [FARM[0], FARM[1]]], 4)
  const yard = (at: [number, number], w: number, d: number, colour: string) => {
    g.save(); g.translate(p(at[0]), p(at[1])); g.rotate(-facing(at)); g.fillStyle = colour; g.fillRect(-w / 2 * k, -d / 2 * k, w * k, d * k); g.restore()
  }
  for (const j of JACKS) yard(j, 24, 15, '#a59c86')
  yard(PLANT, 112, 66, '#a39a85'); yard(FARM, 46, 40, '#958d70')
  // the shade under the trees
  g.fillStyle = 'rgba(44,56,30,0.4)'
  for (const t of trees) { g.beginPath(); g.ellipse(p(t.x + t.h * 0.2), p(t.z - t.h * 0.15), t.h * 0.42 * k, t.h * 0.34 * k, 0, 0, TAU); g.fill() }
  // patches of lighter and darker ground over all of it
  const [mc, mg] = canvas(256, 256)
  pixels(mg, 256, 256, (x, y, out, i) => {
    const a = fbm(n, x / 14 + 90, y / 14 + 90, 5), b = fbm(n, x / 30 + 11, y / 30 + 60, 3)
    out[i] = 222 + (a - 0.5) * 90 + (b - 0.5) * 30; out[i + 1] = 222 + (a - 0.5) * 90; out[i + 2] = 214 + (a - 0.5) * 90 - (b - 0.5) * 50; out[i + 3] = 255
  })
  g.globalCompositeOperation = 'multiply'; g.imageSmoothingQuality = 'high'
  g.drawImage(mc, 0, 0, size, size)
  g.globalCompositeOperation = 'source-over'
  return c
}

/** The land as a shape: rings round the station, close together near it and wide apart far away. */
function landGeometry(height: (x: number, z: number) => number) {
  const rings = [0, 14, 30, 50, 80, 120, 170, 225, FLAT, 330, 390, 460, 540, 630, 730, 840, 960, EDGE], SEG = 144
  const pos: number[] = [], uv: number[] = [], index: number[] = []
  for (const r of rings) for (let s = 0; s <= SEG; s++) {
    const a = s / SEG * TAU, x = Math.cos(a) * r, z = Math.sin(a) * r
    pos.push(x, height(x, z), z); uv.push(x / LAND + 0.5, 0.5 - z / LAND)
  }
  for (let i = 0; i < rings.length - 1; i++) for (let s = 0; s < SEG; s++) { const a = i * (SEG + 1) + s, b = a + SEG + 1; index.push(a, b + 1, b, a, a + 1, b + 1) }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setIndex(index)
  geo.computeVertexNormals()
  return geo
}

// ── the build ──

export function buildSite(scene: THREE.Scene, renderer: THREE.WebGLRenderer, opts: SiteOptions): Site {
  const rand = rng(20261211), noise = makeNoise(7)
  const textures: THREE.Texture[] = [], loose: { dispose(): void }[] = []
  const plain = !!opts.plain
  const aniso = plain ? 1 : renderer.capabilities.getMaxAnisotropy()
  const tex = (c: HTMLCanvasElement, repeat = false) => {
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = aniso
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping
    textures.push(t)
    return t
  }
  const std = (color: number, metalness = 0, roughness = 0.9, more: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, metalness, roughness, ...more })
  /** Adds something to the picture. Things near the station cast and take shadows; far things do not need to. */
  const put = <T extends THREE.Object3D>(o: T, parent: THREE.Object3D = scene, shadows = true): T => {
    if (shadows) o.traverse(m => { if ((m as THREE.Mesh).isMesh) { m.castShadow = true; m.receiveShadow = true } })
    parent.add(o)
    return o
  }
  const box = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); return b }
  const rod = (rTop: number, rBottom: number, h: number, m: THREE.Material, x = 0, y = 0, z = 0, sides = 12) => { const b = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, sides), m); b.position.set(x, y, z); return b }
  /** A bar from one point to another. */
  const UP = new THREE.Vector3(0, 1, 0)
  const lay = (bar: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3) => {
    bar.position.copy(a).add(b).multiplyScalar(0.5)
    bar.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize())
    bar.scale.y = a.distanceTo(b)
    return bar
  }
  const strut = (a: THREE.Vector3, b: THREE.Vector3, radius: number, m: THREE.Material) => lay(new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 1, 8), m), a, b)
  const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
  /** The turn that puts something side-on to the station, so that its shape reads from there. */
  const facing = ([x, z]: [number, number]) => Math.atan2(x, z)
  const glowTex = tex(paintGlow())
  const lamps: { sprite: THREE.Sprite; size: number }[] = []      // glows that come on at dusk
  const glow = (color: number, size: number, parent: THREE.Object3D, x: number, y: number, z: number, always = false) => {
    const m = new THREE.SpriteMaterial({ map: glowTex, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })
    loose.push(m)
    const sprite = new THREE.Sprite(m)
    sprite.position.set(x, y, z); sprite.scale.setScalar(size)
    parent.add(sprite)
    if (!always) lamps.push({ sprite, size })
    return sprite
  }
  const lit: { m: THREE.MeshStandardMaterial; color: number; power: number }[] = []   // surfaces that light up at dusk
  const lightUp = (color: number, power: number, base = 0x20252b) => { const m = std(base, 0, 0.4, { emissive: color, emissiveIntensity: 0 }); lit.push({ m, color, power }); return m }

  // ── light ──
  const hemi = new THREE.HemisphereLight(DAY.skyLight, DAY.groundLight, DAY.hemi)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight(DAY.sunColor, DAY.sunPower)
  sun.castShadow = true
  sun.shadow.mapSize.setScalar(plain ? 1024 : 2048)
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 130 })
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.02
  sun.target.position.set(0.5, 0, 0)
  scene.add(sun, sun.target)

  // ── the land ──
  const height = heightOf(noise)
  const trees = plantTrees(rand)
  const grass = paintGrass(noise, rand)
  const grassTex = tex(grass.canvas, true)
  const landSize = !plain && renderer.capabilities.maxTextureSize >= 4096 ? 2048 : 1024
  const landMat = std(0xffffff, 0, 1, { map: tex(paintLand(noise, rand, landSize, trees, facing)) })
  // Close up, the blades of grass are laid over the land's colour, at two sizes so that the eye finds no repeat.
  landMat.onBeforeCompile = shader => {
    shader.uniforms.grassMap = { value: grassTex }
    shader.uniforms.grassGain = { value: grass.gain }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vSiteXZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSiteXZ = position.xz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D grassMap;\nuniform vec3 grassGain;\nvarying vec2 vSiteXZ;')
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= texture2D( grassMap, vSiteXZ * 0.2 ).rgb * grassGain * mix( vec3( 1.0 ), texture2D( grassMap, vSiteXZ * 0.023 + 0.37 ).rgb * grassGain, 0.7 );')
  }
  const land = new THREE.Mesh(landGeometry(height), landMat)
  land.receiveShadow = true
  scene.add(land)

  // tufts of grass that stand up from it, thick round the lease and thinning out
  if (!plain) {
    // two cards standing crosswise, each drawn from both sides
    const quads = [0, Math.PI, Math.PI / 2, -Math.PI / 2].map(turn => { const q = new THREE.PlaneGeometry(0.62, 0.4); q.translate(0, 0.19, 0); q.rotateY(turn); return q })
    const geo = new THREE.BufferGeometry()
    const join = (name: string, size: number) => new THREE.Float32BufferAttribute(quads.flatMap(q => [...q.getAttribute(name).array]), size)
    geo.setAttribute('position', join('position', 3)); geo.setAttribute('uv', join('uv', 2))
    // lit like the ground they grow from, whichever way a blade happens to face
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(16).fill([0, 1, 0]).flat(), 3))
    geo.setIndex(quads.flatMap((q, k) => Array.from(q.getIndex()!.array, i => i + k * 4)))
    quads.forEach(q => q.dispose())
    const places: number[][] = []
    while (places.length < 5200) {
      const x = (rand() - 0.5) * 150, z = (rand() - 0.5) * 150
      const out = Math.max(PAD.x0 - x, x - PAD.x1, PAD.z0 - z, z - PAD.z1)      // how far outside the gravel
      if (out < 0.4 || rand() > 1 - smooth(3, 50, out) * 0.95) continue
      if (Math.abs(x - ROAD.x) < ROAD.width / 2 - 0.2 && z > 0) continue
      places.push([x, z])
    }
    const tuftTex = paintTuft(rand)
    tuftTex.anisotropy = aniso; textures.push(tuftTex)
    const tufts = new THREE.InstancedMesh(geo, std(0xffffff, 0, 1, { map: tuftTex, alphaTest: 0.4, alphaToCoverage: true }), places.length)
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), colour = new THREE.Color()
    places.forEach(([x, z], i) => {
      const s = 0.55 + rand() * rand() * 1.2
      tufts.setMatrixAt(i, m4.compose(v3(x, 0, z), q.setFromAxisAngle(UP, rand() * TAU), v3(s, s * (0.7 + rand() * 0.7), s)))
      const tone = 0.5 + rand() * 0.2
      tufts.setColorAt(i, colour.setRGB(tone, tone * (0.97 + rand() * 0.07), tone * (0.82 + rand() * 0.18), THREE.SRGBColorSpace))
    })
    tufts.receiveShadow = true
    scene.add(tufts)
  }

  // trees
  {
    const spruce = new THREE.ConeGeometry(0.3, 1, 7); spruce.translate(0, 0.5, 0)
    const leafy = new THREE.IcosahedronGeometry(0.5, 1); leafy.translate(0, 0.56, 0)
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), colour = new THREE.Color()
    for (const kind of [true, false]) {
      const mine = trees.filter(t => t.spruce === kind)
      const mesh = new THREE.InstancedMesh(kind ? spruce : leafy, std(0xffffff, 0, 1, { flatShading: true }), mine.length)
      mine.forEach((t, i) => {
        const wide = kind ? t.h * (0.58 + rand() * 0.3) : t.h * (0.5 + rand() * 0.25)
        mesh.setMatrixAt(i, m4.compose(v3(t.x, height(t.x, t.z) - 0.6, t.z), q.setFromAxisAngle(UP, rand() * TAU), v3(wide, t.h, wide)))
        const dim = 0.8 + rand() * 0.35
        if (kind) colour.setRGB((36 + rand() * 12) * dim / 255, (62 + rand() * 14) * dim / 255, (40 + rand() * 10) * dim / 255, THREE.SRGBColorSpace)
        else colour.setRGB((84 + rand() * 22) * dim / 255, (106 + rand() * 20) * dim / 255, (48 + rand() * 14) * dim / 255, THREE.SRGBColorSpace)
        mesh.setColorAt(i, colour)
      })
      scene.add(mesh)
    }
  }

  // ── the lease: gravel, the concrete under the skid, the road in ──
  const gravelTex = tex(paintGravel(noise, rand), true)
  {
    const w = PAD.x1 - PAD.x0, d = PAD.z1 - PAD.z0
    const map = gravelTex.clone(); map.repeat.set(w / 2.4, d / 2.4); map.needsUpdate = true; textures.push(map)
    // where the trucks drive: in at the gate, along the fence past the skid, and a turn in front of the building
    const gx = (GATE.x0 + GATE.x1) / 2, hx = HOUSE.x, hz = HOUSE.z + HOUSE.d / 2
    const way: [number, number][] = [[gx, PAD.z1], [gx, 9.5], [0, 7.5], [-9, 6.5], [-12, 0.5], [hx - 1.2, hz + 4.6], [hx + 1.4, hz + 3.6], [hx + 3, hz + 5.2], [hx + 1, hz + 8], [-12, 0.5]]
    const wear = paintPadWear(noise, w, d, way.map(([x, z]) => [x - PAD.x0, z - PAD.z0]))
    textures.push(wear)
    const padMat = std(0xf2ede4, 0, 1, { map, bumpMap: map, bumpScale: 1.4, alphaMap: wear, alphaTest: 0.5, alphaToCoverage: true })
    padMat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= texture2D( alphaMap, vAlphaMapUv ).r * 1.9922;')
    }
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(w, d), padMat)
    pad.rotation.x = -Math.PI / 2
    pad.position.set((PAD.x0 + PAD.x1) / 2, 0.012, (PAD.z0 + PAD.z1) / 2)
    pad.receiveShadow = true
    scene.add(pad)

    const from = PAD.z1 - 2.5, len = ROAD.to - from, roadTex = paintRoad(noise, rand)
    roadTex.wrapS = roadTex.wrapT = THREE.RepeatWrapping; roadTex.anisotropy = aniso; roadTex.repeat.set(1, len / 6); textures.push(roadTex)
    const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD.width, len), std(0xffffff, 0, 1, { map: roadTex, alphaTest: 0.5, alphaToCoverage: true }))
    road.rotation.x = -Math.PI / 2
    road.position.set(ROAD.x, 0.02, from + len / 2)
    road.receiveShadow = true
    scene.add(road)
  }
  const concrete = std(0xb5b2aa, 0, 0.92)
  {
    const { x0, x1, halfWidth } = opts.slab, w = x1 - x0, d = halfWidth * 2
    const stains = (opts.stains ?? []).map(([x, z]) => [x - x0, z + halfWidth] as [number, number])
    const top = std(0xffffff, 0, 0.9, { map: tex(paintSlab(noise, rand, w, d, stains)) })
    const slab = new THREE.Mesh(new THREE.BoxGeometry(w, 0.2, d), [concrete, concrete, top, concrete, concrete, concrete])
    slab.position.set((x0 + x1) / 2, -0.07, 0)
    put(slab)
  }

  // where the lines come out of the ground and go back in: a collar, posts against a careless truck, a marker
  const yellow = std(0xe9b818, 0.1, 0.55), galv = std(0xaab2b8, 0.7, 0.45), darkSteel = std(0x4a525b, 0.5, 0.55)
  for (const x of [opts.inletX, opts.outletX]) {
    put(box(0.62, 0.12, 0.62, concrete, x, 0.06, 0))
    for (const [dx, dz] of [[-0.75, -0.75], [0.75, -0.75], [-0.75, 0.75], [0.75, 0.75]]) {
      put(rod(0.07, 0.07, 1.0, yellow, x + dx, 0.5, dz))
      put(new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 6), yellow)).position.set(x + dx, 1.0, dz)
    }
  }
  const white = std(0xf0efe9, 0, 0.7), orange = std(0xea6a1c, 0, 0.6)
  for (const [x, z] of [[-19, 0.8], [-42, 0.8], [-58, 0.8], [20, 0.8], [44, 0.8], [66, 0.8]]) {
    put(box(0.09, 1.25, 0.03, white, x, 0.62, z))
    put(box(0.1, 0.3, 0.04, orange, x, 1.1, z))
  }

  // ── the fence and its gate ──
  {
    const { x0, x1, z0, z1, h } = FENCE
    const corners: [number, number][] = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
    const wireTex = paintChainLink()
    wireTex.anisotropy = aniso; textures.push(wireTex)
    const wire = new THREE.MeshStandardMaterial({ map: wireTex, transparent: true, depthWrite: false, side: THREE.DoubleSide, metalness: 0.5, roughness: 0.55 })
    // with the eye right up against the fence, the wire would hide the station: it thins out there
    wire.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= smoothstep( 2.0, 9.0, length( vViewPosition ) );')
    }
    const posts: [number, number, boolean][] = []
    const barbed: number[] = []
    /** One straight run of fence: wire, a rail along the top, posts, and three strands of barbed wire leaning out. */
    const run = (ax: number, az: number, bx: number, bz: number, gate = false) => {
      const len = Math.hypot(bx - ax, bz - az), turn = Math.atan2(-(bz - az), bx - ax)
      const panel = new THREE.PlaneGeometry(len, h)
      const uv = panel.getAttribute('uv')
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * len / 0.06, uv.getY(i) * h / 0.06)
      const mesh = new THREE.Mesh(panel, wire)
      mesh.position.set((ax + bx) / 2, h / 2, (az + bz) / 2); mesh.rotation.y = turn; mesh.renderOrder = 1
      scene.add(mesh)
      put(strut(v3(ax, h, az), v3(bx, h, bz), gate ? 0.03 : 0.022, galv))
      if (gate) { put(strut(v3(ax, 0.12, az), v3(bx, 0.12, bz), 0.03, galv)); put(strut(v3(ax, 0.12, az), v3(bx, h, bz), 0.02, galv)); return }
      const count = Math.max(1, Math.round(len / 2.9))
      for (let i = 1; i < count; i++) posts.push([lerp(ax, bx, i / count), lerp(az, bz, i / count), false])
      // going round this way, outward is on the left
      const ox = (bz - az) / len, oz = -(bx - ax) / len
      for (let s = 1; s <= 3; s++) barbed.push(ax + ox * 0.06 * s, h + 0.1 * s, az + oz * 0.06 * s, bx + ox * 0.06 * s, h + 0.1 * s, bz + oz * 0.06 * s)
    }
    run(x0, z0, x1, z0); run(x1, z0, x1, z1)
    run(x1, z1, GATE.x1, z1); run(GATE.x0, z1, x0, z1); run(x0, z1, x0, z0)
    const mid = (GATE.x0 + GATE.x1) / 2
    run(GATE.x1, z1, mid, z1, true); run(mid, z1, GATE.x0, z1, true)
    for (const [x, z] of corners) posts.push([x, z, true])
    for (const x of [GATE.x0, GATE.x1]) posts.push([x, z1, true])
    put(rod(0.03, 0.03, h - 0.1, galv, mid - 0.03, h / 2 + 0.05, z1)); put(rod(0.03, 0.03, h - 0.1, galv, mid + 0.03, h / 2 + 0.05, z1))
    const post = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 8), galv, posts.length)
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion()
    posts.forEach(([x, z, stout], i) => post.setMatrixAt(i, m4.compose(v3(x, (h + (stout ? 0.35 : 0.1)) / 2, z), q, v3(stout ? 1.8 : 1, h + (stout ? 0.35 : 0.1), stout ? 1.8 : 1))))
    put(post)
    const strands = new THREE.BufferGeometry()
    strands.setAttribute('position', new THREE.Float32BufferAttribute(barbed, 3))
    const strandMat = new THREE.LineBasicMaterial({ color: 0x8a9198 })
    loose.push(strands, strandMat)
    scene.add(new THREE.LineSegments(strands, strandMat))
    // the sign on the gate, readable from the road
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.75), std(0xffffff, 0, 0.6, { map: tex(paintSign()) }))
    sign.position.set(mid + 1.5, 1.35, z1 + 0.04)
    scene.add(sign)
    const back = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.75), std(0xc9ccce, 0.3, 0.6))
    back.position.set(mid + 1.5, 1.35, z1 - 0.04); back.rotation.y = Math.PI
    scene.add(back)
  }

  // ── the control building: where the PLC lives ──
  const spots: THREE.SpotLight[] = []
  const doorLamp = new THREE.PointLight(0xffd2a0, 0, 9, 2)
  {
    const { x, z, w, d, h } = HOUSE, base = 0.14
    const house = new THREE.Group()
    house.position.set(x, 0, z)
    const siding = tex(paintSiding(), true); siding.repeat.set(15, 1)
    const wall = std(0xd9d3c3, 0.1, 0.7, { map: siding })
    house.add(box(w + 0.12, base, d + 0.12, darkSteel, 0, base / 2, 0))
    house.add(box(w, h, d, wall, 0, base + h / 2, 0))
    house.add(box(w + 0.36, 0.1, d + 0.36, std(0x4c5258, 0.3, 0.6), 0, base + h + 0.05, 0))
    // the door and a window, on the side that faces the skid
    const front = d / 2
    house.add(box(1.0, 2.1, 0.06, std(0x355063, 0.2, 0.6), 0.9, base + 1.05, front + 0.03))
    house.add(box(0.05, 0.14, 0.05, galv, 1.28, base + 1.05, front + 0.08))
    house.add(box(0.32, 0.42, 0.02, lightUp(0xffdca8, 1.3), 0.9, base + 1.55, front + 0.065))
    house.add(box(1.0, 0.7, 0.05, lightUp(0xffdca8, 1.5, 0x1d2a36), -1.1, base + 1.6, front + 0.03))
    house.add(box(1.12, 0.82, 0.03, std(0xeeeeea, 0, 0.6), -1.1, base + 1.6, front + 0.012))
    house.add(box(0.3, 0.1, 0.14, lightUp(0xffe2b8, 3, 0x9aa0a6), 0.9, base + 2.32, front + 0.08))
    doorLamp.position.set(0.9, base + 2.25, front + 0.5)
    house.add(doorLamp)
    glow(0xffd9a8, 1.5, house, 0.9, base + 2.3, front + 0.16)
    // cooling on one end, switchgear on the other
    house.add(box(0.36, 0.95, 0.85, std(0xc8c4b8, 0.2, 0.6), -w / 2 - 0.18, base + 1.2, 0.3))
    house.add(box(0.02, 0.7, 0.62, std(0x2c3136, 0.3, 0.7), -w / 2 - 0.37, base + 1.2, 0.3))
    for (const [dz, tall] of [[-0.6, 0.9], [0.25, 0.6]]) {
      house.add(box(0.2, tall, 0.5, std(0x8d959c, 0.5, 0.5), w / 2 + 0.1, base + 1.4, dz))
      house.add(rod(0.025, 0.025, 1.0, galv, w / 2 + 0.1, base + 0.5, dz))
    }
    put(house)
    // the tray that carries the cables to the skid
    const trayY = 0.55, tx = x + w / 2 + 0.25, tz = z + 0.2, endX = opts.slab.x0 + 0.5, endZ = -opts.slab.halfWidth + 0.15
    put(box(endX - tx + 0.3, 0.07, 0.3, galv, (tx + endX) / 2, trayY, tz))
    put(box(0.3, 0.07, endZ - tz, galv, endX, trayY, (tz + endZ) / 2))
    for (let px = tx + 0.4; px < endX; px += 1.6) put(box(0.06, trayY, 0.06, darkSteel, px, trayY / 2, tz))
    for (let pz = tz + 1.2; pz < endZ; pz += 1.6) put(box(0.06, trayY, 0.06, darkSteel, endX, trayY / 2, pz))
    // the radio mast that carries the readings to the plant
    const mx = x - w / 2 - 0.7, mz = z - d / 2 + 0.5, top = 9
    put(rod(0.04, 0.07, top, galv, mx, top / 2, mz))
    const yagi = new THREE.Group()
    yagi.add(strut(v3(-0.2, 0, 0), v3(1.3, 0, 0), 0.015, galv))
    for (let i = 0; i < 6; i++) yagi.add(strut(v3(i * 0.24, 0, -0.34 + i * 0.03), v3(i * 0.24, 0, 0.34 - i * 0.03), 0.008, galv))
    yagi.position.set(mx, top - 0.5, mz); yagi.rotation.y = Math.atan2(-PLANT[1] + mz, PLANT[0] - mx)
    put(yagi)

    // two masts with floodlights, dark by day
    const target = new THREE.Object3D()
    target.position.set((opts.slab.x0 + opts.slab.x1) / 2, 1, 0)
    scene.add(target)
    const lens = lightUp(0xf2f6ff, 4, 0xdfe4ea)
    for (const [px, pz] of [[FENCE.x1 - 2.2, FENCE.z1 - 1.8], [FENCE.x0 + 1.6, FENCE.z0 + 1.6]]) {
      put(rod(0.06, 0.1, 8, galv, px, 4, pz))
      // the arm lies across the line to the skid, a lamp at each end
      const tx = target.position.x - px, tz = target.position.z - pz, far = Math.hypot(tx, tz), ax = -tz / far, az = tx / far
      put(box(1.3, 0.07, 0.07, galv, px, 7.9, pz)).rotation.y = Math.atan2(-az, ax)
      for (const side of [-0.45, 0.45]) {
        const head = new THREE.Group()
        head.position.set(px + ax * side, 7.75, pz + az * side)
        head.add(box(0.4, 0.3, 0.12, darkSteel)); head.add(box(0.34, 0.24, 0.02, lens, 0, 0, 0.07))
        head.lookAt(target.position)
        put(head)
        glow(0xeaf1ff, 2.2, scene, head.position.x, head.position.y, head.position.z)
      }
      const spot = new THREE.SpotLight(0xe9f0ff, 0, 60, 0.62, 0.7, 2)
      spot.position.set(px, 7.75, pz); spot.target = target
      scene.add(spot); spots.push(spot)
    }
  }

  // the wind sock: on a site like this you look at it before you look at anything else
  const sock = new THREE.Group()
  {
    const px = FENCE.x1 - 1.0, pz = FENCE.z0 + 1.0
    put(rod(0.03, 0.045, 6, white, px, 3, pz))
    const cloth = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.1, 1.5, 14, 1, true), std(0xffffff, 0, 0.8, { map: tex(paintSock()), side: THREE.DoubleSide }))
    cloth.rotation.z = Math.PI / 2; cloth.position.x = 0.8
    sock.add(cloth); sock.position.set(px, 5.85, pz)
    put(sock)
  }

  // ── the power line that runs past, and the drop to the building ──
  {
    const xs: number[] = []
    for (let x = -540; x <= 540; x += 60) xs.push(x)
    const wood = std(0x5c4936, 0, 0.9)
    const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.15, 10, 7), wood, xs.length)
    const arm = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.12, 2.3), wood, xs.length)
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = v3(1, 1, 1), wires: number[] = []
    const topOf = (x: number) => height(x, POWER_Z) + 9.4
    xs.forEach((x, i) => {
      pole.setMatrixAt(i, m4.compose(v3(x, topOf(x) - 4.6, POWER_Z), q, one))
      arm.setMatrixAt(i, m4.compose(v3(x, topOf(x), POWER_Z), q, one))
      if (!i) return
      const from = xs[i - 1]
      for (const dz of [-1.0, 0, 1.0]) for (let s = 0; s < 10; s++) for (const t of [s / 10, (s + 1) / 10])
        wires.push(lerp(from, x, t), lerp(topOf(from), topOf(x), t) + 0.12 - 1.3 * (1 - (2 * t - 1) ** 2), POWER_Z + dz)
    })
    // the transformer, and the line down to the building
    put(rod(0.3, 0.3, 0.9, std(0x8a9096, 0.4, 0.5), 0.35, 7.6, POWER_Z))
    const dropTo = v3(HOUSE.x + 1.2, HOUSE.h + 1.3, HOUSE.z - HOUSE.d / 2)
    put(rod(0.03, 0.03, 1.4, galv, dropTo.x, HOUSE.h + 0.7, dropTo.z))
    for (let s = 0; s < 12; s++) for (const t of [s / 12, (s + 1) / 12]) wires.push(lerp(0.35, dropTo.x, t), lerp(7.4, dropTo.y, t) - 1.5 * (1 - (2 * t - 1) ** 2), lerp(POWER_Z, dropTo.z, t))
    scene.add(pole, arm)
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3))
    const wireMat = new THREE.LineBasicMaterial({ color: 0x2e2f31, transparent: true, opacity: 0.75 })
    loose.push(geo, wireMat)
    scene.add(new THREE.LineSegments(geo, wireMat))
  }

  // ── the wells: pump jacks that nod while oil is coming in ──
  interface Jack { beam: THREE.Group; cranks: THREE.Group; arms: THREE.Object3D[]; angle: number; speed: number }
  const jacks: Jack[] = []
  {
    const frame = std(0x3d5146, 0.3, 0.6), weight = std(0xd9a514, 0.2, 0.6), stone = std(0xa9a59b, 0, 0.9)
    const PIVOT = v3(0, 4.6, 0), SHAFT = v3(-3.0, 1.9, 0)
    const head = new THREE.Shape()
    head.moveTo(3.45, 0.85)
    for (let a = 0.21; a >= -0.29; a -= 0.05) head.lineTo(Math.cos(a) * 4.3, Math.sin(a) * 4.3)
    head.lineTo(3.5, -1.0)
    const headGeo = new THREE.ExtrudeGeometry(head, { depth: 0.36, bevelEnabled: false }); headGeo.translate(0, 0, -0.18)
    JACKS.forEach(([x, z], i) => {
      const jack = new THREE.Group()
      jack.position.set(x, 0, z); jack.rotation.y = facing([x, z]) + (i - 1) * 0.35
      jack.add(box(7.6, 0.25, 1.9, stone, -0.5, 0.125, 0))
      for (const sz of [-0.65, 0.65]) { jack.add(strut(v3(1.25, 0.25, sz), v3(0.08, PIVOT.y, sz * 0.4), 0.09, frame)); jack.add(strut(v3(-1.05, 0.25, sz), v3(-0.08, PIVOT.y, sz * 0.4), 0.09, frame)) }
      jack.add(box(1.4, 1.1, 0.95, frame, SHAFT.x, 1.45, 0)); jack.add(box(0.75, 0.55, 0.55, frame, -4.3, 0.55, 0)); jack.add(box(1.5, 0.85, 0.1, weight, -3.7, 1.1, 0.72))
      // the wellhead, and the rod that goes down the hole
      jack.add(rod(0.13, 0.13, 1.1, frame, 4.3, 0.55, 0)); jack.add(box(0.6, 0.16, 0.16, frame, 4.3, 0.8, 0)); jack.add(rod(0.025, 0.025, 3.4, galv, 4.3, 2.7, 0, 6))
      const beam = new THREE.Group()
      beam.position.copy(PIVOT)
      beam.add(box(7.0, 0.42, 0.3, frame, 0.4, 0.25, 0)); beam.add(new THREE.Mesh(headGeo, weight))
      jack.add(beam)
      const cranks = new THREE.Group()
      cranks.position.copy(SHAFT)
      for (const sz of [-0.62, 0.62]) { cranks.add(box(2.0, 0.3, 0.1, frame, 0.6, 0, sz)); const w = rod(0.78, 0.78, 0.16, weight, 1.25, 0, sz, 18); w.rotation.x = Math.PI / 2; cranks.add(w) }
      jack.add(cranks)
      const arms = [-0.62, 0.62].map(sz => { const a = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), frame); a.userData.z = sz; jack.add(a); return a })
      scene.add(jack)
      jacks.push({ beam, cranks, arms, angle: i * 2.1, speed: 0.62 + i * 0.07 })
    })
  }
  const nod = (j: Jack) => {
    j.cranks.rotation.z = j.angle
    const tilt = -Math.asin(0.95 * Math.sin(j.angle) / 3.0)
    j.beam.rotation.z = tilt
    for (const a of j.arms) {
      const z = a.userData.z as number
      lay(a, v3(-3.0 + 0.95 * Math.cos(j.angle), 1.9 + 0.95 * Math.sin(j.angle), z), v3(-3.0 * Math.cos(tilt) + 0.05 * Math.sin(tilt), 4.6 - 3.0 * Math.sin(tilt) - 0.05 * Math.cos(tilt), z))
    }
  }
  jacks.forEach(nod)

  // ── the plant the oil goes to, far off: tanks, a treater, a flare ──
  let flame!: THREE.Sprite
  {
    const plant = new THREE.Group()
    plant.position.set(PLANT[0], 0, PLANT[1]); plant.rotation.y = facing(PLANT)
    const tank = std(0xdcdcd5, 0.1, 0.6), tan = std(0xbcb097, 0.1, 0.7), roof = std(0x8f969c, 0.3, 0.6), steel = std(0x7d858d, 0.5, 0.5)
    for (const [x, z, r, h, m] of [[-26, 0, 5.6, 9.6, tank], [-13, 0, 5.6, 9.6, tank], [0, 0, 5.6, 9.6, tank], [-22, 14, 3.6, 7.2, tan], [-13, 14, 3.6, 7.2, tan]] as [number, number, number, number, THREE.Material][]) {
      plant.add(rod(r, r, h, m, x, h / 2, z, 28)); plant.add(rod(0.3, r + 0.08, 0.9, roof, x, h + 0.45, z, 28)); plant.add(rod(r + 0.03, r + 0.03, 0.5, roof, x, 0.25, z, 28))
    }
    const treater = rod(1.7, 1.7, 9.5, tan, 16, 2.8, 12, 20); treater.rotation.z = Math.PI / 2
    plant.add(treater); plant.add(rod(0.22, 0.22, 7, steel, 12.5, 7, 12)); plant.add(box(0.5, 1.2, 3, steel, 13, 0.6, 12)); plant.add(box(0.5, 1.2, 3, steel, 19, 0.6, 12))
    plant.add(box(15, 5, 9, tan, 30, 2.5, -6)); plant.add(box(15.5, 0.4, 9.5, roof, 30, 5.2, -6)); plant.add(box(7, 3.4, 5, tank, 34, 1.7, 9)); plant.add(box(7.4, 0.3, 5.4, roof, 34, 3.55, 9))
    plant.add(box(34, 0.5, 1.3, steel, 0, 4.2, 8))
    for (let x = -16; x <= 16; x += 8) plant.add(box(0.25, 4.2, 1.3, steel, x, 2.1, 8))
    plant.add(rod(0.3, 0.42, 30, steel, 48, 15, -22))
    for (const [x, z] of [[-30, -12], [8, -10], [40, 16]]) { plant.add(rod(0.08, 0.12, 13, steel, x, 6.5, z, 6)); glow(0xf3f6ff, 4.5, plant, x, 13, z) }
    flame = glow(0xff9a3c, 6, plant, 48, 31.2, -22, true)
    scene.add(plant)
  }

  // ── a farm by the range road: house, barn, grain bins ──
  {
    const farm = new THREE.Group()
    farm.position.set(FARM[0], 0, FARM[1]); farm.rotation.y = facing(FARM)
    const gable = (w: number, h: number, len: number, m: THREE.Material, x: number, y: number, z: number) => {
      const tri = new THREE.Shape(); tri.moveTo(-w / 2, 0); tri.lineTo(w / 2, 0); tri.lineTo(0, h); tri.closePath()
      const geo = new THREE.ExtrudeGeometry(tri, { depth: len, bevelEnabled: false }); geo.translate(0, 0, -len / 2)
      const mesh = new THREE.Mesh(geo, m); mesh.position.set(x, y, z); mesh.rotation.y = Math.PI / 2
      return mesh
    }
    const shingle = std(0x4f4f55, 0, 0.8), tin = std(0xc6ccd0, 0.7, 0.4)
    farm.add(box(10, 3.2, 7.5, std(0xe6e0cf, 0, 0.8), -10, 1.6, 0)); farm.add(gable(7.9, 2.4, 10.4, shingle, -10, 3.2, 0))
    farm.add(box(13, 5.2, 9, std(0x8e3b2e, 0, 0.85), 8, 2.6, -6)); farm.add(gable(9.4, 3.4, 13.4, std(0x8b9197, 0.4, 0.5), 8, 5.2, -6))
    for (const x of [2, 8.5, 15]) { farm.add(rod(2.7, 2.7, 5.6, tin, x, 2.8, 9, 20)); farm.add(rod(0.2, 2.85, 1.5, tin, x, 6.35, 9, 20)) }
    glow(0xffd9a0, 2.4, farm, -10, 1.8, 3.9)
    scene.add(farm)
  }

  // ── the sky, and switching between day and dusk ──
  const pmrem = new THREE.PMREMGenerator(renderer)
  const skies = new Map<Mood, { sky: THREE.Texture; env: THREE.WebGLRenderTarget }>()
  const skyOf = (m: Mood) => {
    let s = skies.get(m)
    if (!s) {
      let picture = paintSky(m, noise, rng(5))
      if (plain) { const [small, g] = canvas(1024, 512); g.drawImage(picture, 0, 0, 1024, 512); picture = small }
      const sky = tex(picture)
      sky.mapping = THREE.EquirectangularReflectionMapping
      s = { sky, env: pmrem.fromEquirectangular(sky) }
      skies.set(m, s)
    }
    return s
  }
  let dusk = false
  const setDusk = (on: boolean) => {
    dusk = on
    const m = on ? DUSK : DAY, s = skyOf(m)
    scene.background = s.sky
    scene.environment = s.env.texture
    scene.environmentIntensity = m.env
    // far land fades into the haze at the horizon
    scene.fog = new THREE.Fog(m.horizon, 30, 1000)
    hemi.color.setHex(m.skyLight); hemi.groundColor.setHex(m.groundLight); hemi.intensity = m.hemi
    sun.color.setHex(m.sunColor); sun.intensity = m.sunPower
    sun.position.copy(sun.target.position).addScaledVector(m.sunDir, 65)
    // the lamps shine at dusk; in the plainer picture they only glow, and the sky gives a little more instead
    for (const spot of spots) { spot.intensity = on ? 600 : 0; spot.visible = on && !plain }
    doorLamp.intensity = on ? 9 : 0; doorLamp.visible = on && !plain
    if (on && plain) hemi.intensity = m.hemi * 1.25
    for (const l of lamps) l.sprite.visible = on
    for (const l of lit) l.m.emissiveIntensity = on ? l.power : 0
  }
  setDusk(false)

  return {
    sun,
    setDusk,
    update(now, dt, wells) {
      for (const j of jacks) { j.angle += j.speed * dt * clamp(wells, 0, 1.2); nod(j) }
      // the wind comes and goes
      const gust = Math.sin(now / 1700) * 0.5 + Math.sin(now / 613) * 0.3
      sock.rotation.y = -0.5 + gust * 0.22
      sock.rotation.z = -0.24 + Math.sin(now / 420) * 0.05 + gust * 0.07
      const flicker = 0.85 + Math.sin(now / 90) * 0.08 + Math.sin(now / 37) * 0.07
      flame.scale.setScalar((dusk ? 13 : 6) * flicker)
    },
    dispose() {
      scene.background = null; scene.environment = null
      for (const s of skies.values()) s.env.dispose()
      pmrem.dispose()
      for (const t of textures) t.dispose()
      for (const l of loose) l.dispose()
    },
  }
}
