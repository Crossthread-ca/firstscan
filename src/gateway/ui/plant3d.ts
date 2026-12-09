// The pump station in 3D: the drum with its liquid level, the inlet valve, the
// two pumps and the pipework, driven by the same live values as the 2D screen.
// Loaded on demand, so pages that never open it do not pay for the 3D library.

import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { BatteryState } from '../../scenes/battery'

export interface Plant3dOptions {
  /** Called when someone clicks a pump (to trip or reset it). */
  onTrip?: (pump: 0 | 1) => void
  /** Models to use instead of the built-in shapes. */
  models?: { pump?: string; valve?: string }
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

export async function mountPlant3d(host: HTMLElement, st: BatteryState, opts: Plant3dOptions = {}) {
  const wrap = document.createElement('div')
  wrap.className = 'gw-3d'
  const labelLayer = document.createElement('div')
  labelLayer.className = 'gw-3d-labels'
  host.append(wrap)
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  wrap.append(renderer.domElement, labelLayer)

  const scene = new THREE.Scene()
  // soft surroundings for the metal to reflect
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  scene.environmentIntensity = 0.55
  const camera = new THREE.PerspectiveCamera(38, 2, 0.1, 200)
  camera.position.set(6.4, 4.6, 8.6)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(1.0, 1.1, 0)
  controls.enableDamping = true
  controls.maxPolarAngle = Math.PI * 0.49
  controls.minDistance = 4; controls.maxDistance = 22
  controls.autoRotate = true; controls.autoRotateSpeed = 0.35
  controls.addEventListener('start', () => { controls.autoRotate = false })

  // light: a low warm sun and a cool sky, like early evening
  scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x5a5044, 1.15))
  const sun = new THREE.DirectionalLight(0xffe2b8, 2.4)
  sun.position.set(-6, 9, 5)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 30 })
  sun.shadow.bias = -0.0005
  scene.add(sun)

  const mat = (color: number, metalness = 0.55, roughness = 0.45) => new THREE.MeshStandardMaterial({ color, metalness, roughness })
  const add = <T extends THREE.Object3D>(o: T, parent: THREE.Object3D = scene): T => { parent.add(o); o.traverse(x => { if ((x as THREE.Mesh).isMesh) { x.castShadow = true; x.receiveShadow = true } }); return o }

  // ground and skid
  const ground = new THREE.Mesh(new THREE.CircleGeometry(90, 64), new THREE.MeshStandardMaterial({ color: 0x8b8578, roughness: 1, metalness: 0 }))
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(ground)
  const skid = add(new THREE.Group())
  for (const z of [-1.6, 1.6]) add(new THREE.Mesh(new THREE.BoxGeometry(6.7, 0.16, 0.16), mat(FRAME, 0.4, 0.6)), skid).position.set(1.4, 0.08, z)
  for (const x of [-1.85, 0.3, 2.2, 4.67]) add(new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 3.2), mat(FRAME, 0.4, 0.6)), skid).position.set(x, 0.08, 0)

  // ── the drum: a see-through shell with the liquid inside ──
  const R = 0.62, H = 2.3, Y0 = 0.62
  const shellMat = new THREE.MeshPhysicalMaterial({ color: STEEL, metalness: 0.7, roughness: 0.28, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false })
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(R, R, H, 48, 1, true), shellMat)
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
  const liquid = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.04, R - 0.04, 1, 48), new THREE.MeshStandardMaterial({ color: OIL, roughness: 0.35, metalness: 0.1 }))
  scene.add(liquid)
  const surface = new THREE.Mesh(new THREE.CircleGeometry(R - 0.04, 48), new THREE.MeshStandardMaterial({ color: 0x9a876a, roughness: 0.2, metalness: 0.2 }))
  surface.rotation.x = -Math.PI / 2
  scene.add(surface)
  const mark = (color: number) => { const m = new THREE.Mesh(new THREE.TorusGeometry(R + 0.03, 0.014, 8, 64), new THREE.MeshBasicMaterial({ color })); m.rotation.x = Math.PI / 2; scene.add(m); return m }
  const startMark = mark(0xff8a3d), stopMark = mark(0xff8a3d)
  const hhLamp = add(new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), new THREE.MeshStandardMaterial({ color: 0x3a3f46, emissive: 0x000000 })))
  hhLamp.position.set(R + 0.1, Y0 + H * 0.95, 0)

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
  pipe([[-5.2, 2.55, 0], [-2.75, 2.55, 0]], 0.11, inFlow)
  pipe([[-2.05, 2.55, 0], [-R - 0.02, 2.55, 0]], 0.11, inFlow)
  // ── the pump: a loaded model when there is one, simple shapes otherwise ──
  // A pump stands at PUMP_X. `suction` and `discharge` are where the pipes meet it, measured from
  // that place: the end of the suction nozzle and the top of the discharge nozzle. `foot` is the
  // space the pump takes up.
  const PUMP_X = 2.55, SKID_TOP = 0.16, NOZZLE_X = -0.25
  let pumpModel: THREE.Object3D | null = null
  let suction = new THREE.Vector3(-0.12, 0.72, 0), discharge = new THREE.Vector3(0, 1.18, 0)
  let foot = new THREE.Box3(new THREE.Vector3(-0.3, 0, -0.3), new THREE.Vector3(1.2, 1.18, 0.3))
  if (opts.models?.pump) {
    try {
      const model = (await new GLTFLoader().loadAsync(opts.models.pump)).scene
      // the model has its pump end at +x; here the suction comes from -x
      model.rotation.y = Math.PI
      const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3())
      model.scale.setScalar(1.9 / Math.max(size.x, size.z))
      model.updateMatrixWorld(true)
      // the nozzles are found from the shape itself: the points nearest the drum, and the highest ones
      const pts: THREE.Vector3[] = []
      model.traverse(o => {
        const pos = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry.getAttribute('position') : null
        if (pos) for (let i = 0; i < pos.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld))
      })
      const box = new THREE.Box3().setFromPoints(pts)
      const middle = (keep: (q: THREE.Vector3) => boolean) => new THREE.Box3().setFromPoints(pts.filter(keep)).getCenter(new THREE.Vector3())
      const s = middle(q => q.x < box.min.x + 0.04), d = middle(q => q.y > box.max.y - 0.04)
      // it stands on its base, its suction nozzle at NOZZLE_X and on the pump's own line
      const shift = new THREE.Vector3(NOZZLE_X - box.min.x, -box.min.y, -s.z)
      model.position.copy(shift)
      suction = new THREE.Vector3(box.min.x, s.y, s.z).add(shift)
      discharge = new THREE.Vector3(d.x, box.max.y, d.z).add(shift)
      foot = box.clone().translate(shift)
      pumpModel = model
    } catch { pumpModel = null }
  }
  // The suction line leaves the drum just above its bottom seam. A pump whose nozzle sits lower
  // than that stands on a plinth.
  const lineY = Math.max(Y0 + 0.14, SKID_TOP + suction.y)
  const plinth = lineY - SKID_TOP - suction.y
  const pumpY = SKID_TOP + plinth
  const riserX = PUMP_X + discharge.x, riserY = pumpY + discharge.y
  const HEADER_Y = Math.max(1.9, riserY + 0.5)
  pipe([[R, lineY, 0], [1.5, lineY, 0]], 0.1, outFlow)
  pipe([[1.5, lineY, -1.0], [1.5, lineY, 1.0]], 0.1)
  for (const [z, flow] of [[-1.0, outA], [1.0, outB]] as [number, () => number][]) {
    pipe([[1.5, lineY, z], [PUMP_X + suction.x, lineY, z]], 0.09, flow)
    pipe([[riserX, riserY, z + discharge.z], [riserX, HEADER_Y, z + discharge.z], [riserX, HEADER_Y, 0]], 0.08, flow)
  }
  pipe([[riserX, HEADER_Y, 0], [6.4, HEADER_Y, 0]], 0.1, outFlow)
  for (const x of [5.2, 6.2]) add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, HEADER_Y, 10), mat(FRAME, 0.4, 0.6))).position.set(x, HEADER_Y / 2, 0)
  add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.55, 10), mat(FRAME, 0.4, 0.6))).position.set(-4.4, 1.27, 0)

  // ── inlet shutdown valve ──
  const valve = add(new THREE.Group())
  valve.position.set(-2.4, 2.55, 0)
  const valveBody = new THREE.Mesh(new THREE.SphereGeometry(0.24, 24, 16), new THREE.MeshStandardMaterial({ color: 0x22c55e, metalness: 0.4, roughness: 0.4 }))
  valve.add(valveBody)
  for (const x of [-0.3, 0.3]) { const f = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.06, 20), mat(PIPE)); f.rotation.z = Math.PI / 2; f.position.x = x; valve.add(f) }
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.4, 10), mat(FRAME)); stem.position.y = 0.4; valve.add(stem)
  const actuator = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.3, 24), mat(0xd7dce2, 0.3, 0.5)); actuator.position.y = 0.72; valve.add(actuator)
  valve.traverse(x => { if ((x as THREE.Mesh).isMesh) { x.castShadow = true } })

  // ── the two pumps ──
  interface PumpView { group: THREE.Group; beacon: THREE.Mesh; body: THREE.Object3D; index: 0 | 1 }
  const builtInPump = () => {
    const g = new THREE.Group()
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.12, 0.6), mat(BLUE, 0.3, 0.5)); base.position.set(0.45, 0.3, 0); g.add(base)
    const volute = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.24, 28), mat(BLUE, 0.35, 0.45)); volute.rotation.z = Math.PI / 2; volute.position.set(0, 0.72, 0); g.add(volute)
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.36, 16), mat(BLUE, 0.35, 0.45)); nozzle.position.set(0, 1.0, 0); g.add(nozzle)
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.72, 24), mat(0x8b95a1, 0.5, 0.5)); motor.rotation.z = Math.PI / 2; motor.position.set(0.72, 0.72, 0); g.add(motor)
    const coupling = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.3, 12), mat(0xf5b301, 0.3, 0.5)); coupling.rotation.z = Math.PI / 2; coupling.position.set(0.24, 0.72, 0); g.add(coupling)
    for (let i = 0; i < 6; i++) { const fin = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.02, 0.5), mat(0x7b8591, 0.5, 0.5)); fin.position.set(0.72, 0.56 + i * 0.065, 0); g.add(fin) }
    const feet = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.24, 0.5), mat(FRAME, 0.4, 0.6)); feet.position.set(0.45, 0.12, 0); g.add(feet)
    return g
  }
  const pumps: PumpView[] = ([0, 1] as const).map(i => {
    const group = add(new THREE.Group())
    group.position.set(PUMP_X, pumpY, i === 0 ? -1.0 : 1.0)
    // `body` is what hums while the pump runs; the model keeps its own place inside it
    const body = new THREE.Group()
    body.add(pumpModel ? pumpModel.clone(true) : builtInPump())
    group.add(body)
    if (plinth > 0.01) {
      const block = new THREE.Mesh(new THREE.BoxGeometry(foot.max.x - foot.min.x - 0.35, plinth, foot.max.z - foot.min.z + 0.1), mat(0xa3a199, 0.05, 0.9))
      block.position.set((foot.min.x + foot.max.x) / 2 + 0.2, -plinth / 2, (foot.min.z + foot.max.z) / 2)
      group.add(block)
    }
    group.traverse(x => { if ((x as THREE.Mesh).isMesh) { x.castShadow = true; x.receiveShadow = true; x.userData.pump = i } })
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), new THREE.MeshStandardMaterial({ color: 0x3a3f46 }))
    beacon.position.set(foot.max.x + 0.12, 1.5, 0)
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.5 + plinth, 8), mat(FRAME)); pole.position.set(foot.max.x + 0.12, (1.5 - plinth) / 2, 0)
    group.add(beacon, pole)
    return { group, beacon, body, index: i }
  })

  // ── labels: plain HTML placed over the picture ──
  const label = (cls = '') => { const el = document.createElement('div'); el.className = 'gw-3d-label ' + cls; labelLayer.append(el); return el }
  const labels = [
    { el: label('big'), at: new THREE.Vector3(0, Y0 + H + 0.75, 0), text: () => `V-100 · ${st.level.toFixed(1)} %` },
    { el: label(), at: new THREE.Vector3(-3.9, 3.05, 0), text: () => `From wells · ${st.inflow.toFixed(0)} m3/h` },
    { el: label(), at: new THREE.Vector3(-2.4, 3.75, 0), text: () => `SDV-100 · ${st.valve > 0.5 ? 'open' : 'SHUT'}`, bad: () => st.valve <= 0.5 },
    { el: label(), at: new THREE.Vector3(5.2, HEADER_Y + 0.45, 0), text: () => `To treatment · ${st.outflow.toFixed(0)} m3/h · ${st.pressure.toFixed(1)} bar` },
    { el: label(), at: new THREE.Vector3(PUMP_X + (foot.min.x + foot.max.x) / 2 + 0.3, riserY + 0.3, -1.0), text: () => `P-101A · ${pumpText(0)}`, bad: () => st.pumps[0].tripped, good: () => st.pumps[0].running },
    { el: label(), at: new THREE.Vector3(PUMP_X + (foot.min.x + foot.max.x) / 2 + 0.3, riserY + 0.3, 1.0), text: () => `P-101B · ${pumpText(1)}`, bad: () => st.pumps[1].tripped, good: () => st.pumps[1].running },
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
    if (cw !== w || ch !== h) { w = cw; h = ch; renderer.setSize(w, h, false); camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix() }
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
    ;(valveBody.material as THREE.MeshStandardMaterial).color.setHex(st.valve > 0.5 ? 0x22c55e : 0xef4444)
    actuator.rotation.y = (1 - st.valve) * Math.PI / 2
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
    controls.update()
    renderer.render(scene, camera)
    for (const l of labels) {
      tmp.copy(l.at).project(camera)
      const visible = tmp.z < 1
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
  // far ground fades into the colour the page paints at the horizon
  const dark = () => { const t = document.documentElement.getAttribute('data-theme'); return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches) }
  const sky = () => { scene.fog = new THREE.Fog(dark() ? 0x6b5a4a : 0xd6d0c2, 14, 60); sun.intensity = dark() ? 1.5 : 2.4 }
  sky()
  const themeWatch = new MutationObserver(sky)
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  raf = requestAnimationFrame(frame)
  return {
    render() { /* the view runs its own loop */ },
    destroy() {
      dead = true
      themeWatch.disconnect()
      pmrem.dispose()
      cancelAnimationFrame(raf)
      controls.dispose()
      renderer.dispose()
      scene.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const mm = m.material as THREE.Material | THREE.Material[]; (Array.isArray(mm) ? mm : [mm]).forEach(x => x.dispose()) } })
      wrap.remove()
    },
  }
}
