/**
 * FleetSim: deterministic authored timeline for the 24-drone visual demo.
 * Not a planner: every position is a closed-form function of sim time and
 * the authored preset; transitions are fixed-duration scripted phases.
 * Every logged event is emitted exactly when the animation state changes.
 */
import {
  ACTIVE_SLOTS, FLEET_SIZE, SQUAD_SIZE, TREE_CEILING, WAYPOINTS, type FleetPreset,
  heightAt, loopXZ, padPosition, squadAltitude,
} from './scenarios'

export type Vec3 = [number, number, number]
export type DronePhase = 'pad' | 'launch' | 'transit' | 'active' | 'hold' | 'rtb' | 'land' | 'service'
export type DroneCategory = 'staged' | 'reserve' | 'transit' | 'active' | 'out'
export type EventType =
  | 'SIM_START' | 'LAUNCH' | 'CLIMB_OUT' | 'SLOT_JOIN' | 'WAYPOINT' | 'FLEET_FORMED'
  | 'DROPOUT' | 'RSV_ASSIGN' | 'RSV_LAUNCH' | 'SLOT_FILLED' | 'RTB' | 'LANDED' | 'RESERVE_READY' | 'DROP_REJECT'
export type RejectReason = 'FLEET_FORMING' | 'REPLACEMENT_ACTIVE' | 'NO_RESERVE_READY'
export type FleetEvent = { seq: number; t: number; id: string; type: EventType; reason: string; detail: string }
export type DropResult = { ok: true; dropped: string; reserve: string; slot: string } | { ok: false; reason: RejectReason }

export type DroneSnapshot = {
  id: string
  index: number
  phase: DronePhase
  category: DroneCategory
  slot: string | null
  squad: number | null
  position: Vec3
}

export type FleetSnapshot = {
  t: number
  formed: boolean
  drones: DroneSnapshot[]
  counts: Record<DroneCategory, number>
  replacement: { slot: string; dropped: string; reserve: string } | null
  drop: { ok: true } | { ok: false; reason: RejectReason }
  events: FleetEvent[]
  totalEvents: number
}

export const MAX_EVENTS = 160
export const PHASE_SECONDS = { launch: 2.6, transit: 10, hold: 1.6, rtb: 11, land: 2.4, service: 12 } as const
const LAUNCH_START = 0.6
const LAUNCH_STAGGER = 0.36
const RESERVE_DELAY = 0.8
const CLIMB = 7
const SLOT_SPACING = 0.021
/** Authored cruise clearance over sampled terrain for scripted transit/return legs. */
export const CRUISE_CLEARANCE = TREE_CEILING + 3
/** Scripted dropout order (slot indices); cycles for continuous presentation. */
export const DROP_ORDER = [6, 13, 2, 17, 9, 0, 19, 11, 4, 15] as const

export const droneId = (index: number) => `D${String(index + 1).padStart(2, '0')}`
export const slotId = (slot: number) => `S${String(slot + 1).padStart(2, '0')}`

type Drone = {
  index: number
  id: string
  pad: Vec3
  slot: number | null
  phase: DronePhase
  start: number
  end: number
  from: Vec3
  /** Cruise altitude of the current transit/rtb leg (authored climb–cruise–descend). */
  ceiling: number
  replacing: boolean
}

const ease = (u: number) => {
  const t = Math.min(1, Math.max(0, u))
  return t * t * (3 - 2 * t)
}
const lerp3 = (a: Vec3, b: Vec3, u: number): Vec3 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]
const above = (p: Vec3, dy: number): Vec3 => [p[0], p[1] + dy, p[2]]

/** Climb at origin, cruise at `ceiling`, then descend onto the (possibly moving) target. */
function climbCruiseDescend(from: Vec3, target: Vec3, ceiling: number, u: number): Vec3 {
  const climb = ease(u / 0.22), across = ease((u - 0.18) / 0.64), descend = ease((u - 0.8) / 0.2)
  const cruise = from[1] + (ceiling - from[1]) * climb
  return [from[0] + (target[0] - from[0]) * across, cruise + (target[1] - cruise) * descend, from[2] + (target[2] - from[2]) * across]
}

