/**
 * Fleet renderer facade. Owns WebGL, animation loop, camera controls, picking,
 * texture loading and cleanup. Simulation truth (positions/events) comes only
 * from FleetSim; trails come from TrailHistory samples of rendered positions.
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { type DroneCategory, type DropResult, type FleetSnapshot, DROP_ORDER, FleetSim, droneId } from './fleet'
import { DRONE_SCALE, MOTORS, createDarkGeometry, createLedGeometry, createPropDiscGeometry, createPropGeometry, createShellGeometry, propOffset } from './droneModel'
import { FLEET_SIZE, PRESETS, SQUAD_COLORS, WAYPOINTS, type GroundTexture, type PresetId, heightAt, loopXZ, squadAltitude } from './scenarios'
import { buildWorld } from './terrain'
import { TRAIL_SAMPLES, TrailHistory } from './trails'

export type FleetView = 'orbit' | 'top' | 'follow'
export type FleetLayer = 'trails' | 'routes' | 'trees' | 'labels'
export type FleetSpeed = 0.5 | 1 | 2 | 4
export type AssetState = 'pending' | 'loaded' | 'fallback'
export type FleetStatus = FleetSnapshot & {
  playing: boolean
  speed: FleetSpeed
  preset: PresetId
  view: FleetView
  selected: string | null
  frame: number
  fps: number
  trees: number
  assets: Record<GroundTexture | 'drone-shell', AssetState>
}

export type FleetSettings = { preset: PresetId; speed: FleetSpeed; view: FleetView; layers: Record<FleetLayer, boolean> }

export const DEFAULT_FLEET_SETTINGS: FleetSettings = {
  preset: 'forest', speed: 1, view: 'orbit',
  layers: { trails: true, routes: true, trees: true, labels: true },
}

export type FleetScene = {
  play: () => void
  pause: () => void
  reset: () => void
  prepareDemo: (view: FleetView) => { t: number; dropped: string }
  setPreset: (id: PresetId) => void
  setSpeed: (speed: FleetSpeed) => void
  setLayer: (layer: FleetLayer, visible: boolean) => void
  setView: (view: FleetView) => void
  zoom: (direction: 1 | -1) => void
  resetView: () => void
  select: (id: string | null) => void
  dropout: () => DropResult
  dispose: () => void
}

const SKY_TOP = '#5f7f9c'
const HORIZON = '#c4ccce'
const ORBIT_POSITION = new THREE.Vector3(72, 138, 118)
const ORBIT_TARGET = new THREE.Vector3(0, 4, 6)
const STATUS_COLORS: Record<DroneCategory, string> = { active: '#3dff8a', transit: '#ffc23d', out: '#ff4040', reserve: '#58a6ff', staged: '#b0b4b8' }
const ASSET_URL = (name: string) => `/assets/fleet/${name}.webp`

function disposeObject(root: THREE.Object3D, keep: Set<THREE.Texture>) {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const instanced = new Set<THREE.InstancedMesh>()
  root.traverse(object => {
    if (object instanceof THREE.InstancedMesh) instanced.add(object)
    const mesh = object as THREE.Mesh
    if (mesh.geometry) geometries.add(mesh.geometry)
    const material = mesh.material
    if (Array.isArray(material)) material.forEach(entry => materials.add(entry))
    else if (material) materials.add(material)
  })
  instanced.forEach(mesh => mesh.dispose())
  geometries.forEach(geometry => geometry.dispose())
  materials.forEach(material => {
    const map = (material as THREE.MeshStandardMaterial).map
    if (map && !keep.has(map)) map.dispose()
    material.dispose()
  })
}

function fallbackTexture(base: string, spread: number) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const context = canvas.getContext('2d')!
  context.fillStyle = base
  context.fillRect(0, 0, 128, 128)
  let seed = 7
  for (let i = 0; i < 2600; i += 1) {
    seed = (seed * 16807) % 2147483647
    const v = (seed % 1000) / 1000
    context.fillStyle = `rgba(${v > 0.5 ? '255,255,255' : '0,0,0'},${spread * Math.abs(v - 0.5)})`
    context.fillRect((seed >> 3) % 128, (seed >> 10) % 128, 2, 2)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function labelTexture(id: string, color: string) {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 44
  const context = canvas.getContext('2d')!
  context.fillStyle = 'rgba(14,12,18,0.78)'
  context.fillRect(0, 0, 128, 44)
  context.fillStyle = color
  context.fillRect(0, 0, 8, 44)
  context.font = '700 26px ui-monospace, SFMono-Regular, Menlo, monospace'
  context.fillStyle = '#f7f0e2'
  context.textBaseline = 'middle'
  context.fillText(id, 20, 23)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function skyDome() {
  const geometry = new THREE.SphereGeometry(700, 32, 16)
  const p = geometry.attributes.position as THREE.BufferAttribute
  const colors = new Float32Array(p.count * 3)
  const top = new THREE.Color(SKY_TOP), horizon = new THREE.Color(HORIZON), c = new THREE.Color()
  for (let i = 0; i < p.count; i += 1) {
    c.copy(horizon).lerp(top, Math.min(1, Math.max(0, p.getY(i) / 420)))
    colors.set([c.r, c.g, c.b], i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }))
}

export function createFleetScene(
  host: HTMLElement,
  options: { initial: FleetSettings; onUpdate: (status: FleetStatus) => void; onError: (message: string) => void },
): FleetScene {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
  } catch {
    options.onError('WebGL unavailable.')
    throw new Error('WebGL unavailable')
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.domElement.setAttribute('aria-label', 'Fleet 3D view')
  host.append(renderer.domElement)

  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(HORIZON, 170, 460)
  scene.add(skyDome())
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 1600)
  camera.position.copy(ORBIT_POSITION)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = false
  controls.minDistance = 6
  controls.maxDistance = 330
  controls.maxPolarAngle = Math.PI * 0.47
  controls.target.copy(ORBIT_TARGET)

  scene.add(new THREE.HemisphereLight('#e3ecf4', '#4b4934', 1.15))
  const sun = new THREE.DirectionalLight('#fff0d4', 2.7)
  sun.position.set(-90, 130, 60)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, { left: -105, right: 105, top: 105, bottom: -105, near: 10, far: 400 })
  sun.shadow.bias = -0.0006
  sun.shadow.normalBias = 0.35
  scene.add(sun)

  const keep = new Set<THREE.Texture>()
  const assets: FleetStatus['assets'] = { 'forest-floor': 'pending', 'hills-ground': 'pending', 'drone-shell': 'pending' }
  const textures = new Map<string, THREE.Texture>()
  const loader = new THREE.TextureLoader()
  const loadTexture = (name: GroundTexture | 'drone-shell', repeat: number, onReady: (texture: THREE.Texture) => void) => {
    const finish = (texture: THREE.Texture, state: AssetState) => {
      if (disposed) { texture.dispose(); return }
      texture.colorSpace = THREE.SRGBColorSpace
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping
      texture.repeat.set(repeat, repeat)
      texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
      texture.needsUpdate = true
      textures.set(name, texture)
      keep.add(texture)
      assets[name] = state
      onReady(texture)
      if (!initialized) return
      if (!playing) { renderer.render(scene, camera); frame += 1 }
      publish(true)
    }
    loader.load(ASSET_URL(name), texture => finish(texture, 'loaded'), undefined, () => finish(fallbackTexture(name === 'drone-shell' ? '#c9c9c6' : '#6c7148', name === 'drone-shell' ? 0.1 : 0.5), 'fallback'))
  }

  const shellMaterial = new THREE.MeshStandardMaterial({ color: '#d7d6d2', roughness: 0.62, metalness: 0.05 })
  const darkMaterial = new THREE.MeshStandardMaterial({ color: '#1d1f22', roughness: 0.45, metalness: 0.55 })
  const propMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.1, side: THREE.DoubleSide })
  const discMaterial = new THREE.MeshBasicMaterial({ color: '#30343a', transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide })
  const ledMaterial = new THREE.MeshBasicMaterial({ toneMapped: false })
  const shellMesh = new THREE.InstancedMesh(createShellGeometry(), shellMaterial, FLEET_SIZE)
  const darkMesh = new THREE.InstancedMesh(createDarkGeometry(), darkMaterial, FLEET_SIZE)
  const ledMesh = new THREE.InstancedMesh(createLedGeometry(), ledMaterial, FLEET_SIZE)
  const propMesh = new THREE.InstancedMesh(createPropGeometry(), propMaterial, FLEET_SIZE * MOTORS.length)
  const discMesh = new THREE.InstancedMesh(createPropDiscGeometry(), discMaterial, FLEET_SIZE * MOTORS.length)
  const pickMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1.9, 8, 6), new THREE.MeshBasicMaterial({ visible: false }), FLEET_SIZE)
  const droneMeshes = [shellMesh, darkMesh, ledMesh, propMesh, discMesh, pickMesh]
  droneMeshes.forEach(mesh => { mesh.frustumCulled = false; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage) })
  shellMesh.castShadow = darkMesh.castShadow = propMesh.castShadow = true
  scene.add(...droneMeshes)
  loadTexture('drone-shell', 1, texture => { shellMaterial.map = texture; shellMaterial.needsUpdate = true })

  const selection = new THREE.Group()
  const selectionRing = new THREE.Mesh(new THREE.TorusGeometry(2.3, 0.07, 6, 48).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }))
  const dropLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]), new THREE.LineDashedMaterial({ color: '#ffffff', dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.7 }))
  dropLine.frustumCulled = false
  selection.add(selectionRing, dropLine)
  selection.visible = false
  scene.add(selection)

  const trailPositions = new Float32Array(FLEET_SIZE * (TRAIL_SAMPLES + 1) * 6)
  const trailColors = new Float32Array(FLEET_SIZE * (TRAIL_SAMPLES + 1) * 8)
  const trailGeometry = new THREE.BufferGeometry()
  trailGeometry.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3).setUsage(THREE.DynamicDrawUsage))
  trailGeometry.setAttribute('color', new THREE.BufferAttribute(trailColors, 4).setUsage(THREE.DynamicDrawUsage))
  const trailLines = new THREE.LineSegments(trailGeometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false }))
  trailLines.frustumCulled = false
  scene.add(trailLines)

  const labels = new THREE.Group()
  const labelSprites = Array.from({ length: FLEET_SIZE }, () => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ depthWrite: false, transparent: true }))
    sprite.scale.set(3.4, 1.17, 1)
    sprite.center.set(0.5, 0)
    labels.add(sprite)
    return sprite
  })
  scene.add(labels)

  const layers = { ...options.initial.layers }
  let presetId = options.initial.preset
  let sim = new FleetSim(PRESETS[presetId])
  const trails = new TrailHistory(FLEET_SIZE)
  let world: ReturnType<typeof buildWorld> | null = null
  let routes = new THREE.Group()
  let speed = options.initial.speed
  let view = options.initial.view
  let selected: number | null = 0
  let playing = false
  let disposed = false
  let initialized = false
  let pausedForVisibility = false
  let raf = 0
  let lastFrameAt = performance.now()
  let lastStatusAt = -Infinity
  let frame = 0
  let fps = 0
  let fpsWindow = { at: performance.now(), frames: 0 }
  const yaw = new Float32Array(FLEET_SIZE)
  const labelState: (string | null)[] = Array(FLEET_SIZE).fill(null)
  const squadColors = SQUAD_COLORS.map(c => new THREE.Color(c))
  const statusColors = Object.fromEntries(Object.entries(STATUS_COLORS).map(([k, c]) => [k, new THREE.Color(c)])) as Record<DroneCategory, THREE.Color>
  const white = new THREE.Color('#f2f2f2')

  const buildRoutes = () => {
    disposeObject(routes, keep)
    scene.remove(routes)
    routes = new THREE.Group()
    const preset = PRESETS[presetId]
    const marker = new THREE.OctahedronGeometry(0.7, 0)
    preset.squads.forEach((loop, squad) => {
      const altitude = squadAltitude(preset, squad)
      const points = Array.from({ length: 161 }, (_, i) => { const [x, z] = loopXZ(loop, i / 160); return new THREE.Vector3(x, altitude, z) })
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({ color: SQUAD_COLORS[squad], dashSize: 1.6, gapSize: 1.2, transparent: true, opacity: 0.55, toneMapped: false }))
      line.computeLineDistances()
      routes.add(line)
      const markers = new THREE.InstancedMesh(marker, new THREE.MeshBasicMaterial({ color: SQUAD_COLORS[squad], transparent: true, opacity: 0.8, toneMapped: false }), WAYPOINTS)
      for (let m = 0; m < WAYPOINTS; m += 1) {
        const [x, z] = loopXZ(loop, m / WAYPOINTS)
        markers.setMatrixAt(m, new THREE.Matrix4().makeTranslation(x, altitude, z))
      }
      routes.add(markers)
    })
    routes.visible = layers.routes
    scene.add(routes)
  }

  const groundFor = () => PRESETS[presetId].ground
  const buildPresetWorld = () => {
    if (world) { disposeObject(world.group, keep); scene.remove(world.group) }
    world = buildWorld(PRESETS[presetId], { ground: textures.get(groundFor()) ?? null })
    world.treeGroup.visible = layers.trees
    scene.add(world.group)
    if (!textures.has(groundFor()) && assets[groundFor()] === 'pending' && !pendingGround.has(groundFor())) {
      const name = groundFor()
      pendingGround.add(name)
      loadTexture(name, 16, texture => {
        if (world && groundFor() === name) {
          const material = world.terrain.material as THREE.MeshStandardMaterial
          material.map = texture
          material.needsUpdate = true
        }
      })
    }
    buildRoutes()
  }
  const pendingGround = new Set<GroundTexture>()

  const m4 = new THREE.Matrix4(), part = new THREE.Matrix4(), spin = new THREE.Matrix4()
  const q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ')
  const v = new THREE.Vector3(), scale = new THREE.Vector3(DRONE_SCALE, DRONE_SCALE, DRONE_SCALE), hidden = new THREE.Vector3(1e-4, 1e-4, 1e-4)
  const pickScale = new THREE.Vector3(1, 1, 1)

  const headingAt = (index: number, t: number) => {
    const a = sim.positionAt(index, t - 0.3), b = sim.positionAt(index, t)
    const dx = b[0] - a[0], dz = b[2] - a[2]
    return { speed: Math.hypot(dx, dz) / 0.3, yaw: Math.atan2(dx, dz), climb: (b[1] - a[1]) / 0.3 }
  }

  const updateDrones = () => {
    const t = sim.t
    for (let i = 0; i < FLEET_SIZE; i += 1) {
      const [x, y, z] = sim.positionAt(i, t)
      const { phase, category, squad } = sim.phaseOf(i)
      const now = headingAt(i, t), before = headingAt(i, t - 0.3)
      if (now.speed > 0.25) yaw[i] = now.yaw
      let turn = now.yaw - before.yaw
      turn = Math.atan2(Math.sin(turn), Math.cos(turn)) / 0.3
      const airborne = phase !== 'pad' && phase !== 'service'
      const wobble = category === 'out' && airborne ? Math.sin(t * 13 + i) * 0.12 : 0
      e.set(Math.min(0.28, now.speed * 0.045) + wobble, yaw[i], Math.max(-0.38, Math.min(0.38, -turn * 0.55)) + wobble)
      v.set(x, y, z)
      m4.compose(v, q.setFromEuler(e), scale)
      shellMesh.setMatrixAt(i, m4)
      darkMesh.setMatrixAt(i, m4)
      ledMesh.setMatrixAt(i, m4)
      pickMesh.setMatrixAt(i, part.compose(v, q.identity(), pickScale))
      m4.compose(v, q.setFromEuler(e), scale)
      const blink = category === 'out' && Math.floor(t * 4) % 2 === 0
      ledMesh.setColorAt(i, blink ? statusColors.out.clone().multiplyScalar(0.25) : statusColors[category])
      for (let k = 0; k < MOTORS.length; k += 1) {
        const offset = propOffset(k)
        const angle = airborne ? t * 52 * (k % 3 === 0 ? 1 : -1) + k : k * 0.7
        part.multiplyMatrices(m4, spin.makeTranslation(offset.x, offset.y, offset.z)).multiply(spin.makeRotationY(angle))
        propMesh.setMatrixAt(i * MOTORS.length + k, part)
        part.multiplyMatrices(m4, spin.makeTranslation(offset.x, offset.y, offset.z))
        if (!airborne) part.scale(hidden)
        discMesh.setMatrixAt(i * MOTORS.length + k, part)
      }
      const key = `${category}:${squad}`
      if (labelState[i] !== key) {
        labelState[i] = key
        const sprite = labelSprites[i]
        sprite.material.map?.dispose()
        sprite.material.map = labelTexture(`D${String(i + 1).padStart(2, '0')}`, squad === null ? STATUS_COLORS[category] : SQUAD_COLORS[squad])
        sprite.material.needsUpdate = true
      }
      labelSprites[i].position.set(x, y + 1.4, z)
    }
    droneMeshes.forEach(mesh => { mesh.instanceMatrix.needsUpdate = true })
    if (ledMesh.instanceColor) ledMesh.instanceColor.needsUpdate = true
    pickMesh.computeBoundingSphere()
    if (selected !== null) {
      const [x, y, z] = sim.positionAt(selected, t)
      selectionRing.position.set(x, y, z)
      const ground = heightAt(sim.preset, x, z)
      dropLine.position.set(x, y, z)
      dropLine.scale.set(1, Math.max(0.1, y - ground), 1)
      dropLine.computeLineDistances()
      selection.visible = true
    } else selection.visible = false
  }

  const updateTrails = () => {
    let segment = 0
    const t = sim.t
    for (let i = 0; i < FLEET_SIZE; i += 1) {
      const samples = trails.samples(i)
      const current = sim.positionAt(i, t)
      const { category, squad } = sim.phaseOf(i)
      const count = samples.length + 1
      const base = squad === null ? white : squadColors[squad]
      for (let j = 1; j < count; j += 1) {
        const a = samples[j - 1].position
        const bSample = j < samples.length ? samples[j] : null
        const b = bSample ? bSample.position : current
        const cat = bSample ? bSample.category : category
        if (cat === 'staged' || cat === 'reserve') continue
        const color = cat === 'active' ? base : statusColors[cat]
        const alphaA = 0.05 + 0.85 * ((j - 1) / count), alphaB = 0.05 + 0.85 * (j / count)
        trailPositions.set([a[0], a[1], a[2], b[0], b[1], b[2]], segment * 6)
        trailColors.set([color.r, color.g, color.b, alphaA, color.r, color.g, color.b, alphaB], segment * 8)
        segment += 1
      }
    }
    trailGeometry.setDrawRange(0, segment * 2)
    trailGeometry.attributes.position.needsUpdate = true
    trailGeometry.attributes.color.needsUpdate = true
  }

  const followTarget = new THREE.Vector3()
  const updateFollow = () => {
    if (view !== 'follow' || selected === null) return
    const [x, y, z] = sim.positionAt(selected, sim.t)
    followTarget.set(x, y, z)
    camera.position.add(v.copy(followTarget).sub(controls.target))
    controls.target.copy(followTarget)
  }

  let renderedWidth = 0, renderedHeight = 0
  const resize = () => {
    const width = Math.max(1, host.clientWidth), height = Math.max(1, host.clientHeight)
    if (width === renderedWidth && height === renderedHeight) return
    renderedWidth = width
    renderedHeight = height
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
    if (initialized) { draw(); publish(true) }
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)

  const draw = () => {
    if (disposed) return
    updateDrones()
    updateTrails()
    updateFollow()
    controls.update()
    renderer.render(scene, camera)
    frame += 1
    fpsWindow.frames += 1
    const now = performance.now()
    if (now - fpsWindow.at >= 1000) { fps = Math.round((fpsWindow.frames * 1000) / (now - fpsWindow.at)); fpsWindow = { at: now, frames: 0 } }
  }

  const status = (): FleetStatus => ({
    ...sim.snapshot(), playing, speed, preset: presetId, view, frame, fps: playing ? fps : 0,
    selected: selected === null ? null : `D${String(selected + 1).padStart(2, '0')}`,
    trees: world?.treeCount ?? 0, assets: { ...assets },
  })
  const publish = (force = false) => {
    const now = performance.now()
    if (force || now - lastStatusAt >= 250) { lastStatusAt = now; options.onUpdate(status()) }
  }

  const sample = () => trails.record(sim.t, index => ({ position: sim.positionAt(index), category: sim.phaseOf(index).category }))

  const tick = (now: number) => {
    if (disposed || !playing) return
    if (document.hidden) { pausedForVisibility = true; lastFrameAt = now; return }
    const delta = Math.min(100, Math.max(0, now - lastFrameAt))
    lastFrameAt = now
    sim.advance((delta / 1000) * speed)
    sample()
    draw()
    publish()
    raf = requestAnimationFrame(tick)
  }

  const onPausedControls = () => { if (!disposed && initialized && !playing) { renderer.render(scene, camera); frame += 1; publish() } }
  controls.addEventListener('change', onPausedControls)

  const visibilityChange = () => {
    if (document.hidden) { pausedForVisibility = playing; cancelAnimationFrame(raf); return }
    lastFrameAt = performance.now()
    if (pausedForVisibility && playing && !disposed) raf = requestAnimationFrame(tick)
    pausedForVisibility = false
  }
  document.addEventListener('visibilitychange', visibilityChange)

  const contextLost = (event: Event) => {
    event.preventDefault()
    playing = false
    cancelAnimationFrame(raf)
    options.onError('WebGL context lost.')
    publish(true)
  }
  renderer.domElement.addEventListener('webglcontextlost', contextLost)

  const pointer = new THREE.Vector2(), raycaster = new THREE.Raycaster()
  let downAt: { x: number; y: number } | null = null
  const pointerDown = (event: PointerEvent) => { downAt = { x: event.clientX, y: event.clientY } }
  const pointerUp = (event: PointerEvent) => {
    if (!downAt || Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 6) { downAt = null; return }
    downAt = null
    const rect = renderer.domElement.getBoundingClientRect()
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1)
    raycaster.setFromCamera(pointer, camera)
    const hit = raycaster.intersectObject(pickMesh, false)[0]
    selectIndex(hit?.instanceId ?? null)
  }
  renderer.domElement.addEventListener('pointerdown', pointerDown)
  renderer.domElement.addEventListener('pointerup', pointerUp)

  const refresh = () => { draw(); publish(true) }

  const selectIndex = (index: number | null) => {
    if (disposed) return
    selected = index
    if (view === 'follow' && selected === null) applyView('orbit')
    else if (view === 'follow') placeFollowCamera()
    refresh()
  }

  const placeFollowCamera = () => {
    if (selected === null) return
    const [x, y, z] = sim.positionAt(selected, sim.t)
    controls.target.set(x, y, z)
    camera.position.set(x + 16, y + 9, z + 16)
  }

  const applyView = (next: FleetView) => {
    view = next
    controls.enableRotate = view !== 'top'
    if (view === 'top') {
      camera.position.set(0, 235, 0.01)
      controls.target.set(0, 0, 0)
    } else if (view === 'follow') {
      if (selected === null) selected = Array.from({ length: FLEET_SIZE }, (_, i) => i).find(i => sim.phaseOf(i).category === 'active') ?? 0
      placeFollowCamera()
    } else {
      camera.position.copy(ORBIT_POSITION)
      controls.target.copy(ORBIT_TARGET)
    }
    controls.update()
  }

  buildPresetWorld()
  trailLines.visible = layers.trails
  routes.visible = layers.routes
  labels.visible = layers.labels
  applyView(view)
  resize()
  sample()
  draw()
  initialized = true
  publish(true)

  return {
    play() {
      if (disposed || playing) return
      playing = true
      lastFrameAt = performance.now()
      fpsWindow = { at: lastFrameAt, frames: 0 }
      pausedForVisibility = document.hidden
      if (!document.hidden) raf = requestAnimationFrame(tick)
      publish(true)
    },
    pause() {
      if (disposed) return
      playing = false
      cancelAnimationFrame(raf)
      publish(true)
    },
    reset() {
      if (disposed) return
      sim.reset()
      trails.clear()
      sample()
      refresh()
    },
    prepareDemo(nextView) {
      sim.resetToFormation()
      trails.clear()
      selected = DROP_ORDER[0]
      applyView(nextView)
      sample()
      refresh()
      return { t: sim.t, dropped: droneId(selected) }
    },
    setPreset(id) {
      if (disposed || !PRESETS[id]) return
      presetId = id
      sim = new FleetSim(PRESETS[id])
      trails.clear()
      buildPresetWorld()
      sample()
      if (view !== 'top') applyView('orbit')
      refresh()
    },
    setSpeed(next) {
      if (disposed) return
      speed = next
      publish(true)
    },
    setLayer(layer, visible) {
      if (disposed) return
      layers[layer] = visible
      trailLines.visible = layers.trails
      routes.visible = layers.routes
      labels.visible = layers.labels
      if (world) world.treeGroup.visible = layers.trees
      refresh()
    },
    setView(next) {
      if (disposed) return
      applyView(next)
      refresh()
    },
    zoom(direction) {
      if (disposed) return
      const offset = v.copy(camera.position).sub(controls.target)
      const length = Math.min(controls.maxDistance, Math.max(controls.minDistance, offset.length() * (direction > 0 ? 0.72 : 1.38)))
      camera.position.copy(controls.target).add(offset.setLength(length))
      controls.update()
      refresh()
    },
    resetView() {
      if (disposed) return
      applyView(view)
      refresh()
    },
    select(id) {
      if (disposed) return
      const index = id === null ? -1 : Number(id.slice(1)) - 1
      selectIndex(index >= 0 && index < FLEET_SIZE ? index : null)
    },
    dropout() {
      if (disposed) return { ok: false, reason: 'FLEET_FORMING' }
      const result = sim.requestDropout()
      sample()
      refresh()
      return result
    },
    dispose() {
      if (disposed) return
      disposed = true
      playing = false
      cancelAnimationFrame(raf)
      observer.disconnect()
      document.removeEventListener('visibilitychange', visibilityChange)
      renderer.domElement.removeEventListener('webglcontextlost', contextLost)
      renderer.domElement.removeEventListener('pointerdown', pointerDown)
      renderer.domElement.removeEventListener('pointerup', pointerUp)
      controls.removeEventListener('change', onPausedControls)
      controls.dispose()
      labelSprites.forEach(sprite => sprite.material.map?.dispose())
      disposeObject(scene, new Set())
      textures.forEach(texture => texture.dispose())
      scene.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    },
  }
}
