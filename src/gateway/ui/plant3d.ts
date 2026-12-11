// The pump station in 3D: the drum with its liquid level, the inlet valve, the
// two pumps and the pipework, driven by the same live values as the 2D screen.
// Loaded on demand, so pages that never open it do not pay for the 3D library.
//
// The equipment is drawn from model files when they are given (see assets/models)
// and from simple shapes otherwise. The pipes are always drawn here, laid to
// wherever the equipment's nozzles turn out to be. The ground it stands on, the sky and
// everything round it come from site3d.ts.

import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { BatteryState } from '../../scenes/battery'
import { buildSite } from './site3d'

export interface Plant3dOptions {
  /** Called when someone clicks a pump (to trip or reset it). */
  onTrip?: (pump: 0 | 1) => void
  /** Models to use instead of the built-in shapes: the address of a .glb file for each. */
  models?: { pump?: string; valve?: string; vessel?: string; skid?: string; support?: string }
}

const STEEL = 0xb8c0c9, PIPE = 0x9aa4b0, FRAME = 0x5b6573, OIL = 0x7a6a52, BLUE = 0x2f6fdb

/** Bands that travel along a pipe and glow while liquid flows through it. */
function flowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 64; c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = '#000'; g.fillRect(0, 0, 64, 64)
  const grad = g.createLinearGradient(0, 0, 0, 26)
  grad.addColorStop(0, '#000'); grad.addColorStop(0.5, '#fff'); grad.addColorStop(1, '#000')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 26)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** Bar grating for the deck of the skid: one tile is 0.4 m. */
function gratingTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 128; c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = '#1f2327'; g.fillRect(0, 0, 128, 128)
  g.fillStyle = '#8a929b'
  for (let x = 0; x < 128; x += 16) g.fillRect(x, 0, 6, 128)
  g.fillStyle = '#737b84'
  g.fillRect(0, 0, 128, 7)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** A loaded model, with every point of its shape and the box around them as it stands now. */
interface Part { object: THREE.Object3D; pts: THREE.Vector3[]; box: THREE.Box3 }

function measure(object: THREE.Object3D): Part {
  object.updateMatrixWorld(true)
  const pts: THREE.Vector3[] = []
  object.traverse(o => {
    const pos = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry.getAttribute('position') : null
    if (pos) for (let i = 0; i < pos.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld))
  })
  return { object, pts, box: new THREE.Box3().setFromPoints(pts) }
}

/** Loads a model, or gives null when there is none or it cannot be read. `prepare` may turn or size it first. */
async function loadPart(loader: GLTFLoader, url: string | undefined, prepare?: (o: THREE.Object3D) => void): Promise<Part | null> {
  if (!url) return null
  try {
    const object = (await loader.loadAsync(url)).scene
    prepare?.(object)
    return measure(object)
  } catch { return null }
}

/**
 * True when this browser draws 3D with the processor alone, with no graphics card to help: on a
 * remote desktop or a virtual machine. The view then draws a plainer picture, to stay usable.
 */
function drawnBySoftware(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    const name = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : ''
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)
  } catch { return false }
}

/** The box around the points that pass `keep`. */
const among = (pts: THREE.Vector3[], keep: (p: THREE.Vector3) => boolean) => new THREE.Box3().setFromPoints(pts.filter(keep))