export function categoryOf(phase: DronePhase, end: number): DroneCategory {
  if (phase === 'pad') return Number.isFinite(end) ? 'staged' : 'reserve'
  if (phase === 'launch' || phase === 'transit') return 'transit'
  if (phase === 'active') return 'active'
  return 'out'
}

export class FleetSim {
  readonly preset: FleetPreset
  private drones: Drone[] = []
  private altitudes: number[] = []
  private log: FleetEvent[] = []
  private seq = 0
  private dropCount = 0
  private formed = false
  private replacement: { slot: number; dropped: number; reserve: number } | null = null
  t = 0

  constructor(preset: FleetPreset) {
    this.preset = preset
    this.altitudes = preset.squads.map((_, squad) => squadAltitude(preset, squad))
    this.reset()
  }

  reset() {
    this.t = 0
    this.seq = 0
    this.log = []
    this.dropCount = 0
    this.formed = false
    this.replacement = null
    this.drones = Array.from({ length: FLEET_SIZE }, (_, index) => {
      const pad = padPosition(this.preset, index)
      const active = index < ACTIVE_SLOTS
      return {
        index, id: droneId(index), pad, slot: active ? index : null, phase: 'pad' as const,
        start: 0, end: active ? LAUNCH_START + index * LAUNCH_STAGGER : Infinity, from: pad, ceiling: 0, replacing: false,
      }
    })
    this.emit([{ t: 0, id: 'SIM', type: 'SIM_START', reason: 'PRESET_LOADED', detail: `${this.preset.id.toUpperCase()} ${ACTIVE_SLOTS}+${FLEET_SIZE - ACTIVE_SLOTS}` }])
  }

  /** Rebuild the authored opening and advance to the first fully formed frame. */
  resetToFormation() {
    this.reset()
    const lastLaunch = LAUNCH_START + (ACTIVE_SLOTS - 1) * LAUNCH_STAGGER
    this.advance(lastLaunch + PHASE_SECONDS.launch + PHASE_SECONDS.transit)
  }

  slotPosition(slot: number, t: number): Vec3 {
    const squad = Math.floor(slot / SQUAD_SIZE), k = slot % SQUAD_SIZE
    const loop = this.preset.squads[squad]
    const u = t / loop.period + loop.phase - k * SLOT_SPACING
    const lateral = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 3.4
    const [x, z] = loopXZ(loop, u, lateral)
    return [x, this.altitudes[squad] + k * 0.8 + 0.6 * Math.sin(u * Math.PI * 4 + k), z]
  }

  private legCoordinate(slot: number, t: number) {
    const squad = Math.floor(slot / SQUAD_SIZE), k = slot % SQUAD_SIZE
    const loop = this.preset.squads[squad]
    return { coord: (t / loop.period + loop.phase - k * SLOT_SPACING) * WAYPOINTS, loop, offset: loop.phase - k * SLOT_SPACING }
  }

  private positionOf(drone: Drone, t: number): Vec3 {
    const u = Number.isFinite(drone.end) ? (t - drone.start) / (drone.end - drone.start) : 0
    switch (drone.phase) {
      case 'pad':
      case 'service':
        return drone.pad
      case 'launch':
        return lerp3(drone.pad, above(drone.pad, CLIMB), ease(u))
      case 'transit':
        return climbCruiseDescend(drone.from, this.slotPosition(drone.slot!, t), drone.ceiling, u)
      case 'active':
        return this.slotPosition(drone.slot!, t)
      case 'hold': {
        const p = above(drone.from, -1.4 * ease(u))
        return [p[0] + Math.sin(t * 11) * 0.12, p[1], p[2] + Math.cos(t * 9) * 0.1]
      }
      case 'rtb':
        return climbCruiseDescend(drone.from, above(drone.pad, CLIMB), drone.ceiling, u)
      case 'land':
        return lerp3(above(drone.pad, CLIMB), drone.pad, ease(u))
    }
  }

  positionAt(index: number, t = this.t): Vec3 {
    return this.positionOf(this.drones[index], t)
  }

