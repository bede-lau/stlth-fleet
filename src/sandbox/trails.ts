/**
 * TrailHistory: bounded per-drone ring buffers of positions actually rendered
 * at sim-time sample instants (never reconstructed from route formulas), so a
 * trail shows the real path through launch/transit/active/dropout/RTB phases.
 */
import type { DroneCategory, Vec3 } from './fleet'

export type TrailSample = { t: number; position: Vec3; category: DroneCategory }

export const TRAIL_SAMPLES = 72
export const TRAIL_INTERVAL = 0.2
const MIN_MOVE_SQ = 0.0025

export class TrailHistory {
  private buffers: TrailSample[][]
  private nextAt = 0

  constructor(readonly drones: number, readonly capacity = TRAIL_SAMPLES, readonly interval = TRAIL_INTERVAL) {
    this.buffers = Array.from({ length: drones }, () => [])
  }

  clear() {
    this.buffers.forEach(buffer => { buffer.length = 0 })
    this.nextAt = 0
  }

  /** Records the current actual pose of every drone when sim time reaches the next sample instant. */
  record(t: number, poseOf: (index: number) => { position: Vec3; category: DroneCategory }) {
    if (!Number.isFinite(t) || t < this.nextAt) return false
    this.nextAt = (Math.floor(t / this.interval) + 1) * this.interval
    for (let index = 0; index < this.drones; index += 1) {
      const { position, category } = poseOf(index)
      const buffer = this.buffers[index]
      const last = buffer[buffer.length - 1]
      if (last && category === last.category) {
        const dx = position[0] - last.position[0], dy = position[1] - last.position[1], dz = position[2] - last.position[2]
        if (dx * dx + dy * dy + dz * dz < MIN_MOVE_SQ) continue
      }
      buffer.push({ t, position: [position[0], position[1], position[2]], category })
      if (buffer.length > this.capacity) buffer.shift()
    }
    return true
  }

  samples(index: number): readonly TrailSample[] {
    return this.buffers[index]
  }
}
