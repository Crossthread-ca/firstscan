// The robot cell in 3D. Everything is drawn in code; nothing is loaded but the 3D library, and that
// only when this machine is opened. It shows what the model says and never moves anything by itself.

import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ARM, forward } from '../robot/arm'
import { CELL, type RobotModel } from './robot'

const D = Math.PI / 180, MM = 0.001
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
/** From the cell's millimetres (Z up, Y away) to the picture's metres (Y up, Z towards the viewer). */
const at = (x: number, y: number, z: number) => V(x * MM, z * MM, -y * MM)

const TEAL = 0x18c7b0, AMBER = 0xffb020, RED = 0xff3b30, GREEN = 0x23d160

// ───────── textures ─────────
function canvas(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void, repeat = false): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  paint(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}
/** A small steady random source: the picture looks the same every time. */
const noise = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }

const mark = (g: CanvasRenderingContext2D, x: number, y: number, s: number, color: string) => {
  g.strokeStyle = color; g.lineWidth = s * 0.115; g.lineCap = g.lineJoin = 'round'
  g.beginPath(); g.moveTo(x, y + s * 0.7); g.lineTo(x + s * 0.3, y + s * 0.7); g.lineTo(x + s * 0.3, y + s * 0.25); g.lineTo(x + s * 0.62, y + s * 0.25); g.lineTo(x + s * 0.62, y + s * 0.7); g.lineTo(x + s * 0.92, y + s * 0.7); g.stroke()
}
function kraft(g: CanvasRenderingContext2D, w: number, h: number, seed: number) {
  const r = noise(seed)
  g.fillStyle = '#c79a66'; g.fillRect(0, 0, w, h)
  for (let i = 0; i < 1500; i++) { g.fillStyle = r() > 0.5 ? 'rgba(255,236,205,.07)' : 'rgba(92,58,24,.06)'; g.fillRect(r() * w, r() * h, 2 + r() * 22, 1) }
  g.fillStyle = 'rgba(90,55,20,.05)'
  for (let x = 0; x < w; x += 7) g.fillRect(x, 0, 2, h)
}
const cartonTop = () => canvas(512, 340, g => {
  kraft(g, 512, 340, 11)
  g.fillStyle = 'rgba(70,42,14,.5)'; g.fillRect(0, 169, 512, 2)
  g.fillStyle = '#e4d3b4'; g.fillRect(0, 148, 512, 44)
  g.fillStyle = 'rgba(255,255,255,.35)'; g.fillRect(0, 150, 512, 4)
  g.fillStyle = '#f7f5f0'; g.fillRect(352, 26, 126, 92)
  g.fillStyle = '#20242b'
  const r = noise(5)
  for (let x = 362; x < 468;) { const w = 1 + Math.floor(r() * 4); g.fillRect(x, 36, w, 42); x += w + 2 + Math.floor(r() * 3) }
  g.fillRect(362, 88, 74, 5); g.fillRect(362, 99, 48, 5)
})
const cartonSide = (long: boolean) => canvas(long ? 512 : 340, 282, g => {
  const w = long ? 512 : 340
  kraft(g, w, 282, long ? 23 : 31)
  g.fillStyle = '#e4d3b4'
  if (!long) g.fillRect(w / 2 - 22, 0, 44, 66)
  const ink = '#2a2f37'
  if (long) { mark(g, 40, 92, 104, '#1f7f74'); g.fillStyle = ink; g.font = '800 58px "Manrope Variable", system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText('FirstScan', 160, 144) }
  else mark(g, w / 2 - 50, 100, 104, '#1f7f74')
  // this way up
  g.strokeStyle = ink; g.lineWidth = 6; g.lineCap = 'round'
  for (const x of [w - 66, w - 36]) { g.beginPath(); g.moveTo(x, 258); g.lineTo(x, 218); g.moveTo(x - 9, 229); g.lineTo(x, 218); g.lineTo(x + 9, 229); g.stroke() }
})
const wood = (seed: number) => canvas(256, 64, g => {
  const r = noise(seed)
  g.fillStyle = '#d2ac7a'; g.fillRect(0, 0, 256, 64)
  for (let i = 0; i < 46; i++) { g.strokeStyle = `rgba(${120 + r() * 40},${80 + r() * 20},38,${0.08 + r() * 0.16})`; g.lineWidth = 0.6 + r() * 1.8; const y = r() * 64; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(80, y + (r() - 0.5) * 8, 170, y + (r() - 0.5) * 8, 256, y + (r() - 0.5) * 4); g.stroke() }
  if (r() > 0.4) { const x = 40 + r() * 170, y = 18 + r() * 28; g.fillStyle = 'rgba(105,62,26,.55)'; g.beginPath(); g.ellipse(x, y, 5, 3.4, 0, 0, 7); g.fill() }
})
const beltTexture = () => canvas(128, 256, g => {
  g.fillStyle = '#2a2e34'; g.fillRect(0, 0, 128, 256)
  g.strokeStyle = 'rgba(255,255,255,.075)'; g.lineWidth = 5
  for (let i = -1; i < 3; i++) { g.beginPath(); g.moveTo(i * 64 + 6, 0); g.lineTo(i * 64 + 38, 128); g.lineTo(i * 64 + 6, 256); g.stroke() }
}, true)
const concrete = () => canvas(1024, 1024, g => {
  const r = noise(77)
  g.fillStyle = '#fff'; g.fillRect(0, 0, 1024, 1024)
  for (let i = 0; i < 90; i++) { const x = r() * 1024, y = r() * 1024, s = 60 + r() * 220; const gr = g.createRadialGradient(x, y, 0, x, y, s); const d = r() > 0.5 ? '0,0,0' : '255,255,255'; gr.addColorStop(0, `rgba(${d},.045)`); gr.addColorStop(1, `rgba(${d},0)`); g.fillStyle = gr; g.fillRect(x - s, y - s, 2 * s, 2 * s) }
  for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(0,0,0,${r() * 0.05})`; g.fillRect(r() * 1024, r() * 1024, 1.5, 1.5) }
}, true)
const hazard = () => canvas(128, 128, g => {
  g.fillStyle = '#f0b51d'; g.fillRect(0, 0, 128, 128)
  g.fillStyle = '#20242a'
  for (const x of [-128, 0, 128]) { g.beginPath(); g.moveTo(x, 128); g.lineTo(x + 64, 128); g.lineTo(x + 192, 0); g.lineTo(x + 128, 0); g.fill() }
}, true)
/** Light on a pane of clear plastic: a few slanted streaks. */
const sheen = () => canvas(256, 256, g => {
  const f = g.createLinearGradient(0, 0, 0, 256); f.addColorStop(0, 'rgba(255,255,255,.42)'); f.addColorStop(1, 'rgba(255,255,255,.16)')
  g.fillStyle = f; g.fillRect(0, 0, 256, 256)
  for (const [x, w, a] of [[60, 46, 0.34], [124, 12, 0.28], [214, 26, 0.16]]) { g.fillStyle = `rgba(255,255,255,${a})`; g.beginPath(); g.moveTo(x + 70, 0); g.lineTo(x + 70 + w, 0); g.lineTo(x - 70 + w, 256); g.lineTo(x - 70, 256); g.fill() }
})
const glow = () => canvas(64, 64, g => { const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, '#fff'); r.addColorStop(0.4, 'rgba(255,255,255,.45)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64) })

// ───────── shapes ─────────
/** The outline of a link: round at both ends, a little waisted in between. From 0,0 to 0,len. */
function linkShape(r0: number, r1: number, len: number, waist = 0): THREE.Shape {
  const a = Math.asin((r0 - r1) / len), s = new THREE.Shape(), c = Math.cos(a), n = Math.sin(a)
  s.moveTo(r0 * c, r0 * n)
  s.bezierCurveTo(r0 * c - waist, len * 0.33, r1 * c - waist, len * 0.67, r1 * c, len + r1 * n)
  s.absarc(0, len, r1, a, Math.PI - a, false)
  s.bezierCurveTo(-r1 * c + waist, len * 0.67, -r0 * c + waist, len * 0.33, -r0 * c, r0 * n)
  s.absarc(0, 0, r0, Math.PI - a, 2 * Math.PI + a, false)
  return s
}
/** A plate cut to an outline, with rounded edges, its middle at z = 0. */
function plate(shape: THREE.Shape, thick: number, bevel = 0.018): THREE.BufferGeometry {
  const b = Math.min(bevel, thick / 2 - 0.001)
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 5, curveSegments: 40 })
  g.translate(0, 0, -thick / 2 + b)
  return g
}
/** A turned part; the profile is [radius, height] from bottom to top. */
const turned = (profile: [number, number][], seg = 64) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg)
/** The same, along +X instead of up. */
const turnedX = (profile: [number, number][], seg = 48) => turned(profile, seg).rotateZ(-Math.PI / 2)
const disc = (r: number, w: number, bevel = 0.008, seg = 64) => turned([[0, -w / 2], [r - bevel, -w / 2], [r, -w / 2 + bevel], [r, w / 2 - bevel], [r - bevel, w / 2], [0, w / 2]], seg)
/** A disc that faces the viewer (its axis along Z). */
const cap = (r: number, w: number, bevel = 0.008, seg = 64) => disc(r, w, bevel, seg).rotateX(Math.PI / 2)
const rbox = (x: number, y: number, z: number, r = 0.01) => new RoundedBoxGeometry(x, y, z, 3, Math.min(r, x / 2.01, y / 2.01, z / 2.01))

/** Melt the parts of a node that never move against each other into one mesh per material: far less work per frame. */
function bake(node: THREE.Object3D, deep = false) {
  node.updateMatrixWorld(true)
  const inv = node.matrixWorld.clone().invert(), sets = new Map<string, THREE.Mesh[]>()
  const visit = (o: THREE.Object3D) => { for (const c of o.children) { const x = c as THREE.Mesh; if (x.isMesh && !Array.isArray(x.material)) { const k = `${x.material.uuid} ${x.castShadow} ${x.renderOrder}`; sets.set(k, [...(sets.get(k) ?? []), x]) } else if (deep) visit(c) } }
  visit(node)
  for (const set of sets.values()) {
    if (set.length < 2) continue
    const geos = set.map(x => { const g = x.geometry.index ? x.geometry.toNonIndexed() : x.geometry.clone(); for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n); return g.applyMatrix4(x.matrixWorld.clone().premultiply(inv)) })
    const one = new THREE.Mesh(mergeGeometries(geos), set[0].material)
    one.castShadow = set[0].castShadow; one.receiveShadow = set[0].receiveShadow; one.renderOrder = set[0].renderOrder
    for (const g of geos) g.dispose()
    for (const x of set) { x.removeFromParent(); x.geometry.dispose() }
    node.add(one)
  }
}

/** A cable that hangs between two moving points. */
class Hose {
  mesh: THREE.Mesh
  private pos: THREE.BufferAttribute; private nor: THREE.BufferAttribute
  private static N = 26; private static K = 9
  private p = V(0, 0, 0); private t = V(0, 0, 0); private n = V(0, 0, 0); private b = V(0, 0, 0); private up = V(0, 0, 1)
  constructor(private r: number, mat: THREE.Material) {
    const g = new THREE.BufferGeometry(), { N, K } = Hose
    this.pos = new THREE.BufferAttribute(new Float32Array((N + 1) * K * 3), 3); this.nor = new THREE.BufferAttribute(new Float32Array((N + 1) * K * 3), 3)
    const idx: number[] = []
    for (let i = 0; i < N; i++) for (let k = 0; k < K; k++) { const a = i * K + k, b = i * K + (k + 1) % K; idx.push(a, b, a + K, b, b + K, a + K) }
    g.setAttribute('position', this.pos); g.setAttribute('normal', this.nor); g.setIndex(idx)
    this.mesh = new THREE.Mesh(g, mat)
    this.mesh.castShadow = true; this.mesh.frustumCulled = false
  }
  /** From a, leaving along da, to b, arriving along db. */
  set(a: THREE.Vector3, da: THREE.Vector3, b: THREE.Vector3, db: THREE.Vector3) {
    const { N, K } = Hose
    for (let i = 0; i <= N; i++) {
      const s = i / N, s2 = s * s, s3 = s2 * s
      const h = [2 * s3 - 3 * s2 + 1, s3 - 2 * s2 + s, -2 * s3 + 3 * s2, s3 - s2], d = [6 * s2 - 6 * s, 3 * s2 - 4 * s + 1, -6 * s2 + 6 * s, 3 * s2 - 2 * s]
      this.p.set(0, 0, 0).addScaledVector(a, h[0]).addScaledVector(da, h[1]).addScaledVector(b, h[2]).addScaledVector(db, h[3])
      this.t.set(0, 0, 0).addScaledVector(a, d[0]).addScaledVector(da, d[1]).addScaledVector(b, d[2]).addScaledVector(db, d[3]).normalize()
      this.n.crossVectors(this.t, this.up).normalize(); this.b.crossVectors(this.t, this.n)
      for (let k = 0; k < K; k++) {
        const w = k / K * 2 * Math.PI, c = Math.cos(w), q = Math.sin(w), j = i * K + k
        const x = this.n.x * c + this.b.x * q, y = this.n.y * c + this.b.y * q, z = this.n.z * c + this.b.z * q
        this.nor.setXYZ(j, x, y, z); this.pos.setXYZ(j, this.p.x + x * this.r, this.p.y + y * this.r, this.p.z + z * this.r)
      }
    }
    this.pos.needsUpdate = this.nor.needsUpdate = true
  }
}

/** The way the gripper went, as a band of light that fades. Always as wide on the screen as it should be. */
class Trail {
  mesh: THREE.Mesh
  mat: THREE.ShaderMaterial
  private n = 0
  private pts: { p: THREE.Vector3; t: number }[] = []
  private static MAX = 260
  constructor() {
    const g = new THREE.BufferGeometry(), M = Trail.MAX
    for (const name of ['position', 'before', 'after']) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(M * 6), 3))
    g.setAttribute('info', new THREE.BufferAttribute(new Float32Array(M * 4), 2))
    const idx: number[] = []
    for (let i = 0; i < M - 1; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2)
    g.setIndex(idx)
    this.mat = new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color(TEAL) }, gain: { value: 1 }, size: { value: new THREE.Vector2(1, 1) }, width: { value: 0.017 }, fade: { value: 1 } },
      vertexShader: `attribute vec3 before; attribute vec3 after; attribute vec2 info; uniform vec2 size; uniform float width; varying vec2 vi;
        void main() { vi = info; vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vec4 a = projectionMatrix * modelViewMatrix * vec4(before, 1.0), b = projectionMatrix * modelViewMatrix * vec4(after, 1.0);
          vec2 d = (b.xy / b.w - a.xy / a.w) * size; float l = length(d); d = l > 1e-6 ? d / l : vec2(1.0, 0.0);
          float w = width * projectionMatrix[1][1] * (0.35 + 0.65 * info.y);
          c.xy += vec2(-d.y, d.x) * info.x * w / vec2(size.x / size.y, 1.0); gl_Position = c; }`,
      fragmentShader: `uniform vec3 color; uniform float gain; uniform float fade; varying vec2 vi;
        // at the trail's end the smoothing of edges reads a little past it, below 0: the root of that is no number, and the glow spreads it over the whole picture
        void main() { float e = 1.0 - abs(vi.x), left = clamp(vi.y, 0.0, 1.0); float core = smoothstep(0.0, 0.7, e); gl_FragColor = vec4(color * gain, core * mix(sqrt(left), left * left, fade)); }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    })
    this.mesh = new THREE.Mesh(g, this.mat)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 5
  }
  clear() { this.pts = []; this.write(0) }
  add(p: THREE.Vector3, t: number) {
    const last = this.pts[this.pts.length - 1]
    if (last && last.p.distanceTo(p) < 0.012) { this.write(t); return }
    this.pts.push({ p: p.clone(), t })
    if (this.pts.length > Trail.MAX) this.pts.shift()
    this.write(t)
  }
  private write(t: number) {
    const LIFE = 3.0
    while (this.pts.length && t - this.pts[0].t > LIFE) this.pts.shift()
    const g = this.mesh.geometry, P = g.getAttribute('position') as THREE.BufferAttribute, B = g.getAttribute('before') as THREE.BufferAttribute, A = g.getAttribute('after') as THREE.BufferAttribute, I = g.getAttribute('info') as THREE.BufferAttribute
    this.n = this.pts.length
    for (let i = 0; i < this.n; i++) {
      const { p, t: t0 } = this.pts[i], b = this.pts[Math.max(0, i - 1)].p, a = this.pts[Math.min(this.n - 1, i + 1)].p
      const f = Math.max(0, 1 - (t - t0) / LIFE)
      for (const k of [0, 1]) { const j = 2 * i + k; P.setXYZ(j, p.x, p.y, p.z); B.setXYZ(j, b.x, b.y, b.z); A.setXYZ(j, a.x, a.y, a.z); I.setXY(j, k ? 1 : -1, f) }
    }
    for (const a of [P, B, A, I]) a.needsUpdate = true
    g.setDrawRange(0, Math.max(0, this.n - 1) * 6)
  }
}

