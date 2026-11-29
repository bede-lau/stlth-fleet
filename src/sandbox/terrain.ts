/**
 * Three.js builders for an authored preset world: textured heightfield,
 * instanced conifer/broadleaf forest, optional river plane and launch base.
 * Consumes only the pure `FleetPreset` contract; textures are injected.
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { APRON_TOP, FLEET_SIZE, PAD_SURFACE, RESERVES, TERRAIN_SIZE, type FleetPreset, baseGround, heightAt, padCenter, treeLayout } from './scenarios'

export type WorldTextures = { ground: THREE.Texture | null }

const SEGMENTS = 180

const tinted = (geometry: THREE.BufferGeometry, color: string) => {
  const g = geometry.index ? geometry.toNonIndexed() : geometry
  if (g !== geometry) geometry.dispose()
  const c = new THREE.Color(color)
  const colors = new Float32Array(g.attributes.position.count * 3)
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i)
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  g.deleteAttribute('uv')
  return g
}

const lumpy = (geometry: THREE.BufferGeometry, amount: number, seed: number) => {
  const p = geometry.attributes.position as THREE.BufferAttribute
  for (let i = 0; i < p.count; i += 1) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const n = Math.sin(x * 12.9 + y * 78.2 + z * 37.7 + seed) * 43758.5453
    const k = 1 + (n - Math.floor(n) - 0.5) * amount
    p.setXYZ(i, x * k, y * k, z * k)
  }
  geometry.computeVertexNormals()
  return geometry
}

function coniferGeometry() {
  const merged = mergeGeometries([
    tinted(new THREE.CylinderGeometry(0.11, 0.17, 1.6, 7).translate(0, 0.8, 0), '#4a3626'),
    tinted(new THREE.ConeGeometry(1.25, 2.3, 9).translate(0, 2.1, 0), '#24452c'),
    tinted(new THREE.ConeGeometry(0.98, 2, 9).translate(0, 3.15, 0), '#2a5132'),
    tinted(new THREE.ConeGeometry(0.66, 1.7, 9).translate(0, 4.15, 0), '#31603a'),
  ])
  if (!merged) throw new Error('tree merge failed')
  merged.computeVertexNormals()
  return merged
}

function broadleafGeometry() {
  const crown = (r: number, x: number, y: number, z: number, color: string, seed: number) =>
    tinted(lumpy(new THREE.IcosahedronGeometry(r, 1), 0.28, seed).translate(x, y, z), color)
  const merged = mergeGeometries([
    tinted(new THREE.CylinderGeometry(0.13, 0.2, 2, 7).translate(0, 1, 0), '#56402c'),
    crown(1.35, 0, 2.9, 0, '#3f6a33', 1),
    crown(1.0, 0.75, 3.5, 0.3, '#4a7a3a', 2),
    crown(0.95, -0.55, 3.6, -0.45, '#365f2e', 3),
  ])
  if (!merged) throw new Error('tree merge failed')
  return merged
}

function terrainMesh(preset: FleetPreset, ground: THREE.Texture | null) {
  const geometry = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, SEGMENTS, SEGMENTS).rotateX(-Math.PI / 2)
  const p = geometry.attributes.position as THREE.BufferAttribute
  const colors = new Float32Array(p.count * 3)
  const low = new THREE.Color(preset.palette.low)
  const high = new THREE.Color(preset.palette.high)
  const rock = new THREE.Color('#8d8678'), bank = new THREE.Color('#8a7a5c'), c = new THREE.Color()
  for (let i = 0; i < p.count; i += 1) {
    const x = p.getX(i), z = p.getZ(i), y = heightAt(preset, x, z)
    p.setY(i, y)
    const slope = Math.hypot(heightAt(preset, x + 0.8, z) - y, heightAt(preset, x, z + 0.8) - y) / 0.8
    c.copy(low).lerp(high, Math.min(1, Math.max(0, y / 26))).lerp(rock, Math.min(1, Math.max(0, (slope - 0.45) * 1.6)))
    if (preset.water && y < preset.water.level + 1.2) c.lerp(bank, 0.6)
    colors.set([c.r, c.g, c.b], i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  const material = new THREE.MeshStandardMaterial({ map: ground, vertexColors: true, roughness: 0.96, metalness: 0 })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.receiveShadow = true
  mesh.name = 'terrain'
  return mesh
}

function forest(preset: FleetPreset) {
  const specs = treeLayout(preset)
  const groups = [specs.filter(s => s.conifer), specs.filter(s => !s.conifer)]
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.88 })
  const meshes = [coniferGeometry(), broadleafGeometry()].map((geometry, kind) => {
    const list = groups[kind]
    const mesh = new THREE.InstancedMesh(geometry, kind ? material.clone() : material, Math.max(1, list.length))
    mesh.count = list.length
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), color = new THREE.Color()
    list.forEach((spec, i) => {
      const s = spec.scale * (kind ? 1.55 : 1.75)
      m.compose(new THREE.Vector3(spec.x, spec.y - 0.15, spec.z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), spec.yaw), new THREE.Vector3(s, s * (0.9 + spec.tint * 0.25), s))
      mesh.setMatrixAt(i, m)
      mesh.setColorAt(i, color.setHSL(0.27 + (spec.tint - 0.5) * 0.08, 0.35, 0.85 + spec.tint * 0.3))
    })
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = kind ? 'trees-broadleaf' : 'trees-conifer'
    return mesh
  })
  return { meshes, count: specs.length }
}

function launchBase(preset: FleetPreset) {
  const group = new THREE.Group()
  const ground = baseGround(preset)
  const apron = new THREE.Mesh(new THREE.BoxGeometry(26, 0.4, 18), new THREE.MeshStandardMaterial({ color: '#5c5c58', roughness: 0.9 }))
  apron.position.set(preset.base.x, ground + APRON_TOP - 0.2, preset.base.z)
  apron.receiveShadow = true
  group.add(apron)
  const padHeight = PAD_SURFACE - APRON_TOP
  const pads = new THREE.InstancedMesh(new THREE.CylinderGeometry(1.35, 1.35, padHeight, 28), new THREE.MeshStandardMaterial({ color: '#2b2c2e', roughness: 0.75 }), FLEET_SIZE)
  const rings = new THREE.InstancedMesh(new THREE.TorusGeometry(1.12, 0.05, 6, 36).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ toneMapped: false }), FLEET_SIZE)
  const m = new THREE.Matrix4(), color = new THREE.Color()
  for (let i = 0; i < FLEET_SIZE; i += 1) {
    const [x, top, z] = padCenter(preset, i)
    pads.setMatrixAt(i, m.makeTranslation(x, top - padHeight / 2, z))
    rings.setMatrixAt(i, m.makeTranslation(x, top + 0.005, z))
    rings.setColorAt(i, color.set(i >= FLEET_SIZE - RESERVES ? '#58a6ff' : '#ff8a3d'))
  }
  pads.receiveShadow = true
  group.add(pads, rings)
  group.name = 'base'
  return group
}

export function buildWorld(preset: FleetPreset, textures: WorldTextures) {
  const group = new THREE.Group()
  const terrain = terrainMesh(preset, textures.ground)
  const trees = forest(preset)
  const treeGroup = new THREE.Group()
  treeGroup.add(...trees.meshes)
  group.add(terrain, treeGroup, launchBase(preset))
  if (preset.water) {
    const water = new THREE.Mesh(new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#3b6878', roughness: 0.18, metalness: 0.15, transparent: true, opacity: 0.86 }))
    water.position.y = preset.water.level
    water.name = 'water'
    group.add(water)
  }
  return { group, terrain, treeGroup, treeCount: trees.count }
}