  private setPhase(drone: Drone, phase: DronePhase, at: number, seconds: number) {
    drone.from = this.positionOf(drone, at)
    drone.phase = phase
    drone.start = at
    drone.end = at + seconds
    if (phase === 'transit') drone.ceiling = this.legCeiling(drone.from, time => this.slotPosition(drone.slot!, time), at, drone.end)
    else if (phase === 'rtb') drone.ceiling = this.legCeiling(drone.from, () => above(drone.pad, CLIMB), at, drone.end)
  }

  /** Max of origin/target altitude and sampled terrain under every from→target(t) segment + clearance. */
  private legCeiling(from: Vec3, target: (t: number) => Vec3, start: number, end: number) {
    let ceiling = from[1]
    for (let s = 0; s <= 12; s += 1) {
      const to = target(start + ((end - start) * s) / 12)
      ceiling = Math.max(ceiling, to[1])
      for (let k = 0; k <= 32; k += 1) {
        const f = k / 32
        ceiling = Math.max(ceiling, heightAt(this.preset, from[0] + (to[0] - from[0]) * f, from[2] + (to[2] - from[2]) * f) + CRUISE_CLEARANCE)
      }
    }
    return ceiling
  }

  /** Completes the drone's current phase at `at`; returns the event it caused. */
  private complete(drone: Drone, at: number): Omit<FleetEvent, 'seq'>[] {
    const slot = drone.slot === null ? '' : slotId(drone.slot)
    switch (drone.phase) {
      case 'pad':
        this.setPhase(drone, 'launch', at, PHASE_SECONDS.launch)
        return [drone.replacing
          ? { t: at, id: drone.id, type: 'RSV_LAUNCH', reason: 'RESERVE_TASKED', detail: slot }
          : { t: at, id: drone.id, type: 'LAUNCH', reason: 'AUTHORED_SCHEDULE', detail: slot }]
      case 'launch':
        this.setPhase(drone, 'transit', at, PHASE_SECONDS.transit)
        return [{ t: at, id: drone.id, type: 'CLIMB_OUT', reason: 'CLIMB_COMPLETE', detail: `→${slot}` }]
      case 'transit': {
        this.setPhase(drone, 'active', at, Infinity)
        const events: Omit<FleetEvent, 'seq'>[] = []
        if (drone.replacing) {
          drone.replacing = false
          this.replacement = null
          events.push({ t: at, id: drone.id, type: 'SLOT_FILLED', reason: 'REPLACEMENT_COMPLETE', detail: slot })
        } else events.push({ t: at, id: drone.id, type: 'SLOT_JOIN', reason: 'TRANSIT_COMPLETE', detail: slot })
        if (!this.formed && this.drones.filter(d => d.phase === 'active').length === ACTIVE_SLOTS) {
          this.formed = true
          events.push({ t: at, id: 'FLEET', type: 'FLEET_FORMED', reason: 'ALL_SLOTS_ACTIVE', detail: `${ACTIVE_SLOTS}/${ACTIVE_SLOTS}` })
        }
        return events
      }
      case 'hold':
        this.setPhase(drone, 'rtb', at, PHASE_SECONDS.rtb)
        return [{ t: at, id: drone.id, type: 'RTB', reason: 'DROPOUT_RECOVERY', detail: 'PAD' }]
      case 'rtb':
        this.setPhase(drone, 'land', at, PHASE_SECONDS.land)
        return []
      case 'land':
        this.setPhase(drone, 'service', at, PHASE_SECONDS.service)
        return [{ t: at, id: drone.id, type: 'LANDED', reason: 'TOUCHDOWN', detail: 'PAD' }]
      case 'service':
        this.setPhase(drone, 'pad', at, Infinity)
        return [{ t: at, id: drone.id, type: 'RESERVE_READY', reason: 'TURNAROUND_COMPLETE', detail: 'POOL' }]
      case 'active':
        return []
    }
  }