export async function mountPlant3d(host: HTMLElement, st: BatteryState, opts: Plant3dOptions = {}) {
  const wrap = document.createElement('div')
  wrap.className = 'gw-3d'
  const labelLayer = document.createElement('div')
  labelLayer.className = 'gw-3d-labels'
  host.append(wrap)
  const plain = drawnBySoftware()
  const renderer = new THREE.WebGLRenderer({ antialias: !plain })
  // until the first picture is drawn, the page's own sky shows instead of a black box
  renderer.domElement.style.visibility = 'hidden'
  renderer.setPixelRatio(plain ? 1 : Math.min(window.devicePixelRatio || 1, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  wrap.append(renderer.domElement, labelLayer)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(38, 2, 0.3, 3000)
  camera.position.set(6.7, 4.5, 10.0)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(0.7, 1.45, 0)
  controls.enableDamping = true
  controls.maxPolarAngle = Math.PI * 0.49
  controls.minDistance = 4; controls.maxDistance = 44
  controls.autoRotate = true; controls.autoRotateSpeed = 0.35
  controls.addEventListener('start', () => { controls.autoRotate = false })

  const mat = (color: number, metalness = 0.55, roughness = 0.45) => new THREE.MeshStandardMaterial({ color, metalness, roughness })
  const shade = <T extends THREE.Object3D>(o: T): T => { o.traverse(x => { if ((x as THREE.Mesh).isMesh) { x.castShadow = true; x.receiveShadow = true } }); return o }
  const add = <T extends THREE.Object3D>(o: T, parent: THREE.Object3D = scene): T => { parent.add(shade(o)); return o }

  // the models, all fetched at once
  const loading = document.createElement('div')
  loading.className = 'gw-3d-loading'
  loading.textContent = 'Loading the 3D view…'
  wrap.append(loading)
  const loader = new GLTFLoader()
  const urls = opts.models ?? {}
  const [skidPart, vesselPart, valvePart, pumpPart, supportPart] = await Promise.all([
    loadPart(loader, urls.skid),
    loadPart(loader, urls.vessel),
    loadPart(loader, urls.valve),
    // the pump model has its pump end at +x; here the suction comes from -x
    loadPart(loader, urls.pump, o => { o.rotation.y = Math.PI; const size = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()); o.scale.setScalar(1.9 / Math.max(size.x, size.z)) }),
    // the support model holds a pipe that runs along z; here the pipes run along x
    loadPart(loader, urls.support, o => { o.rotation.y = Math.PI / 2 }),
  ])
  loading.remove()

  // ── the place it stands in, and the skid ──
  const SKID = { x0: -1.95, x1: 4.75, halfWidth: 1.6 }
  // the inlet line comes up out of the ground at INLET_X; the outlet line goes back down at OUTLET_X
  const INLET_X = -5.2, OUTLET_X = 6.9, PUMP_X = 2.55
  const site = buildSite(scene, renderer, {
    slab: { x0: SKID.x0 - 0.8, x1: SKID.x1 + 0.8, halfWidth: SKID.halfWidth + 0.8 },
    stains: [[PUMP_X + 0.3, -1.0], [PUMP_X + 0.3, 1.0], [-0.4, 0.5]],
    inletX: INLET_X, outletX: OUTLET_X, plain,
  })
  let SKID_TOP = 0.16
  if (skidPart) {
    // stretched to the size of the station: a deck is a deck
    SKID_TOP = 0.2
    const size = skidPart.box.getSize(new THREE.Vector3()), c = skidPart.box.getCenter(new THREE.Vector3())
    const k = new THREE.Vector3((SKID.x1 - SKID.x0) / size.x, SKID_TOP / size.y, SKID.halfWidth * 2 / size.z)
    skidPart.object.scale.copy(k)
    skidPart.object.position.set((SKID.x0 + SKID.x1) / 2 - c.x * k.x, -skidPart.box.min.y * k.y, -c.z * k.z)
    add(skidPart.object)
    // the deck itself is drawn here, because a picture stretched this far turns to mush
    const dx = SKID.x1 - SKID.x0 - 0.44, dz = SKID.halfWidth * 2 - 0.52
    const bars = gratingTexture()
    bars.repeat.set(dx / 0.4, dz / 0.4)
    bars.anisotropy = renderer.capabilities.getMaxAnisotropy()
    const deck = new THREE.Mesh(new THREE.PlaneGeometry(dx, dz), new THREE.MeshStandardMaterial({ map: bars, metalness: 0.5, roughness: 0.6 }))
    deck.rotation.x = -Math.PI / 2
    deck.position.set((SKID.x0 + SKID.x1) / 2, SKID_TOP + 0.004, 0)
    deck.receiveShadow = true
    scene.add(deck)
  } else {
    const skid = new THREE.Group()
    for (const z of [-SKID.halfWidth, SKID.halfWidth]) { const b = new THREE.Mesh(new THREE.BoxGeometry(SKID.x1 - SKID.x0, 0.16, 0.16), mat(FRAME, 0.4, 0.6)); b.position.set((SKID.x0 + SKID.x1) / 2, 0.08, z); skid.add(b) }
    for (const x of [-1.85, 0.3, 2.2, 4.67]) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, SKID.halfWidth * 2), mat(FRAME, 0.4, 0.6)); b.position.set(x, 0.08, 0); skid.add(b) }
    add(skid)
  }

  // ── the drum ──
  // R, Y0 and H describe its barrel: the radius, where it starts and how tall it is. The barrel
  // is see-through, and the liquid inside it rises and falls with the level.
  let R = 0.62, H = 2.3, Y0 = 0.62
  if (vesselPart) {
    const { object, pts, box } = vesselPart
    const h = box.max.y - box.min.y, TALL = 3.2
    // where the straight barrel runs between the two heads, as shares of this model's height
    const BARREL = [0.205, 0.9]
    const mid = among(pts, p => p.y > box.min.y + h * 0.5 && p.y < box.min.y + h * 0.75)
    const half = mid.getSize(new THREE.Vector3()).multiplyScalar(0.5), axis = mid.getCenter(new THREE.Vector3())
    const k = TALL / h, round = half.x / half.z      // generated models come out slightly oval
    object.scale.set(k, k, k * round)
    object.position.set(-axis.x * k, SKID_TOP - box.min.y * k, -axis.z * k * round)
    R = half.x * k; Y0 = SKID_TOP + BARREL[0] * TALL; H = (BARREL[1] - BARREL[0]) * TALL
    // the barrel's own triangles become a second, see-through mesh; heads, legs and fittings stay solid
    object.updateMatrixWorld(true)
    const p = new THREE.Vector3()
    let lo = Y0, hi = Y0 + H          // how far the solid ends reach into the barrel
    const meshes: THREE.Mesh[] = []
    object.traverse(o => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh) })
    add(object)
    for (const mesh of meshes) {
      const g = mesh.geometry, pos = g.getAttribute('position'), index = g.getIndex()
      if (!index) continue
      const inBarrel = new Uint8Array(pos.count), onShell = new Uint8Array(pos.count), ys = new Float32Array(pos.count)
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
        ys[i] = p.y
        onShell[i] = Math.hypot(p.x, p.z) < R * 1.05 ? 1 : 0
        inBarrel[i] = onShell[i] && p.y > Y0 + 0.04 && p.y < Y0 + H - 0.04 ? 1 : 0
      }
      const glassIdx: number[] = [], solidIdx: number[] = []
      for (let i = 0; i < index.count; i += 3) {
        const tri = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
        const inside = tri.filter(v => inBarrel[v]).length
        if (inside === 3) { glassIdx.push(...tri); continue }
        solidIdx.push(...tri)
        // a solid triangle of the wall that pokes into the barrel: remember how far
        if (inside && tri.every(v => onShell[v])) for (const v of tri) if (inBarrel[v]) { if (ys[v] < Y0 + H / 2) lo = Math.max(lo, ys[v]); else hi = Math.min(hi, ys[v]) }
      }
      const glassGeo = new THREE.BufferGeometry()
      for (const name of Object.keys(g.attributes)) glassGeo.setAttribute(name, g.getAttribute(name))
      glassGeo.setIndex(glassIdx)
      g.setIndex(solidIdx)
      const glassMat = (mesh.material as THREE.MeshStandardMaterial).clone()
      Object.assign(glassMat, { transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide })
      const glass = new THREE.Mesh(glassGeo, glassMat)
      glass.castShadow = true
      mesh.add(glass)
    }
    // a steel band at each end of the barrel covers the uneven edge that leaves
    lo = Math.min(lo, Y0 + 0.3); hi = Math.max(hi, Y0 + H - 0.3)
    for (const [from, to] of [[Y0 - 0.03, lo + 0.025], [hi - 0.025, Y0 + H + 0.03]]) {
      const profile = [[R * 0.99, from], [R * 1.022, from], [R * 1.022, to], [R * 0.99, to]].map(([x, y]) => new THREE.Vector2(x, y))
      add(new THREE.Mesh(new THREE.LatheGeometry(profile, 64), new THREE.MeshStandardMaterial({ color: 0xc6cad0, metalness: 0.35, roughness: 0.5, side: THREE.DoubleSide })))
    }
  } else {
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(R, R, H, 48, 1, true),
      new THREE.MeshPhysicalMaterial({ color: STEEL, metalness: 0.7, roughness: 0.28, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false }))
    shell.position.set(0, Y0 + H / 2, 0)
    scene.add(shell)
    for (const [y, flip] of [[Y0 + H, false], [Y0, true]] as [number, boolean][]) {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(R, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2), mat(STEEL, 0.75, 0.3))
      cap.scale.y = 0.45
      if (flip) cap.rotation.x = Math.PI
      cap.position.set(0, y, 0)
      add(cap)
    }
    for (const y of [Y0 + 0.02, Y0 + H - 0.02]) { const ring = add(new THREE.Mesh(new THREE.TorusGeometry(R + 0.01, 0.035, 12, 64), mat(STEEL, 0.8, 0.3))); ring.rotation.x = Math.PI / 2; ring.position.y = y }
    for (const a of [0.6, 2.2, 3.8, 5.4]) add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, Y0 - 0.1, 10), mat(FRAME, 0.4, 0.6))).position.set(Math.cos(a) * (R - 0.08), (Y0 - 0.1) / 2 + 0.1, Math.sin(a) * (R - 0.08))
  }
  const liquid = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.04, R - 0.04, 1, 48), new THREE.MeshStandardMaterial({ color: OIL, roughness: 0.35, metalness: 0.1 }))
  scene.add(liquid)
  const surface = new THREE.Mesh(new THREE.CircleGeometry(R - 0.04, 48), new THREE.MeshStandardMaterial({ color: 0x9a876a, roughness: 0.2, metalness: 0.2 }))
  surface.rotation.x = -Math.PI / 2
  scene.add(surface)
  const mark = (color: number) => { const m = new THREE.Mesh(new THREE.TorusGeometry(R + 0.03, 0.014, 8, 64), new THREE.MeshBasicMaterial({ color })); m.rotation.x = Math.PI / 2; scene.add(m); return m }
  const startMark = mark(0xff8a3d), stopMark = mark(0xff8a3d)
  const hhLamp = add(new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), new THREE.MeshStandardMaterial({ color: 0x3a3f46, emissive: 0x000000 })))
  hhLamp.position.set(R + 0.1, Y0 + H * 0.95, 0)
  /** A short flanged nozzle where a pipe goes through the drum's wall. */
  const nozzle = (side: -1 | 1, y: number, radius: number) => {
    const g = new THREE.Group()
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.2, radius * 1.2, 0.2, 20), mat(STEEL, 0.6, 0.4))
    const flange = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.85, radius * 1.85, 0.05, 24), mat(STEEL, 0.6, 0.4))
    neck.rotation.z = flange.rotation.z = Math.PI / 2
    neck.position.x = side * (R + 0.04); flange.position.x = side * (R + 0.14)
    g.add(neck, flange)
    g.position.y = y
    add(g)
  }

  // ── pipes ──
  const flowMats: { m: THREE.MeshStandardMaterial; flow: () => number }[] = []
  function pipe(points: [number, number, number][], radius: number, flow?: () => number) {
    let material: THREE.MeshStandardMaterial
    if (flow) {
      material = new THREE.MeshStandardMaterial({ color: PIPE, metalness: 0.45, roughness: 0.5, emissive: 0xffa040, emissiveMap: flowTexture(), emissiveIntensity: 0 })
    } else material = mat(PIPE)
    const g = new THREE.Group()
    for (let i = 0; i < points.length; i++) {
      const p = new THREE.Vector3(...points[i])
      const elbow = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.04, 16, 12), mat(PIPE))
      elbow.position.copy(p)
      g.add(elbow)
      if (i === 0) continue
      const a = new THREE.Vector3(...points[i - 1])
      const len = a.distanceTo(p)
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 20), material)
      seg.position.copy(a).add(p).multiplyScalar(0.5)
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.clone().sub(a).normalize())
      // the stripes repeat every 0.4 m whatever the length of the piece
      if (flow) { const m2 = material.clone(); m2.emissiveMap = material.emissiveMap!.clone(); m2.emissiveMap.repeat.set(1, len / 0.45); m2.emissiveMap.needsUpdate = true; seg.material = m2; flowMats.push({ m: m2, flow }) }
      g.add(seg)
    }
    return add(g)
  }
  const inFlow = () => st.inflow / 120
  const outA = () => (st.pumps[0].running ? 1 : 0), outB = () => (st.pumps[1].running ? 1 : 0)
  const outFlow = () => st.outflow / 160

  // ── the inlet line and its shutdown valve ──
  const INLET_Y = Y0 + H * 0.84, INLET_R = 0.11, VALVE_X = -2.4
  // `valveEnds` is where the pipes meet the valve's two flanges; `valveTop` is the top of its actuator
  let valveEnds: [number, number] = [VALVE_X - 0.35, VALVE_X + 0.35], valveTop = INLET_Y + 0.87
  const valveGlow: THREE.MeshStandardMaterial[] = []      // these turn red while the valve is shut
  if (valvePart) {
    const { object, pts, box } = valvePart
    const len = box.max.x - box.min.x
    // the flange at one end gives the line of the pipe, the neck behind it the width of the pipe
    const axis = among(pts, p => p.x < box.min.x + len * 0.03).getCenter(new THREE.Vector3())
    const neck = among(pts, p => p.x > box.min.x + len * 0.08 && p.x < box.min.x + len * 0.2)
    const k = INLET_R / ((neck.max.y - neck.min.y) / 2)
    object.scale.setScalar(k)
    object.position.set(VALVE_X - (box.min.x + box.max.x) / 2 * k, INLET_Y - axis.y * k, -axis.z * k)
    valveEnds = [VALVE_X - len * k / 2, VALVE_X + len * k / 2]
    valveTop = INLET_Y + (box.max.y - axis.y) * k
    // its own copy of the materials, so that only this valve glows
    object.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { const own = (m.material as THREE.MeshStandardMaterial).clone(); m.material = own; valveGlow.push(own) } })
    add(object)
  } else {
    const valve = new THREE.Group()
    valve.position.set(VALVE_X, INLET_Y, 0)
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.24, 24, 16), mat(BLUE, 0.4, 0.4))
    valveGlow.push(body.material as THREE.MeshStandardMaterial)
    valve.add(body)
    for (const x of [-0.3, 0.3]) { const f = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.06, 20), mat(PIPE)); f.rotation.z = Math.PI / 2; f.position.x = x; valve.add(f) }
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.4, 10), mat(FRAME)); stem.position.y = 0.4; valve.add(stem)
    const actuator = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.3, 24), mat(0xd7dce2, 0.3, 0.5)); actuator.position.y = 0.72; valve.add(actuator)
    add(valve)
  }
  // a lamp on top of the actuator: green while open, red while shut
  const valveLamp = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 12), new THREE.MeshStandardMaterial({ color: 0x22c55e }))
  valveLamp.position.set(VALVE_X, valveTop + 0.09, 0)
  scene.add(valveLamp)
  pipe([[INLET_X, -0.1, 0], [INLET_X, INLET_Y, 0], [valveEnds[0], INLET_Y, 0]], INLET_R, inFlow)
  pipe([[valveEnds[1], INLET_Y, 0], [-R - 0.14, INLET_Y, 0]], INLET_R, inFlow)
  nozzle(-1, INLET_Y, INLET_R)

  // ── the pumps and the lines to and from them ──
  // A pump stands at PUMP_X. `suction` and `discharge` are where the pipes meet it, measured from
  // that place: the end of the suction nozzle and the top of the discharge nozzle. `foot` is the
  // space the pump takes up.
  const NOZZLE_X = -0.25
  let suction = new THREE.Vector3(-0.12, 0.72, 0), discharge = new THREE.Vector3(0, 1.18, 0)
  let foot = new THREE.Box3(new THREE.Vector3(-0.3, 0, -0.3), new THREE.Vector3(1.2, 1.18, 0.3))
  if (pumpPart) {
    const { object, pts, box } = pumpPart
    // the nozzles are found from the shape itself: the points nearest the drum, and the highest ones
    const s = among(pts, q => q.x < box.min.x + 0.04).getCenter(new THREE.Vector3())
    const d = among(pts, q => q.y > box.max.y - 0.04).getCenter(new THREE.Vector3())
    // it stands on its base, its suction nozzle at NOZZLE_X and on the pump's own line
    const shift = new THREE.Vector3(NOZZLE_X - box.min.x, -box.min.y, -s.z)
    object.position.copy(shift)
    suction = new THREE.Vector3(box.min.x, s.y, s.z).add(shift)
    discharge = new THREE.Vector3(d.x, box.max.y, d.z).add(shift)
    foot = box.clone().translate(shift)
  }
  // The suction line runs level at the height of the pumps' nozzles. It leaves the drum through
  // the side of the barrel when that is high enough, and through the bottom head otherwise.
  const lineY = SKID_TOP + suction.y
  if (lineY >= Y0 + 0.12) { nozzle(1, lineY, 0.1); pipe([[R + 0.14, lineY, 0], [1.5, lineY, 0]], 0.1, outFlow) }
  else pipe([[0, Y0, 0], [0, lineY, 0], [1.5, lineY, 0]], 0.1, outFlow)
  pipe([[1.5, lineY, -1.0], [1.5, lineY, 1.0]], 0.1)
  const riserX = PUMP_X + discharge.x, riserY = SKID_TOP + discharge.y
  const HEADER_Y = Math.max(1.9, riserY + 0.5)
  for (const [z, flow] of [[-1.0, outA], [1.0, outB]] as [number, () => number][]) {
    pipe([[1.5, lineY, z], [PUMP_X + suction.x, lineY, z]], 0.09, flow)
    pipe([[riserX, riserY, z + discharge.z], [riserX, HEADER_Y, z + discharge.z], [riserX, HEADER_Y, 0]], 0.08, flow)
  }
  pipe([[riserX, HEADER_Y, 0], [OUTLET_X, HEADER_Y, 0], [OUTLET_X, -0.1, 0]], 0.1, outFlow)

  interface PumpView { group: THREE.Group; beacon: THREE.Mesh; body: THREE.Object3D; index: 0 | 1 }
  const builtInPump = () => {
    const g = new THREE.Group()
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.12, 0.6), mat(BLUE, 0.3, 0.5)); base.position.set(0.45, 0.3, 0); g.add(base)
    const volute = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.24, 28), mat(BLUE, 0.35, 0.45)); volute.rotation.z = Math.PI / 2; volute.position.set(0, 0.72, 0); g.add(volute)
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.36, 16), mat(BLUE, 0.35, 0.45)); top.position.set(0, 1.0, 0); g.add(top)
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.72, 24), mat(0x8b95a1, 0.5, 0.5)); motor.rotation.z = Math.PI / 2; motor.position.set(0.72, 0.72, 0); g.add(motor)
    const coupling = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.3, 12), mat(0xf5b301, 0.3, 0.5)); coupling.rotation.z = Math.PI / 2; coupling.position.set(0.24, 0.72, 0); g.add(coupling)
    for (let i = 0; i < 6; i++) { const fin = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.02, 0.5), mat(0x7b8591, 0.5, 0.5)); fin.position.set(0.72, 0.56 + i * 0.065, 0); g.add(fin) }
    const feet = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.24, 0.5), mat(FRAME, 0.4, 0.6)); feet.position.set(0.45, 0.12, 0); g.add(feet)
    return g
  }
  const pumps: PumpView[] = ([0, 1] as const).map(i => {
    const group = add(new THREE.Group())
    group.position.set(PUMP_X, SKID_TOP, i === 0 ? -1.0 : 1.0)
    // `body` is what hums while the pump runs; the model keeps its own place inside it
    const body = new THREE.Group()
    body.add(pumpPart ? pumpPart.object.clone(true) : builtInPump())
    group.add(body)
    group.traverse(x => { if ((x as THREE.Mesh).isMesh) { x.castShadow = true; x.receiveShadow = true; x.userData.pump = i } })
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), new THREE.MeshStandardMaterial({ color: 0x3a3f46 }))
    beacon.position.set(foot.max.x + 0.12, 1.5, 0)
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.5, 8), mat(FRAME)); pole.position.set(foot.max.x + 0.12, 0.75, 0)
    group.add(beacon, pole)
    return { group, beacon, body, index: i }
  })

  // ── pipe supports ──
  const support = (x: number, pipeY: number, radius: number) => {
    if (!supportPart) { add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, pipeY, 10), mat(FRAME, 0.4, 0.6))).position.set(x, pipeY / 2, 0); return }
    const { box } = supportPart, h = box.max.y - box.min.y, c = box.getCenter(new THREE.Vector3())
    // where the pipe lies in this model's U-bolt and how wide the U-bolt is, as shares of its height
    const PIPE_AT = 0.937, BORE = 0.055
    // wide enough for the pipe, and as tall as the pipe is high
    const wide = radius / (BORE * h), tall = pipeY / (PIPE_AT * h)
    const o = supportPart.object.clone(true)
    o.scale.set(wide, tall, wide)
    o.position.set(x - c.x * wide, -box.min.y * tall, -c.z * wide)
    add(o)
  }
  support(-4.4, INLET_Y, INLET_R)
  for (const x of [5.2, 6.2]) support(x, HEADER_Y, 0.1)

  // ── labels: plain HTML placed over the picture ──
  const label = (cls = '') => { const el = document.createElement('div'); el.className = 'gw-3d-label ' + cls; labelLayer.append(el); return el }
  const pumpLabelX = PUMP_X + (foot.min.x + foot.max.x) / 2 + 0.3
  const labels = [
    { el: label('big'), at: new THREE.Vector3(0, Y0 + H + 0.75, 0), text: () => `V-100 · ${st.level.toFixed(1)} %` },
    { el: label(), at: new THREE.Vector3(-4.0, INLET_Y + 0.5, 0), text: () => `From wells · ${st.inflow.toFixed(0)} m3/h` },
    { el: label(), at: new THREE.Vector3(VALVE_X, valveTop + 0.5, 0), text: () => `SDV-100 · ${st.valve > 0.5 ? 'open' : 'SHUT'}`, bad: () => st.valve <= 0.5 },
    { el: label(), at: new THREE.Vector3(5.2, HEADER_Y + 0.45, 0), text: () => `To treatment · ${st.outflow.toFixed(0)} m3/h · ${st.pressure.toFixed(1)} bar` },
    { el: label(), at: new THREE.Vector3(pumpLabelX, riserY + 0.3, -1.0), text: () => `P-101A · ${pumpText(0)}`, bad: () => st.pumps[0].tripped, good: () => st.pumps[0].running },
    { el: label(), at: new THREE.Vector3(pumpLabelX, riserY + 0.3, 1.0), text: () => `P-101B · ${pumpText(1)}`, bad: () => st.pumps[1].tripped, good: () => st.pumps[1].running },
  ] as { el: HTMLElement; at: THREE.Vector3; text: () => string; bad?: () => boolean; good?: () => boolean; half?: number }[]
  const pumpText = (i: 0 | 1) => (st.pumps[i].tripped ? 'TRIPPED' : st.pumps[i].running ? 'running' : st.pumps[i].cmd ? 'starting' : 'stopped')

  // clicking a pump trips or resets it
  const ray = new THREE.Raycaster()
  let downAt = { x: 0, y: 0 }
  renderer.domElement.addEventListener('pointerdown', e => { downAt = { x: e.clientX, y: e.clientY } })
  renderer.domElement.addEventListener('pointerup', e => {
    if (!opts.onTrip || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) return
    const r = renderer.domElement.getBoundingClientRect()
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
    const hit = ray.intersectObjects(pumps.map(p => p.group), true)[0]
    const idx = hit?.object.userData.pump
    if (idx === 0 || idx === 1) opts.onTrip(idx)
  })
  if (opts.onTrip) renderer.domElement.style.cursor = 'grab'

  let w = 0, h = 0, raf = 0, last = performance.now(), dead = false
  const tmp = new THREE.Vector3()
  const frame = (now: number) => {
    if (dead) return
    raf = requestAnimationFrame(frame)
    const dt = Math.min(0.1, (now - last) / 1000)
    last = now
    const cw = wrap.clientWidth, ch = wrap.clientHeight
    if (cw !== w || ch !== h) {
      w = cw; h = ch
      renderer.setSize(w, h, false)
      camera.aspect = w / Math.max(1, h)
      // a narrow picture gets a wider lens, so that the whole station stays in view
      camera.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(19)) * 1.75 / camera.aspect)), 38, 64)
      camera.updateProjectionMatrix()
    }
    if (!w || !h) return
    // the scene follows the live values
    const lv = Math.max(0.005, Math.min(1, st.level / 100)) * H
    liquid.scale.y = lv
    liquid.position.set(0, Y0 + lv / 2, 0)
    surface.position.set(0, Y0 + lv + 0.001, 0)
    startMark.visible = st.startLevel !== undefined; stopMark.visible = st.stopLevel !== undefined
    if (st.startLevel !== undefined) startMark.position.y = Y0 + (st.startLevel / 100) * H
    if (st.stopLevel !== undefined) stopMark.position.y = Y0 + (st.stopLevel / 100) * H
    ;(hhLamp.material as THREE.MeshStandardMaterial).emissive.setHex(st.hh ? 0xff2a2a : 0x000000)
    const shut = st.valve <= 0.5
    const lamp = valveLamp.material as THREE.MeshStandardMaterial
    lamp.color.setHex(shut ? 0xef4444 : 0x22c55e)
    lamp.emissive.setHex(shut ? 0xb91c1c : 0x15803d)
    for (const m of valveGlow) m.emissive.setHex(shut ? 0x7f1d1d : 0x000000)
    for (const f of flowMats) {
      const q = Math.max(0, Math.min(1.5, f.flow()))
      if (f.m.emissiveMap) f.m.emissiveMap.offset.y -= q * dt * 1.8
      f.m.emissiveIntensity += (Math.min(1, q * 1.4) * 1.5 - f.m.emissiveIntensity) * Math.min(1, dt * 4)
    }
    for (const p of pumps) {
      const s = st.pumps[p.index]
      const m = p.beacon.material as THREE.MeshStandardMaterial
      m.color.setHex(s.tripped ? 0xef4444 : s.running ? 0x22c55e : 0x3a3f46)
      m.emissive.setHex(s.tripped ? (Math.floor(now / 400) % 2 ? 0xff2a2a : 0x330000) : s.running ? 0x16a34a : 0x000000)
      p.body.position.y = s.running ? Math.sin(now / 18 + p.index) * 0.004 : 0   // a running pump hums
    }
    site.update(now, dt, st.inflow / 50)
    controls.update()
    renderer.render(scene, camera)
    renderer.domElement.style.visibility = ''
    // from far off the small labels would pile up on each other: only the drum keeps its label
    const far = camera.position.distanceTo(controls.target) > 27
    for (const l of labels) {
      tmp.copy(l.at).project(camera)
      const visible = tmp.z < 1 && (!far || l.el.classList.contains('big'))
      l.el.style.display = visible ? '' : 'none'
      const text = l.text()
      if (l.el.textContent !== text) { l.el.textContent = text; l.half = 0 }
      if (!l.half && visible) l.half = l.el.offsetWidth / 2
      // a label near the edge of the picture stays whole
      const x = Math.max((l.half ?? 0) + 6, Math.min(w - (l.half ?? 0) - 6, (tmp.x + 1) / 2 * w))
      l.el.style.transform = `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${((1 - tmp.y) / 2 * h).toFixed(1)}px)`
      l.el.classList.toggle('bad', !!l.bad?.())
      l.el.classList.toggle('good', !!l.good?.())
    }
  }
  // the light theme shows the station by day, the dark theme at dusk with its lights on
  const dark = () => { const t = document.documentElement.getAttribute('data-theme'); return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches) }
  const sky = () => site.setDusk(dark())
  sky()
  const themeWatch = new MutationObserver(sky)
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  raf = requestAnimationFrame(frame)
  return {
    render() { /* the view runs its own loop */ },
    destroy() {
      dead = true
      themeWatch.disconnect()
      site.dispose()
      cancelAnimationFrame(raf)
      controls.dispose()
      renderer.dispose()
      scene.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const mm = m.material as THREE.Material | THREE.Material[]; (Array.isArray(mm) ? mm : [mm]).forEach(x => x.dispose()) } })
      wrap.remove()
    },
  }
}
