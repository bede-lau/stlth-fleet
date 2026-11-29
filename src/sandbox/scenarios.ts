/**
 * Authored fleet presets. Pure data + deterministic math (no Three.js) so the
 * simulation and its tests share exactly the geometry the renderer draws.
 * New presets are added as registry entries; FleetSim and the scene consume
 * the `FleetPreset` contract only.
 */
export type PresetId = 'forest' | 'ridge' | 'valley'
export type GroundTexture = 'forest-floor' | 'hills-ground'

export type SquadLoop = {
  /** Loop centre (x, z), radii and rotation in scene units. */
  cx: number
  cz: number
  rx: number
  rz: number
  rot: number
  /** Radial wobble amplitude (0..0.25) for a non-elliptic authored shape. */
  wob: number
  /** Seconds per lap. */
  period: number
  phase: number
}

export type FleetPreset = {
  id: PresetId
  name: string
  ground: GroundTexture
  base: { x: number; z: number }
  squads: readonly [SquadLoop, SquadLoop, SquadLoop, SquadLoop]
  /** altitudeThinning: tree density reduction per unit of terrain height. */
  trees: { count: number; conifer: number; seed: number; altitudeThinning: number }
  /** Optional river: water level and centreline x(z); trees keep `clearance` from it. */
  water: { level: number; centerX: (z: number) => number; clearance: number } | null
  palette: { low: string; high: string }
  rawHeight: (x: number, z: number) => number
}

export const TERRAIN_SIZE = 180
export const ACTIVE_SLOTS = 20
export const RESERVES = 4
export const FLEET_SIZE = ACTIVE_SLOTS + RESERVES
export const SQUAD_SIZE = 5
export const WAYPOINTS = 8
export const SQUAD_IDS = ['A', 'B', 'C', 'D'] as const
export const SQUAD_COLORS = ['#58d5f0', '#ff8a3d', '#b9a7ff', '#9fe36a'] as const
const BASE_RADIUS = 13
/** Launch-base stack above the flattened base ground (scene units). */
export const APRON_TOP = 0.12
export const PAD_SURFACE = 0.2
/** Model origin → lowest landing-gear point at render scale (verified against droneModel in tests). */
export const GEAR_DEPTH = 0.46
/** Canopy ceiling (max authored tree height) used by every clearance rule. */
export const TREE_CEILING = 12

function hash(ix: number, iz: number, seed: number) {
  let h = (ix * 374761393 + iz * 668265263 + seed * 2147483647) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function valueNoise(x: number, z: number, seed: number) {
  const ix = Math.floor(x), iz = Math.floor(z)
  const fx = x - ix, fz = z - iz
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz)
  const a = hash(ix, iz, seed), b = hash(ix + 1, iz, seed), c = hash(ix, iz + 1, seed), d = hash(ix + 1, iz + 1, seed)
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz
}

export function fbm(x: number, z: number, seed = 1, octaves = 4) {
  let sum = 0, amp = 0.5, freq = 1
  for (let o = 0; o < octaves; o += 1) {
    sum += amp * (valueNoise(x * freq, z * freq, seed + o) - 0.5)
    amp *= 0.5
    freq *= 2.03
  }
  return sum * 2
}

export const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

const riverX = (z: number) => 9 * Math.sin(z / 22) + 4 * Math.sin(z / 9.5)

const forestHeight = (x: number, z: number) =>
  9 * fbm(x / 42, z / 42, 3) + 3.2 * Math.sin(x / 17) * Math.cos(z / 23) + 2.5

const ridgeHeight = (x: number, z: number) => {
  const a = 0.62
  const across = -Math.sin(a) * x + Math.cos(a) * z
  const along = Math.cos(a) * x + Math.sin(a) * z
  const crest = 25 * Math.exp(-((across / 17) ** 2)) * (0.74 + 0.26 * Math.sin(along / 19))
  return crest + 5 * fbm(x / 30, z / 30, 7) + 2
}

const valleyHeight = (x: number, z: number) => {
  const d = Math.abs(x - riverX(z))
  return 20 * (1 - Math.exp(-((d / 30) ** 2))) + 4 * fbm(x / 34, z / 34, 11) * smoothstep(4, 20, d) - 2.6 * Math.exp(-((d / 5.5) ** 2)) + 1.2
}