  advance(dt: number) {
    if (!Number.isFinite(dt) || dt <= 0) return
    const t0 = this.t, t1 = t0 + dt
    const pending: Omit<FleetEvent, 'seq'>[] = []
    for (;;) {
      let next: Drone | null = null
      for (const drone of this.drones) if (drone.end <= t1 && (!next || drone.end < next.end)) next = drone
      if (!next) break
      pending.push(...this.complete(next, next.end))
    }
    for (const drone of this.drones) {
      if (drone.phase !== 'active' || drone.slot === null) continue
      const from = Math.max(t0, drone.start)
      const { coord, loop, offset } = this.legCoordinate(drone.slot, from)
      const last = this.legCoordinate(drone.slot, t1).coord
      for (let m = Math.floor(coord) + 1; m <= Math.floor(last); m += 1) {
        const at = (m / WAYPOINTS - offset) * loop.period
        if (at <= from) continue
        const wp = ((m % WAYPOINTS) + WAYPOINTS) % WAYPOINTS
        pending.push({ t: at, id: drone.id, type: 'WAYPOINT', reason: 'PATH_SEGMENT', detail: `${slotId(drone.slot)} W${wp}` })
      }
    }
    this.t = t1
    pending.sort((a, b) => a.t - b.t)
    this.emit(pending)
  }

  canDrop(): { ok: true } | { ok: false; reason: RejectReason } {
    if (!this.formed) return { ok: false, reason: 'FLEET_FORMING' }
    if (this.replacement) return { ok: false, reason: 'REPLACEMENT_ACTIVE' }
    if (!this.drones.some(d => d.phase === 'pad' && !Number.isFinite(d.end))) return { ok: false, reason: 'NO_RESERVE_READY' }
    return { ok: true }
  }

  /** Operator-triggered scripted dropout of the next scripted slot + reserve replacement. */
  requestDropout(): DropResult {
    const allowed = this.canDrop()
    if (!allowed.ok) {
      this.emit([{ t: this.t, id: 'OPS', type: 'DROP_REJECT', reason: allowed.reason, detail: '' }])
      return allowed
    }
    const slot = DROP_ORDER[this.dropCount % DROP_ORDER.length]
    this.dropCount += 1
    const dropped = this.drones.find(d => d.phase === 'active' && d.slot === slot)!
    const reserve = this.drones.find(d => d.phase === 'pad' && !Number.isFinite(d.end))!
    this.setPhase(dropped, 'hold', this.t, PHASE_SECONDS.hold)
    dropped.slot = null
    reserve.slot = slot
    reserve.replacing = true
    reserve.start = this.t
    reserve.end = this.t + RESERVE_DELAY
    this.replacement = { slot, dropped: dropped.index, reserve: reserve.index }
    this.emit([
      { t: this.t, id: dropped.id, type: 'DROPOUT', reason: 'OPERATOR_SCRIPTED', detail: slotId(slot) },
      { t: this.t, id: reserve.id, type: 'RSV_ASSIGN', reason: 'SLOT_VACANT', detail: `${slotId(slot)}←${dropped.id}` },
    ])
    return { ok: true, dropped: dropped.id, reserve: reserve.id, slot: slotId(slot) }
  }

  private emit(events: Omit<FleetEvent, 'seq'>[]) {
    for (const event of events) this.log.push({ ...event, seq: ++this.seq })
    if (this.log.length > MAX_EVENTS) this.log.splice(0, this.log.length - MAX_EVENTS)
  }

  snapshot(): FleetSnapshot {
    const counts: Record<DroneCategory, number> = { staged: 0, reserve: 0, transit: 0, active: 0, out: 0 }
    const drones = this.drones.map(drone => {
      const category = categoryOf(drone.phase, drone.end)
      counts[category] += 1
      return {
        id: drone.id, index: drone.index, phase: drone.phase, category,
        slot: drone.slot === null ? null : slotId(drone.slot),
        squad: drone.slot === null ? null : Math.floor(drone.slot / SQUAD_SIZE),
        position: this.positionOf(drone, this.t),
      }
    })
    const r = this.replacement
    return {
      t: this.t, formed: this.formed, drones, counts, drop: this.canDrop(),
      replacement: r && { slot: slotId(r.slot), dropped: droneId(r.dropped), reserve: droneId(r.reserve) },
      events: this.log.slice(), totalEvents: this.seq,
    }
  }

  phaseOf(index: number) {
    const drone = this.drones[index]
    return { phase: drone.phase, category: categoryOf(drone.phase, drone.end), squad: drone.slot === null ? null : Math.floor(drone.slot / SQUAD_SIZE) }
  }
}