/** The floor's reflection: blurred like polished concrete, and never brighter than the thing itself. */
const POLISHED = {
  name: 'Polished', uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, air: { value: new THREE.Color() }, near: { value: 6 }, far: { value: 14 } },
  vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying float vDist;
    void main() { vUv = textureMatrix * vec4(position, 1.0); vec4 p = modelViewMatrix * vec4(position, 1.0); vDist = -p.z; gl_Position = projectionMatrix * p; }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec3 air; uniform float near; uniform float far; varying vec4 vUv; varying float vDist;
    void main() { vec2 uv = vUv.xy / vUv.w, px = vec2(0.0032, 0.0052); vec3 sum = vec3(0.0); float total = 0.0;
      for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) { float w = exp(-float(i * i + j * j) * 0.16); sum += min(texture2D(tDiffuse, uv + vec2(float(i), float(j)) * px * 0.5).rgb, vec3(1.0)) * w; total += w; }
      gl_FragColor = vec4(mix(sum / total, air, smoothstep(near, far, vDist)), 1.0); }`,
}

/** True when there is no graphics card behind the browser: a plainer picture keeps it usable. */
function drawnBySoftware(gl: WebGL2RenderingContext | WebGLRenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)))
}

interface Shot { t: number; q: number[]; travel: number; out: number; in: number; boxes: Map<number, { x: number; y: number; z: number; yaw: number }> }

export function mountRobot3d(host: HTMLElement, m: RobotModel) {
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
  const plain = drawnBySoftware(renderer.getContext())
  const el = renderer.domElement
  el.className = 'r3-canvas'
  host.prepend(el)
  renderer.setPixelRatio(plain ? 1 : Math.min(window.devicePixelRatio || 1, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.035)
  scene.environment = envTarget.texture
  pmrem.dispose()

  const camera = new THREE.PerspectiveCamera(32, 1.6, 0.1, 60)
  const controls = new OrbitControls(camera, el)
  controls.enableDamping = true; controls.dampingFactor = 0.07
  controls.enablePan = false
  controls.minDistance = 2.4; controls.maxDistance = 11
  controls.minPolarAngle = 0.35; controls.maxPolarAngle = Math.PI * 0.485
  el.style.touchAction = 'pan-y'
  let touched = false
  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  controls.addEventListener('start', () => { touched = true })

  // ───────── materials ─────────
  const std = (color: number, roughness: number, metalness: number, more: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...more })
  const paint = new THREE.MeshPhysicalMaterial({ color: 0xeeede9, roughness: 0.42, metalness: 0, clearcoat: 0.7, clearcoatRoughness: 0.22 })
  const dark = std(0x262a31, 0.5, 0.35), darker = std(0x16181c, 0.62, 0.2), steel = std(0xc9ced5, 0.26, 0.95), alu = std(0xb4bac2, 0.4, 0.85)
  const rubber = std(0x131417, 0.9, 0), cable = std(0x1b1d21, 0.6, 0.1), silicone = std(0x12907f, 0.5, 0)
  const lit = (color: number) => new THREE.MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.4, emissive: color, emissiveIntensity: 1 })
  const ring = lit(TEAL), eye = lit(TEAL), led = lit(TEAL)
  const mesh = (g: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(g, mat); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; return o }
  const put = (parent: THREE.Object3D, ...o: THREE.Object3D[]) => { parent.add(...o); return parent }

  // ───────── the arm ─────────
  const base = new THREE.Group()
  scene.add(base)
  put(base,
    mesh(rbox(0.74, 0.03, 0.74, 0.012), steel, 0, 0.015),
    mesh(turned([[0, 0.03], [0.285, 0.03], [0.292, 0.037], [0.292, 0.065], [0.285, 0.072], [0.235, 0.085], [0.212, 0.13], [0.2, 0.22], [0.2, 0.36], [0.212, 0.405], [0.224, 0.425], [0.224, 0.455], [0, 0.455]]), paint))
  for (let i = 0; i < 10; i++) { const a = i / 10 * 2 * Math.PI; base.add(mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.02, 6), dark, Math.cos(a) * 0.255, 0.085, Math.sin(a) * 0.255)) }
  for (const [x, z] of [[-0.31, -0.31], [0.31, -0.31], [0.31, 0.31], [-0.31, 0.31]]) base.add(mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.024, 6), dark, x, 0.04, z))
  const plug = mesh(rbox(0.1, 0.13, 0.17, 0.015), dark, -0.22, 0.22, 0); base.add(plug)
  const baseRing = mesh(new THREE.TorusGeometry(0.217, 0.0085, 12, 96), ring, 0, 0.468); baseRing.rotation.x = Math.PI / 2; baseRing.castShadow = false; base.add(baseRing)

  const j1 = new THREE.Group(); base.add(j1)
  put(j1, mesh(turned([[0, 0.48], [0.216, 0.48], [0.228, 0.492], [0.228, 0.545], [0.21, 0.565], [0, 0.565]]), paint))
  const SH = V(ARM.shoulderX * MM, ARM.shoulderZ * MM, 0)
  {
    // two cheeks that carry the shoulder
    const s = new THREE.Shape()
    s.moveTo(-0.17, 0.545); s.lineTo(0.2, 0.545)
    s.bezierCurveTo(0.31, 0.56, 0.36, 0.66, 0.355, 0.8)
    s.absarc(SH.x, SH.y, 0.155, 0, Math.PI * 0.8, false)
    s.bezierCurveTo(-0.03, 0.82, -0.16, 0.76, -0.17, 0.545)
    for (const z of [-0.142, 0.142]) j1.add(mesh(plate(s, 0.075, 0.02), paint, 0, 0, z))
    j1.add(mesh(rbox(0.3, 0.12, 0.24, 0.03), dark, 0.0, 0.6, 0))
    // drives: joint 2 on the side, joint 1 upright at the back
    j1.add(mesh(cap(0.118, 0.03, 0.01), dark, SH.x, SH.y, 0.19), mesh(cap(0.085, 0.02, 0.006), darker, SH.x, SH.y, 0.21))
    const r2 = mesh(new THREE.TorusGeometry(0.101, 0.0055, 10, 72), ring, SH.x, SH.y, 0.2055); r2.castShadow = false; j1.add(r2)
    j1.add(mesh(cap(0.115, 0.07, 0.012), dark, SH.x, SH.y, -0.21))
    j1.add(mesh(rbox(0.13, 0.13, 0.17, 0.02), darker, SH.x, SH.y, -0.32))
    for (let i = 0; i < 6; i++) j1.add(mesh(rbox(0.142, 0.142, 0.008, 0.02), dark, SH.x, SH.y, -0.262 - i * 0.022))
    j1.add(mesh(turned([[0, 0], [0.062, 0], [0.066, 0.006], [0.066, 0.14], [0.05, 0.17], [0, 0.17]], 40), dark, -0.105, 0.72, 0))
  }
  const j2 = new THREE.Group(); j2.position.copy(SH); j1.add(j2)
  const UP = ARM.upper * MM, FO = ARM.fore * MM
  {
    j2.add(mesh(plate(linkShape(0.138, 0.112, UP, 0.034), 0.176, 0.03), paint))
    // a recess with a dark cover on either side
    for (const z of [-0.0895, 0.0895]) { const c = mesh(plate(linkShape(0.05, 0.042, UP - 0.42, 0.006), 0.006, 0.002), dark, 0, 0.2, z); c.castShadow = false; j2.add(c) }
    const line = mesh(rbox(0.007, UP - 0.44, 0.004, 0.002), ring, 0, UP / 2 - 0.02, 0.0935); line.castShadow = false; j2.add(line)
  }
  const j3 = new THREE.Group(); j3.position.set(0, UP, 0); j2.add(j3)
  {
    // the elbow: a fork round the top of the upper arm, the wrist drives behind it
    const side = linkShape(0.122, 0.094, 0.34, 0.008); const g = plate(side, 0.05, 0.016).rotateZ(-Math.PI / 2)
    for (const z of [-0.119, 0.119]) j3.add(mesh(g, paint, 0, 0, z))
    j3.add(mesh(cap(0.092, 0.024, 0.008), dark, 0, 0, 0.152), mesh(cap(0.063, 0.014, 0.004), darker, 0, 0, 0.167))
    const r3 = mesh(new THREE.TorusGeometry(0.077, 0.005, 10, 64), ring, 0, 0, 0.1645); r3.castShadow = false; j3.add(r3)
    j3.add(mesh(cap(0.09, 0.05, 0.01), dark, 0, 0, -0.165))
    j3.add(mesh(turnedX([[0, 0.165], [0.1, 0.165], [0.126, 0.19], [0.13, 0.24], [0.124, 0.33], [0.106, 0.372], [0, 0.372]]), paint))
    j3.add(mesh(rbox(0.07, 0.17, 0.27, 0.03), paint, -0.165, 0, 0))
    for (const [y, z] of [[0.042, 0], [-0.034, 0.066], [-0.034, -0.066]]) j3.add(mesh(turnedX([[0, -0.33], [0.032, -0.33], [0.04, -0.318], [0.04, -0.19], [0, -0.19]], 32), dark, 0, y, z), mesh(turnedX([[0, -0.336], [0.022, -0.336], [0.022, -0.328], [0, -0.328]], 24), darker, 0, y, z))
  }
  const j4 = new THREE.Group(); j3.add(j4)
  {
    j4.add(mesh(turnedX([[0, 0.375], [0.098, 0.375], [0.103, 0.382], [0.103, 0.398], [0.098, 0.405], [0, 0.405]]), dark))
    j4.add(mesh(turnedX([[0, 0.405], [0.1, 0.405], [0.099, 0.43], [0.088, 0.52], [0.078, 0.66], [0.075, 0.735], [0.07, 0.752], [0, 0.752]]), paint))
    const fork = plate(linkShape(0.056, 0.064, 0.19, 0.0), 0.028, 0.009).rotateZ(-Math.PI / 2)
    for (const z of [-0.063, 0.063]) j4.add(mesh(fork, paint, FO - 0.19, 0, z), mesh(cap(0.042, 0.012, 0.004, 40), dark, FO, 0, z * 1.27))
  }
  const j5 = new THREE.Group(); j5.position.set(FO, 0, 0); j4.add(j5)
  j5.add(mesh(cap(0.058, 0.094, 0.012, 48), dark), mesh(turnedX([[0, 0.02], [0.046, 0.02], [0.049, 0.05], [0.049, 0.094], [0.045, 0.1], [0, 0.1]]), paint))
  const j6 = new THREE.Group(); j5.add(j6)
  {
    const T = ARM.tool * MM
    j6.add(mesh(turnedX([[0, 0.101], [0.043, 0.101], [0.043, 0.116], [0, 0.116]]), steel), mesh(turnedX([[0, 0.116], [0.036, 0.116], [0.033, 0.15], [0.052, 0.178], [0, 0.178]]), dark))
    // the gripper: an aluminium plate with eight suction cups, long side as the box
    j6.add(mesh(rbox(0.022, 0.35, 0.21, 0.008), alu, 0.19))
    for (const z of [-0.082, 0.082]) j6.add(mesh(rbox(0.03, 0.35, 0.028, 0.006), dark, 0.212, 0, z))
    for (const y of [-0.105, 0.105]) { j6.add(mesh(rbox(0.045, 0.085, 0.09, 0.008), darker, 0.16, y, 0)); const d = mesh(rbox(0.004, 0.05, 0.008, 0.002), led, 0.16, y, 0.0465); d.castShadow = false; j6.add(d) }
    const cup = turnedX([[0, 0.034], [0.017, 0.034], [0.025, 0.042], [0.018, 0.05], [0.026, 0.058], [0.019, 0.066], [0.029, 0.078], [0.033, 0.09], [0.03, 0.09], [0, 0.076]], 32), stem = turnedX([[0, -0.012], [0.009, -0.012], [0.009, 0.018], [0.014, 0.02], [0.014, 0.036], [0, 0.036]], 20)
    for (const z of [-0.082, 0.082]) for (const y of [-0.14, -0.047, 0.047, 0.14]) j6.add(mesh(cup, silicone, T - 0.09, y, z), mesh(stem, steel, T - 0.09, y, z))
  }
  // cables: fixed along the links, hanging free over the joints
  const clip = (o: THREE.Object3D, x: number, y: number, z: number, along: 'x' | 'y') => { const c = mesh(turned([[0.021, -0.016], [0.026, -0.016], [0.026, 0.016], [0.021, 0.016], [0.021, -0.016]], 24), darker, x, y, z); if (along === 'x') c.rotation.z = Math.PI / 2; o.add(c); return c }
  const run = (o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3) => { const len = a.distanceTo(b), c = mesh(new THREE.CylinderGeometry(0.018, 0.018, len, 14), cable); c.position.copy(a).add(b).multiplyScalar(0.5); c.quaternion.setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize()); o.add(c) }
  clip(j2, -0.095, 0.3, -0.115, 'y'); clip(j2, -0.095, 0.66, -0.115, 'y'); run(j2, V(-0.095, 0.27, -0.115), V(-0.095, 0.69, -0.115))
  clip(j3, 0.28, 0.137, -0.06, 'x')
  const anchors = {
    base: [j1, V(-0.12, 0.6, -0.2), V(-0.12, 0.3, -0.05)], a1: [j2, V(-0.095, 0.27, -0.115), V(0, 0.45, 0)],
    a2: [j2, V(-0.095, 0.69, -0.115), V(0, 0.55, 0)], f1: [j3, V(0.27, 0.137, -0.06), V(0.62, -0.1, 0)],
    f2: [j3, V(0.29, 0.137, -0.06), V(0.35, 0.02, 0.02)], w: [j6, V(0.165, -0.07, -0.045), V(0.12, 0.16, 0.0)],
  } as Record<string, [THREE.Object3D, THREE.Vector3, THREE.Vector3]>
  for (const j of [base, j1, j2, j3, j4, j5, j6]) bake(j)
  const hoses = [new Hose(0.018, cable), new Hose(0.018, cable), new Hose(0.0125, cable)]
  scene.add(...hoses.map(x => x.mesh))
  const ends: [string, string][] = [['base', 'a1'], ['a2', 'f1'], ['f2', 'w']]
  const tmp = [0, 1, 2, 3].map(() => V(0, 0, 0))
  const hang = () => {
    ends.forEach(([from, to], i) => {
      const [oa, pa, da] = anchors[from], [ob, pb, db] = anchors[to]
      oa.localToWorld(tmp[0].copy(pa)); tmp[1].copy(da).transformDirection(oa.matrixWorld).multiplyScalar(da.length())
      ob.localToWorld(tmp[2].copy(pb)); tmp[3].copy(db).transformDirection(ob.matrixWorld).multiplyScalar(db.length())
      hoses[i].set(tmp[0], tmp[1], tmp[2], tmp[3])
    })
  }

  // ───────── belt and camera ─────────
  const B = CELL.belt, bx0 = B.x0 * MM - 0.3, bx1 = B.x1 * MM, bz = -B.y * MM, bt = B.top * MM, bw = B.width * MM
  const beltTex = beltTexture(); beltTex.repeat.set((bx1 - bx0) / 0.26, 1)
  const beltMat = std(0xffffff, 0.72, 0.05, { map: beltTex })
  {
    const g = new THREE.Group(); scene.add(g)
    const L = bx1 - bx0, cx = (bx0 + bx1) / 2, deck = mesh(new THREE.PlaneGeometry(L, bw), beltMat, cx, bt, bz); deck.rotation.x = -Math.PI / 2; deck.castShadow = false; g.add(deck)
    g.add(mesh(rbox(L, 0.075, bw - 0.02, 0.03), rubber, cx, bt - 0.0385, bz))
    const roll = new THREE.CylinderGeometry(0.0385, 0.0385, bw, 32).rotateX(Math.PI / 2); g.add(mesh(roll, rubber, bx1, bt - 0.0386, bz))
    for (const z of [bz - bw / 2 - 0.022, bz + bw / 2 + 0.022]) {
      g.add(mesh(rbox(L + 0.09, 0.125, 0.036, 0.01), alu, cx + 0.03, bt - 0.05, z), mesh(rbox(L + 0.05, 0.02, 0.04, 0.004), dark, cx + 0.03, bt - 0.05, z))
    }
    for (const x of [bx1 - 0.16, bx1 - 1.36, bx1 - 2.62]) {
      for (const z of [bz - bw / 2 - 0.02, bz + bw / 2 + 0.02]) g.add(mesh(rbox(0.055, bt - 0.14, 0.055, 0.008), alu, x, (bt - 0.14) / 2 + 0.025, z), mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.022, 24), rubber, x, 0.011, z))
      g.add(mesh(rbox(0.045, 0.045, bw, 0.006), alu, x, 0.2, bz))
    }
    g.add(mesh(rbox(0.2, 0.15, 0.17, 0.02), dark, bx1 - 0.36, bt - 0.2, bz + 0.1), mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.2, 32).rotateX(Math.PI / 2), darker, bx1 - 0.36, bt - 0.2, bz + 0.27))
    // where the boxes come from
    const hx = bx0 + 0.02
    g.add(mesh(rbox(0.5, 0.52, 0.06, 0.02), dark, hx, bt + 0.12, bz - 0.36), mesh(rbox(0.5, 0.52, 0.06, 0.02), dark, hx, bt + 0.12, bz + 0.36), mesh(rbox(0.5, 0.05, 0.78, 0.02), dark, hx, bt + 0.39, bz))
    for (let i = 0; i < 9; i++) g.add(mesh(rbox(0.006, 0.33, 0.056, 0.002), rubber, hx + 0.23, bt + 0.2, bz - 0.24 + i * 0.06))
    bake(g)
  }
  const camX = CELL.camera * MM
  let coneMat: THREE.MeshBasicMaterial
  {
    const g = new THREE.Group(); g.position.set(camX, 0, bz); scene.add(g)
    for (const z of [-0.36, 0.36]) g.add(mesh(rbox(0.05, 1.62, 0.05, 0.006), dark, 0, 0.81, z), mesh(rbox(0.14, 0.015, 0.12, 0.004), dark, 0, 0.0075, z))
    g.add(mesh(rbox(0.05, 0.05, 0.77, 0.006), dark, 0, 1.6, 0), mesh(rbox(0.1, 0.13, 0.1, 0.014), darker, 0, 1.51, 0), mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.06, 32), dark, 0, 1.42, 0))
    const light = mesh(new THREE.TorusGeometry(0.045, 0.009, 10, 48), eye, 0, 1.4, 0); light.rotation.x = Math.PI / 2; light.castShadow = false; g.add(light)
    // what the camera sees
    const r = 0.27, hgt = 0.68, cone = new THREE.ConeGeometry(r * Math.SQRT2, hgt, 4, 1, true).rotateY(Math.PI / 4)
    const c = cone.getAttribute('position'), col = new Float32Array(c.count * 3)
    for (let i = 0; i < c.count; i++) { const f = Math.max(0, c.getY(i) / hgt + 0.5) ** 1.4; col.fill(f, i * 3, i * 3 + 3) }
    cone.setAttribute('color', new THREE.BufferAttribute(col, 3))
    coneMat = new THREE.MeshBasicMaterial({ color: TEAL, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, vertexColors: true })
    const beam = new THREE.Mesh(cone, coneMat); beam.position.set(0, 1.38 - hgt / 2, 0); beam.renderOrder = 3; bake(g); g.add(beam)
  }

  // ───────── pallets and the carts that bring them ─────────
  const PX = CELL.pallet.x * MM, PZ = -CELL.pallet.y * MM, PT = CELL.pallet.top * MM
  const cartGlow = lit(TEAL)
  const woods = [1, 2, 3].map(s => std(0xffffff, 0.8, 0, { map: wood(s * 97) }))
  const cart = () => {
    const g = new THREE.Group(), top = PT - 0.144
    g.add(mesh(rbox(0.74, 0.15, 1.06, 0.05), dark, 0, 0.115, 0), mesh(rbox(0.66, 0.05, 0.96, 0.02), darker, 0, top - 0.03, 0))
    const s = mesh(rbox(0.748, 0.012, 1.068, 0.05), cartGlow, 0, 0.13, 0); s.castShadow = false; g.add(s)
    for (const [x, z] of [[-0.3, -0.36], [0.3, -0.36], [0.3, 0.36], [-0.3, 0.36]]) g.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 24).rotateX(Math.PI / 2), rubber, x, 0.05, z))
    g.add(mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.04, 24), darker, 0.34, 0.2, 0.46))
    // the pallet: 800 x 1200
    for (let i = 0; i < 7; i++) g.add(mesh(rbox(0.8, 0.022, 0.138, 0.003), woods[i % 3], 0, PT - 0.011, -0.531 + i * 0.177))
    for (const x of [-0.35, 0, 0.35]) { g.add(mesh(rbox(0.1, 0.022, 1.2, 0.003), woods[1], x, PT - 0.033, 0), mesh(rbox(0.1, 0.022, 1.2, 0.003), woods[2], x, PT - 0.133, 0)); for (const z of [-0.53, 0, 0.53]) g.add(mesh(rbox(0.1, 0.078, 0.14, 0.004), woods[0], x, PT - 0.083, z)) }
    bake(g)
    scene.add(g)
    return g
  }
  const cartOut = cart(), cartIn = cart()

  // ───────── boxes ─────────
  const boxGeo = rbox(CELL.box.l * MM, CELL.box.h * MM, CELL.box.w * MM, 0.007)
  const topMat = std(0xffffff, 0.86, 0, { map: cartonTop() }), longMat = std(0xffffff, 0.86, 0, { map: cartonSide(true) }), shortMat = std(0xffffff, 0.86, 0, { map: cartonSide(false) })
  const boxMats = [shortMat, shortMat, topMat, topMat, longMat, longMat]
  const boxes = new Map<number, THREE.Mesh>()

  // ───────── the fence ─────────
  const F = { x0: -1.95, x1: 2.15, z0: -1.45, z1: 1.85, h: 1.75 }
  const glass = new THREE.MeshBasicMaterial({ color: 0xffffff, map: sheen(), transparent: true, opacity: 0.13, depthWrite: false, side: THREE.DoubleSide })
  {
    const g = new THREE.Group(); scene.add(g)
    const post = (x: number, z: number) => g.add(mesh(rbox(0.05, F.h, 0.05, 0.005), dark, x, F.h / 2, z), mesh(rbox(0.13, 0.012, 0.13, 0.004), dark, x, 0.006, z))
    const panel = (x0: number, z0: number, x1: number, z1: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0) - 0.05, a = Math.atan2(-(z1 - z0), x1 - x0), p = new THREE.Group()
      p.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2); p.rotation.y = a
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(len, F.h - 0.24), glass); pane.position.y = F.h / 2 + 0.06; pane.renderOrder = 2
      p.add(pane, mesh(rbox(len, 0.032, 0.03, 0.005), dark, 0, F.h - 0.04, 0), mesh(rbox(len, 0.032, 0.03, 0.005), dark, 0, 0.17, 0))
      g.add(p)
    }
    const back = [F.x0, -0.93, 0.1, 1.12, F.x1]
    back.forEach((x, i) => { post(x, F.z0); if (i) panel(back[i - 1], F.z0, x, F.z0) })
    const left = [F.z0, -0.45, 0.5]; left.slice(1).forEach((z, i) => { post(F.x0, z); panel(F.x0, left[i], F.x0, z) })
    post(F.x1, -0.78); panel(F.x1, F.z0, F.x1, -0.78); post(F.x1, 0.78)
    bake(g, true)
  }
  // the light curtain across the front
  const beamMat = new THREE.MeshBasicMaterial({ color: RED, transparent: true, opacity: 0.2, depthWrite: false, toneMapped: false })
  const curtainPost = std(0xf0b51d, 0.45, 0.1)
  const curtainLed = lit(GREEN)
  {
    const all = new THREE.Group(); scene.add(all)
    for (const [x, s] of [[F.x0, 1], [F.x1, -1]] as const) {
      all.add(mesh(rbox(0.07, 1.25, 0.08, 0.01), curtainPost, x, 0.7, F.z1), mesh(rbox(0.008, 1.12, 0.03, 0.002), darker, x + s * 0.036, 0.7, F.z1), mesh(rbox(0.16, 0.014, 0.16, 0.004), dark, x, 0.007, F.z1), mesh(rbox(0.05, 0.1, 0.05, 0.005), dark, x, 0.05, F.z1))
      const l = mesh(rbox(0.03, 0.02, 0.006, 0.002), curtainLed, x, 1.26, F.z1 + 0.041); l.castShadow = false; all.add(l)
    }
    const len = F.x1 - F.x0 - 0.08, g = new THREE.CylinderGeometry(0.0026, 0.0026, len, 6).rotateZ(Math.PI / 2)
    for (let i = 0; i < 9; i++) { const b = new THREE.Mesh(g, beamMat); b.position.set((F.x0 + F.x1) / 2, 0.24 + i * 0.115, F.z1); b.renderOrder = 4; all.add(b) }
    bake(all)
  }
  // the stack light
  const lamps = [GREEN, AMBER, RED].map(c => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.25, transparent: true, opacity: 0.85, emissive: c, emissiveIntensity: 0 }))
  {
    const g = new THREE.Group(); g.position.set(-0.93, F.h, F.z0); scene.add(g)
    g.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.16, 16), alu, 0, 0.08))
    lamps.forEach((l, i) => g.add(mesh(turned([[0, 0], [0.042, 0], [0.042, 0.072], [0, 0.072]], 32), l, 0, 0.16 + i * 0.08), mesh(disc(0.044, 0.01, 0.002, 32), darker, 0, 0.156 + i * 0.08)))
    g.add(mesh(disc(0.044, 0.016, 0.006, 32), darker, 0, 0.402))
  }

  // ───────── somebody who steps in ─────────
  const person = new THREE.Group(); scene.add(person)
  const personMats: THREE.MeshStandardMaterial[] = []
  {
    const own = (c: number, r = 0.8) => { const x = std(c, r, 0); personMats.push(x); return x }
    const trousers = own(0x2b3850), vest = own(0xff7a1a, 0.7), skin = own(0xd9a27e, 0.6), helmet = own(0xf5f5f2, 0.35), shoe = own(0x1a1c20), band = own(0xe8ecef, 0.3)
    const skinny = (profile: [number, number][], mat: THREE.Material, flat = 1) => { const x = mesh(turned(profile, 36), mat); x.scale.z = flat; return x }
    /** A leg or an arm: two tapered parts with a bend between them. */
    const limb = (mat: THREE.Material, x: number, y: number, z: number, swing: number, bend: number, out: number, up: [number, number, number], low: [number, number, number], end: THREE.Object3D) => {
      const a = new THREE.Group(), b = new THREE.Group()
      a.position.set(x, y, z); a.rotation.set(swing, 0, out)
      a.add(skinny([[0, 0.02], [up[0] * 0.8, 0.015], [up[0], -0.03], [up[1], -up[2]], [0, -up[2] - 0.02]], mat), mesh(new THREE.SphereGeometry(up[1], 24, 16), mat, 0, -up[2], 0))
      b.position.y = -up[2]; b.rotation.x = bend
      b.add(skinny([[0, 0], [low[0], 0], [low[1], -low[2]], [0, -low[2]]], mat)); end.position.y = -low[2]; b.add(end)
      a.add(b); person.add(a)
    }
    const boot = () => { const g = new THREE.Group(); g.add(mesh(rbox(0.105, 0.09, 0.26, 0.036), shoe, 0, -0.03, -0.055), mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.07, 24), shoe, 0, 0.02, 0)); return g }
    const hand = () => { const x = mesh(new THREE.SphereGeometry(0.043, 20, 16), skin); x.scale.set(0.8, 1.35, 1); const g = new THREE.Group(); x.position.y = -0.045; g.add(x); return g }
    limb(trousers, -0.088, 0.9, 0, -0.2, 0.42, -0.02, [0.092, 0.066, 0.41], [0.064, 0.052, 0.4], boot())
    limb(trousers, 0.088, 0.9, 0, 0.3, 0.0, 0.02, [0.092, 0.066, 0.41], [0.064, 0.052, 0.4], boot())
    person.add(skinny([[0, 0.84], [0.13, 0.85], [0.168, 0.9], [0.165, 0.98], [0, 0.98]], trousers, 0.72))
    person.add(skinny([[0, 0.95], [0.172, 0.95], [0.176, 0.97], [0.17, 1.06], [0.182, 1.2], [0.2, 1.33], [0.196, 1.4], [0.15, 1.455], [0.07, 1.485], [0, 1.485]], vest, 0.66))
    for (const y of [1.045, 1.2]) { const r0 = y < 1.1 ? 0.1735 : 0.186; person.add(skinny([[r0, y - 0.024], [r0 + 0.003, y - 0.02], [r0 + 0.003, y + 0.02], [r0, y + 0.024]], band, 0.665)) }
    for (const x of [-0.105, 0.105]) { const b = mesh(rbox(0.042, 0.42, 0.262, 0.02), band, x, 1.245, 0); b.scale.z = 0.985; b.rotation.z = -x * 0.25; person.add(b) }
    limb(vest, -0.215, 1.405, 0, 0.42, -0.5, -0.12, [0.062, 0.05, 0.29], [0.049, 0.039, 0.25], hand())
    limb(vest, 0.215, 1.405, 0, -0.3, -0.35, 0.12, [0.062, 0.05, 0.29], [0.049, 0.039, 0.25], hand())
    const head = mesh(new THREE.SphereGeometry(0.1, 32, 24), skin, 0, 1.6, -0.01); head.scale.set(0.86, 1.16, 1)
    person.add(mesh(new THREE.CylinderGeometry(0.05, 0.058, 0.1, 24), skin, 0, 1.5, 0), head)
    const shell = mesh(new THREE.SphereGeometry(0.122, 36, 18, 0, Math.PI * 2, 0, Math.PI * 0.5), helmet, 0, 1.635, 0); shell.scale.set(0.94, 1, 1.08)
    const brim = mesh(disc(0.128, 0.01, 0.003, 40), helmet, 0, 1.636, -0.022); brim.scale.set(0.94, 1, 1.16)
    person.add(shell, brim, mesh(rbox(0.03, 0.02, 0.2, 0.008), helmet, 0, 1.752, 0))
    for (const m2 of personMats) m2.transparent = true
  }

  // ───────── floor, light, air ─────────
  const floorTex = concrete(); floorTex.repeat.set(5, 5)
  const mirror = plain ? null : new Reflector(new THREE.PlaneGeometry(30, 30), { textureWidth: 1024, textureHeight: 1024, clipBias: 0.001, multisample: 4, shader: POLISHED })
  if (mirror) { mirror.rotation.x = -Math.PI / 2; mirror.position.y = -0.002; scene.add(mirror) }
  const floorMat = std(0xffffff, 0.75, 0, { map: floorTex, transparent: !plain, opacity: plain ? 1 : 0.88 })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), floorMat); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor)
  {
    const tex = hazard()
    const line = (x0: number, z0: number, x1: number, z1: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0) + 0.07, t = tex.clone(); t.repeat.set(len / 0.16, 1); t.needsUpdate = true
      const p = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.07), new THREE.MeshStandardMaterial({ map: t, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 }))
      p.rotation.set(-Math.PI / 2, 0, Math.atan2(-(z1 - z0), x1 - x0)); p.position.set((x0 + x1) / 2, 0.0015, (z0 + z1) / 2); p.receiveShadow = true; scene.add(p)
    }
    const e = 0.14; line(F.x0 - e, F.z1 + e, F.x1 + e, F.z1 + e); line(F.x1 + e, F.z1 + e, F.x1 + e, 0.86); line(F.x0 - e, F.z1 + e, F.x0 - e, 1.44)
  }
  const backdrop = new THREE.ShaderMaterial({
    uniforms: { low: { value: new THREE.Color() }, high: { value: new THREE.Color() } }, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 low; uniform vec3 high; varying vec3 vP;
      void main() { float h = normalize(vP).y; float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5; gl_FragColor = vec4(mix(low, high, smoothstep(-0.12, 0.42, h)) * (1.0 + grain * 0.03), 1.0); }`,
  })
  const dome = new THREE.Mesh(new THREE.SphereGeometry(25, 40, 24), backdrop); dome.renderOrder = -1; scene.add(dome)
  const sun = new THREE.DirectionalLight(0xffffff, 3)
  sun.position.set(-2.6, 5.2, 3.6); sun.target.position.set(0.2, 0.4, 0.2)
  sun.castShadow = true
  sun.shadow.mapSize.setScalar(plain ? 1024 : 2048)
  Object.assign(sun.shadow.camera, { left: -3.4, right: 3.4, top: 3.2, bottom: -3.2, near: 1, far: 12 })
  sun.shadow.radius = 5; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.018
  const sky = new THREE.HemisphereLight(0xffffff, 0x8f99a6, 0.6)
  const rim = new THREE.DirectionalLight(0x9fd8ff, 0.8); rim.position.set(3.5, 3, -4.5)
  const pool = new THREE.PointLight(TEAL, 0, 2.2, 1.6); pool.position.set(0, 0.5, 0)
  scene.add(sun, sun.target, sky, rim, pool)
  const trail = new Trail(); scene.add(trail.mesh)
  const spark = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow(), color: TEAL, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })); spark.scale.setScalar(0.22); scene.add(spark)

  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: plain ? 0 : 4 })
  const composer = new EffectComposer(renderer, target)
  composer.addPass(new RenderPass(scene, camera))
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.35, 0.55, 1)
  if (!plain) composer.addPass(bloom)
  composer.addPass(new OutputPass())

  // ───────── light and dark ─────────
  const isDark = () => { const t = document.documentElement.getAttribute('data-theme'); return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches) }
  let night = false
  const theme = () => {
    night = isDark()
    const air = new THREE.Color(night ? 0x1a2430 : 0xd2d8df)
    scene.background = null
    backdrop.uniforms.low.value.copy(air); backdrop.uniforms.high.value.setHex(night ? 0x080b10 : 0xf3f5f8)
    scene.fog = new THREE.Fog(air, night ? 6.4 : 6.6, night ? 11.5 : 13)
    if (mirror) { const u = (mirror.material as THREE.ShaderMaterial).uniforms; u.air.value.copy(air); u.near.value = scene.fog.near; u.far.value = scene.fog.far }
    renderer.toneMappingExposure = night ? 1.1 : 1
    scene.environmentIntensity = night ? 0.2 : 0.42
    floorMat.color.setHex(night ? 0x2a313b : 0xaeb6bf); floorMat.opacity = !mirror?.visible ? 1 : night ? 0.78 : 0.88
    sun.intensity = night ? 1.75 : 2.45; sun.color.setHex(night ? 0xe6edff : 0xfff3e4)
    sky.intensity = night ? 0.16 : 0.4
    rim.intensity = night ? 1.7 : 0.6
    glass.opacity = night ? 0.2 : 0.5; glass.color.setHex(night ? 0x7fb4cf : 0xf4f8fb)
    bloom.strength = night ? 0.42 : 0.16; bloom.threshold = night ? 1.15 : 1.25
    trail.mat.uniforms.gain.value = night ? 2.4 : 0.95; trail.mat.uniforms.fade.value = night ? 0.8 : 0.15
    trail.mat.blending = night ? THREE.AdditiveBlending : THREE.NormalBlending
    trail.mat.uniforms.color.value.setHex(night ? TEAL : 0x00a08c)
    coneMat.color.setHex(night ? TEAL : 0x0fae9a)
    coneMat.blending = night ? THREE.AdditiveBlending : THREE.NormalBlending
  }
  theme()
  const watch = new MutationObserver(theme)
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  const media = matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', theme)

  // ───────── the picture follows the model ─────────
  // The PLC runs in steps of its own. Between two of them the picture is interpolated, a frame behind.
  let shots: Shot[] = []
  let shown = 0, rate = 1, last = 0, w = 0, h = 0, personIn = 0, tripped = 0, swing = 0
  const take = (): Shot => ({ t: m.time, q: [...m.q], travel: m.travel, out: m.palletOut, in: m.palletIn, boxes: new Map(m.boxes.filter(b => b.state !== 'held').map(b => [b.id, { x: b.x, y: b.y, z: b.z, yaw: b.yaw }])) })
  const pose = (s0: Shot, s1: Shot, f: number) => {
    const q = s0.q.map((v, i) => v + (s1.q[i] - v) * f)
    j1.rotation.y = q[0] * D; j2.rotation.z = -q[1] * D; j3.rotation.z = -q[2] * D; j4.rotation.x = q[3] * D; j5.rotation.z = -q[4] * D; j6.rotation.x = q[5] * D
    const mix = (a: number, b: number) => a + (b - a) * f
    beltTex.offset.x = -(mix(s0.travel, s1.travel) * MM / 0.26) % 1
    const out = s1.out < s0.out ? s1.out : mix(s0.out, s1.out), inn = s1.in < s0.in ? s1.in : mix(s0.in, s1.in)
    const ease = (x: number) => x * x * (3 - 2 * x)
    const drive = ease(out) * 5.2
    cartOut.position.set(PX + drive, 0, PZ); cartIn.position.set(PX + (1 - ease(inn)) * 5.2, 0, PZ)
    cartOut.visible = out > 0; cartIn.visible = inn > 0
    const tip = forward(q), yaw = Math.atan2(tip.long[1], tip.long[0])
    const seen = new Set<number>()
    for (const b of m.boxes) {
      seen.add(b.id)
      let o = boxes.get(b.id)
      if (!o) { o = mesh(boxGeo, boxMats); boxes.set(b.id, o); scene.add(o) }
      let x: number, y: number, z: number, a: number
      if (b.state === 'held') {
        const [along, across, turn] = b.grip
        x = tip.p[0] + along * Math.cos(yaw) - across * Math.sin(yaw); y = tip.p[1] + along * Math.sin(yaw) + across * Math.cos(yaw); z = tip.p[2] - CELL.box.h; a = yaw / D + turn
      } else {
        const p1 = s1.boxes.get(b.id) ?? b, p0 = s0.boxes.get(b.id) ?? p1
        x = mix(p0.x, p1.x); y = mix(p0.y, p1.y); z = mix(p0.z, p1.z); a = p1.yaw
      }
      o.position.copy(at(x, y, z + CELL.box.h / 2)); o.rotation.y = a * D
      if (b.state === 'pallet' && b.load === m.load) o.position.x += drive
      o.visible = b.x * MM > bx0 - 0.05
    }
    for (const [id, o] of boxes) if (!seen.has(id)) { scene.remove(o); boxes.delete(id) }
    return at(tip.p[0], tip.p[1], tip.p[2])
  }

  // When the frames come too slowly for a while, draw fewer pixels, and in the end no reflection.
  let slow = 0, since = 0, first = 0, level = 0
  const pace = (now: number) => {
    const ms = now - since; since = now
    first ||= now
    if (now - first < 2500 || ms > 200 || level >= 3) return      // the first frames are slow everywhere
    slow = slow * 0.985 + (ms > 21 ? Math.min(ms - 21, 20) : -4) * 0.015
    if (slow < 3) return
    slow = -4; level++
    const ratio = [2, 1.5, 1, 1][level]
    if (renderer.getPixelRatio() > ratio) { renderer.setPixelRatio(ratio); w = 0 }
    if (level === 3 && mirror) { mirror.visible = false; floorMat.opacity = 1; bloom.enabled = false }
  }

  const goal = V(0, 0, 0)
  /** The view that suits the shape of the picture, until somebody turns it themselves. */
  const frameCamera = () => {
    const wide = Math.min(1, Math.max(0, (camera.aspect - 0.8) / 0.9))
    goal.set(0.36 - 0.16 * wide, 0.8 + 0.03 * wide, 0.25)
    const dist = 6.9 - 0.85 * wide + (camera.aspect < 0.8 ? (0.8 - camera.aspect) * 5 : 0)
    const az = 0.34 + Math.sin(swing * 0.16) * 0.28, elv = 0.35 + Math.sin(swing * 0.11 + 1) * 0.035
    controls.target.copy(goal)
    camera.position.set(goal.x + dist * Math.cos(elv) * Math.sin(az), goal.y + dist * Math.sin(elv), goal.z + dist * Math.cos(elv) * Math.cos(az))
  }

  return {
    /** Draw one frame. `now` is in milliseconds. */
    render(now?: number) {
      if (now === undefined) { now = performance.now(); pace(now) }
      const dt = last ? Math.min(0.1, Math.max(0.001, (now - last) / 1000)) : 1 / 60     // two frames can fall in one millisecond
      last = now
      const cw = host.clientWidth, ch = host.clientHeight
      if (!cw || !ch) return
      if (cw !== w || ch !== h) {
        w = cw; h = ch
        renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h)
        camera.aspect = w / h; camera.updateProjectionMatrix()
        trail.mat.uniforms.size.value.set(w, h)
        if (mirror) mirror.getRenderTarget().setSize(Math.min(1200, w * renderer.getPixelRatio() / 2 | 0), Math.min(1200, h * renderer.getPixelRatio() / 2 | 0))
      }
      // the picture's own clock runs evenly, just behind the PLC's
      if (!shots.length || m.time < shots[shots.length - 1].t) { shots = [take()]; shown = m.time; trail.clear() }
      else if (m.time > shots[shots.length - 1].t) { const p = shots[shots.length - 1]; rate += ((m.time - p.t) / dt - rate) * 0.12; shots.push(take()); if (shots.length > 40) shots.shift() }
      else if (m.time - shown < 1e-4) rate *= 0.95
      const lag = Math.max(0.012, rate / 60)
      shown += dt * rate
      shown += (m.time - lag - shown) * Math.min(1, dt * 5)
      shown = Math.min(m.time, Math.max(shown, shots[0].t))
      let i = shots.length - 1
      while (i > 0 && shots[i - 1].t >= shown) i--
      const s1 = shots[i], s0 = shots[Math.max(0, i - 1)]
      const tip = pose(s0, s1, s1.t > s0.t ? Math.min(1, Math.max(0, (shown - s0.t) / (s1.t - s0.t))) : 1)
      base.updateMatrixWorld(true)
      hang()
      trail.add(tip, shown)

      // light: green-blue at work, amber at rest, red when something is wrong
      const color = m.crash || m.inside ? RED : m.green ? TEAL : AMBER
      for (const x of [ring, cartGlow]) { x.emissive.lerp(new THREE.Color(color), Math.min(1, dt * 10)); x.emissiveIntensity = (night ? 3.4 : 1.7) * (m.green ? 1 : 0.75 + 0.25 * Math.sin(now / 260)) }
      pool.color.copy(ring.emissive); pool.intensity = night ? 1.1 : 0.12
      led.emissive.setHex(m.held ? TEAL : m.gripper ? AMBER : 0x0a2a28); led.emissiveIntensity = 2.4
      const flash = Math.max(0, 1 - Math.min(...m.boxes.filter(b => b.state === 'belt').map(b => Math.abs(b.x - CELL.camera - 40) / 90), 1))
      eye.emissiveIntensity = 1.6 + flash * 4; coneMat.opacity = (night ? 0.16 : 0.34) * (1 + flash * 1.1)
      const lamp = night ? 4.5 : 2.2; lamps[0].emissiveIntensity = m.green ? lamp : 0.03; lamps[1].emissiveIntensity = m.yellow ? lamp : 0.03; lamps[2].emissiveIntensity = m.red ? lamp * 1.2 : 0.03
      tripped += ((m.inside ? 1 : 0) - tripped) * Math.min(1, dt * 14)
      beamMat.opacity = (night ? 0.1 : 0.13) + tripped * 0.8; beamMat.color.setHex(RED).multiplyScalar(1 + tripped * (night ? 2.4 : 0.8))
      curtainLed.emissive.setHex(m.inside ? RED : GREEN); curtainLed.emissiveIntensity = 2.4
      spark.position.copy(tip); (spark.material as THREE.SpriteMaterial).opacity += (((m.gripper && !m.held) ? 0.9 : 0) - (spark.material as THREE.SpriteMaterial).opacity) * Math.min(1, dt * 12)
      personIn += ((m.inside ? 1 : 0) - personIn) * Math.min(1, dt * 9)
      person.visible = personIn > 0.02
      if (person.visible) { person.position.set(1.42, 0, F.z1 - 0.12 + (1 - personIn) * 0.7); person.rotation.y = 0.45; for (const p of personMats) { p.transparent = personIn < 0.45; p.opacity = p.transparent ? personIn / 0.45 : 1 } }

      if (!touched) { if (!calm.matches) swing += dt; frameCamera(); camera.lookAt(controls.target) } else controls.update()
      composer.render()
    },
    /** For the scripts that take pictures and look for mistakes. */
    parts: { scene, camera, renderer },
    destroy() {
      watch.disconnect(); media.removeEventListener('change', theme)
      controls.dispose(); composer.dispose(); target.dispose(); envTarget.dispose(); mirror?.dispose()
      const seen = new Set<{ dispose(): void }>()
      scene.traverse(o => { const x = o as THREE.Mesh; if (x.geometry) seen.add(x.geometry); for (const mt of ([] as THREE.Material[]).concat(x.material ?? [])) { seen.add(mt); const map = (mt as THREE.MeshStandardMaterial).map; if (map) seen.add(map) } })
      for (const x of seen) x.dispose()
      renderer.dispose()
      // give the graphics memory back at once: browsers allow only a few 3D pictures at a time
      renderer.forceContextLoss()
      el.remove()
    },
  }
}
export type Robot3d = ReturnType<typeof mountRobot3d>