export const PRESETS: Record<PresetId, FleetPreset> = {
  forest: {
    id: 'forest', name: 'Forest', ground: 'forest-floor', base: { x: -58, z: 56 }, water: null, rawHeight: forestHeight,
    palette: { low: '#6f7d4c', high: '#8f9a68' },
    trees: { count: 1700, conifer: 0.62, seed: 21, altitudeThinning: 0 },
    squads: [
      { cx: -22, cz: -18, rx: 30, rz: 22, rot: 0.3, wob: 0.12, period: 72, phase: 0 },
      { cx: 26, cz: -20, rx: 26, rz: 30, rot: -0.4, wob: 0.16, period: 78, phase: 0.25 },
      { cx: 22, cz: 28, rx: 32, rz: 20, rot: 0.9, wob: 0.1, period: 70, phase: 0.5 },
      { cx: -20, cz: 22, rx: 24, rz: 26, rot: -0.2, wob: 0.18, period: 66, phase: 0.75 },
    ],
  },
  ridge: {
    id: 'ridge', name: 'Ridge', ground: 'hills-ground', base: { x: 58, z: 58 }, water: null, rawHeight: ridgeHeight,
    palette: { low: '#7d8a55', high: '#b3aa92' },
    trees: { count: 1300, conifer: 0.78, seed: 33, altitudeThinning: 1 / 40 },
    squads: [
      { cx: -30, cz: 18, rx: 26, rz: 18, rot: 0.62, wob: 0.1, period: 70, phase: 0.1 },
      { cx: 12, cz: -24, rx: 30, rz: 16, rot: 0.62, wob: 0.14, period: 74, phase: 0.35 },
      { cx: -6, cz: -2, rx: 44, rz: 14, rot: 0.62, wob: 0.08, period: 86, phase: 0.6 },
      { cx: 30, cz: 26, rx: 20, rz: 22, rot: -0.3, wob: 0.16, period: 64, phase: 0.85 },
    ],
  },
  valley: {
    id: 'valley', name: 'Valley', ground: 'hills-ground', base: { x: -40, z: 62 }, rawHeight: valleyHeight,
    water: { level: 0.15, centerX: riverX, clearance: 7 },
    palette: { low: '#7d8a55', high: '#8f9a68' },
    trees: { count: 1600, conifer: 0.45, seed: 45, altitudeThinning: 0 },
    squads: [
      { cx: 4, cz: -34, rx: 18, rz: 22, rot: 0.1, wob: 0.12, period: 64, phase: 0 },
      { cx: 4, cz: 4, rx: 16, rz: 30, rot: -0.15, wob: 0.1, period: 76, phase: 0.3 },
      { cx: -34, cz: -6, rx: 18, rz: 34, rot: 0.05, wob: 0.14, period: 80, phase: 0.55 },
      { cx: 40, cz: 6, rx: 18, rz: 36, rot: -0.05, wob: 0.14, period: 82, phase: 0.8 },
    ],
  },
}

export const PRESET_LIST: readonly FleetPreset[] = [PRESETS.forest, PRESETS.ridge, PRESETS.valley]

const baseHeightCache = new WeakMap<FleetPreset, number>()
const baseHeight = (preset: FleetPreset) => {
  let h = baseHeightCache.get(preset)
  if (h === undefined) {
    h = preset.rawHeight(preset.base.x, preset.base.z)
    baseHeightCache.set(preset, h)
  }
  return h
}

/** Terrain height; the launch base is blended flat. */
export function heightAt(preset: FleetPreset, x: number, z: number) {
  const d = Math.hypot(x - preset.base.x, z - preset.base.z)
  const blend = smoothstep(BASE_RADIUS + 4, BASE_RADIUS + 11, d)
  const raw = preset.rawHeight(x, z)
  return baseHeight(preset) + (raw - baseHeight(preset)) * blend
}

/** Point on a squad loop at normalized lap parameter u. */
export function loopXZ(loop: SquadLoop, u: number, lateral = 0): [number, number] {
  const theta = u * Math.PI * 2
  const r = 1 + loop.wob * Math.sin(3 * theta + loop.phase * 6)
  const lx = (loop.rx * r + lateral) * Math.cos(theta)
  const lz = (loop.rz * r + lateral) * Math.sin(theta)
  const c = Math.cos(loop.rot), s = Math.sin(loop.rot)
  return [loop.cx + lx * c - lz * s, loop.cz + lx * s + lz * c]
}

/** Authored cruise altitude per squad: clears sampled terrain + canopy. */
export function squadAltitude(preset: FleetPreset, squad: number) {
  const loop = preset.squads[squad]
  let max = -Infinity
  for (let i = 0; i < 128; i += 1) {
    for (const lateral of [-2, 0, 2]) {
      const [x, z] = loopXZ(loop, i / 128, lateral)
      max = Math.max(max, heightAt(preset, x, z))
    }
  }
  return max + TREE_CEILING + 3 + squad * 1.5
}

export const baseGround = (preset: FleetPreset) => baseHeight(preset)

/** Pad centre on the pad surface (x, padTopY, z). */
export function padCenter(preset: FleetPreset, index: number): [number, number, number] {
  const col = index % 6, row = Math.floor(index / 6)
  return [preset.base.x + (col - 2.5) * 3.8, baseHeight(preset) + PAD_SURFACE, preset.base.z + (row - 1.5) * 3.8]
}

/** Parked drone origin: landing gear resting on the pad surface. */
export function padPosition(preset: FleetPreset, index: number): [number, number, number] {
  const [x, y, z] = padCenter(preset, index)
  return [x, y + GEAR_DEPTH, z]
}

export type TreeSpec = { x: number; y: number; z: number; scale: number; yaw: number; conifer: boolean; tint: number }

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function treeLayout(preset: FleetPreset): TreeSpec[] {
  const rand = mulberry32(preset.trees.seed)
  const trees: TreeSpec[] = []
  const half = TERRAIN_SIZE / 2 - 4
  let attempts = 0
  while (trees.length < preset.trees.count && attempts < preset.trees.count * 8) {
    attempts += 1
    const x = (rand() * 2 - 1) * half
    const z = (rand() * 2 - 1) * half
    if (Math.hypot(x - preset.base.x, z - preset.base.z) < BASE_RADIUS + 7) continue
    const y = heightAt(preset, x, z)
    const slope = Math.hypot(heightAt(preset, x + 1, z) - y, heightAt(preset, x, z + 1) - y)
    if (slope > 0.85) continue
    if (preset.water && Math.abs(x - preset.water.centerX(z)) < preset.water.clearance) continue
    const density = 0.55 + 0.45 * fbm(x / 22, z / 22, preset.trees.seed + 5) - y * preset.trees.altitudeThinning
    if (rand() > density + 0.35) continue
    trees.push({ x, y, z, scale: 0.75 + rand() * 0.6, yaw: rand() * Math.PI * 2, conifer: rand() < preset.trees.conifer, tint: rand() })
  }
  return trees
}
