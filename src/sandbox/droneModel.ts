/**
 * Procedural 3D compact folding-quadrotor model (shape matched to the
 * generated reference image; the image itself is not converted to a mesh).
 * Parts are merged per material so the renderer can instance all 24 drones
 * with a handful of draw calls. Local frame: nose +Z, up +Y, ~1 unit long.
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

export const MOTORS: readonly [number, number, number][] = [
  [0.5, 0.075, 0.47], [-0.5, 0.075, 0.47], [0.52, -0.005, -0.45], [-0.52, -0.005, -0.45],
]
export const PROP_RADIUS = 0.42
/** Render scale applied to every drone instance. */
export const DRONE_SCALE = 2.1
const PROP_LIFT = 0.07

const merge = (parts: THREE.BufferGeometry[]) => {
  const geometry = mergeGeometries(parts.map(part => (part.index ? part.toNonIndexed() : part)), false)
  parts.forEach(part => part.dispose())
  if (!geometry) throw new Error('drone geometry merge failed')
  return geometry
}

const place = (geometry: THREE.BufferGeometry, position: THREE.Vector3Tuple, rotation: THREE.Vector3Tuple = [0, 0, 0]) =>
  geometry.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation)), new THREE.Vector3(1, 1, 1)))

/** Box spanning segment a→b with the given cross-section. */
function beam(a: THREE.Vector3Tuple, b: THREE.Vector3Tuple, width: number, height: number) {
  const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b)
  const geometry = new THREE.BoxGeometry(width, height, start.distanceTo(end), 1, 1, 3)
  const matrix = new THREE.Matrix4().lookAt(start, end, new THREE.Vector3(0, 1, 0))
  matrix.setPosition(start.clone().add(end).multiplyScalar(0.5))
  return geometry.applyMatrix4(matrix)
}

function fuselage() {
  const geometry = new THREE.BoxGeometry(0.46, 0.21, 1.02, 8, 4, 14)
  const p = geometry.attributes.position as THREE.BufferAttribute
  for (let i = 0; i < p.count; i += 1) {
    let x = p.getX(i), y = p.getY(i)
    const z = p.getZ(i)
    const front = Math.max(0, z / 0.51)
    x *= 1 - 0.3 * front * front
    if (y > 0) y -= 0.075 * (x / 0.23) ** 2 + Math.max(0, z - 0.2) * 0.32 + Math.max(0, -z - 0.38) * 0.25
    else y += Math.max(0, z - 0.32) * 0.18 + 0.03 * (x / 0.23) ** 2
    p.setXYZ(i, x, y, z)
  }
  geometry.computeVertexNormals()
  return geometry
}

export function createShellGeometry() {
  const parts: THREE.BufferGeometry[] = [fuselage()]
  const roots: [number, number, number][] = [[0.17, 0.05, 0.3], [-0.17, 0.05, 0.3], [0.2, -0.04, -0.3], [-0.2, -0.04, -0.3]]
  MOTORS.forEach((motor, i) => {
    parts.push(beam(roots[i], [motor[0] * 0.92, motor[1] - 0.02, motor[2] * 0.95], 0.085, 0.055))
    const leg = new THREE.CylinderGeometry(0.05, 0.036, i < 2 ? 0.24 : 0.16, 10)
    parts.push(place(leg, [motor[0], motor[1] - (i < 2 ? 0.15 : 0.11), motor[2]]))
  })
  parts.push(place(new THREE.BoxGeometry(0.15, 0.08, 0.1), [0, -0.1, 0.43]))
  return merge(parts)
}

export function createDarkGeometry() {
  const parts: THREE.BufferGeometry[] = []
  MOTORS.forEach((motor, i) => {
    parts.push(place(new THREE.CylinderGeometry(0.066, 0.066, 0.085, 16), motor))
    parts.push(place(new THREE.CylinderGeometry(0.03, 0.045, 0.03, 12), [motor[0], motor[1] + 0.055, motor[2]]))
    parts.push(place(new THREE.CylinderGeometry(0.034, 0.034, 0.025, 10), [motor[0], motor[1] - (i < 2 ? 0.28 : 0.2), motor[2]]))
  })
  parts.push(place(new THREE.CylinderGeometry(0.065, 0.065, 0.17, 18), [0, -0.15, 0.5], [0, 0, Math.PI / 2]))
  parts.push(place(new THREE.BoxGeometry(0.1, 0.095, 0.08), [0, -0.15, 0.55]))
  parts.push(place(new THREE.CylinderGeometry(0.036, 0.036, 0.03, 18), [0, -0.15, 0.6], [Math.PI / 2, 0, 0]))
  for (const x of [-0.055, 0.055]) parts.push(place(new THREE.CylinderGeometry(0.024, 0.024, 0.02, 12), [x, 0.01, 0.5], [Math.PI / 2 - 0.4, 0, 0]))
  for (let s = 0; s < 5; s += 1) parts.push(place(new THREE.BoxGeometry(0.035, 0.012, 0.012), [-0.08 + s * 0.04, 0.085, 0.24]))
  for (const x of [-0.2, 0.2]) for (let s = 0; s < 4; s += 1) parts.push(place(new THREE.BoxGeometry(0.012, 0.01, 0.035), [x * 0.95, 0.06, -0.05 - s * 0.05]))
  return merge(parts)
}

export function createLedGeometry() {
  return merge(MOTORS.slice(2).map(m => place(new THREE.SphereGeometry(0.035, 10, 6), [m[0] * 0.8, m[1] - 0.04, m[2] * 0.85]))
    .concat(place(new THREE.BoxGeometry(0.1, 0.02, 0.02), [0, 0.03, -0.52])))
}

/** Two-blade folding prop with orange tips (vertex colors), centred on the hub. */
export function createPropGeometry() {
  const blade = new THREE.Shape()
  blade.moveTo(0.03, -0.018)
  blade.bezierCurveTo(0.14, -0.05, 0.3, -0.04, PROP_RADIUS, -0.012)
  blade.quadraticCurveTo(PROP_RADIUS + 0.012, 0, PROP_RADIUS, 0.014)
  blade.bezierCurveTo(0.3, 0.03, 0.14, 0.03, 0.03, 0.018)
  blade.closePath()
  const blades = [0, Math.PI].map(angle => {
    const geometry = new THREE.ExtrudeGeometry(blade, { depth: 0.007, bevelEnabled: false, curveSegments: 10 })
    geometry.rotateX(-Math.PI / 2)
    geometry.rotateX(0.1)
    return geometry.rotateY(angle)
  })
  const hub = new THREE.CylinderGeometry(0.03, 0.03, 0.02, 10)
  const geometry = merge([...blades, hub])
  const p = geometry.attributes.position as THREE.BufferAttribute
  const colors = new Float32Array(p.count * 3)
  const dark = new THREE.Color('#2c2e31'), tip = new THREE.Color('#ff7a1a')
  for (let i = 0; i < p.count; i += 1) {
    const c = Math.hypot(p.getX(i), p.getZ(i)) > PROP_RADIUS - 0.055 ? tip : dark
    colors.set([c.r, c.g, c.b], i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}

export function createPropDiscGeometry() {
  return new THREE.CircleGeometry(PROP_RADIUS + 0.01, 40).rotateX(-Math.PI / 2)
}

export const propOffset = (motor: number) => {
  const m = MOTORS[motor]
  return new THREE.Vector3(m[0], m[1] + PROP_LIFT, m[2])
}
