/**
 * Drag-to-orbit for the hologram camera: the user's own yaw and tilt over the move's default camera.
 * Pure math, no DOM. Yaw turns without limit; tilt stays between eye level and looking down, with a
 * rubber band past either end. A release carries its velocity and decays like a scroll flick.
 */
import { DEG } from './engine'

export const TILT_MIN = 0
export const TILT_MAX = 60 * DEG
/** How far past a tilt limit a drag can pull (asymptote of the rubber band). Below eye level stays small: never under the floor. */
const OVER_TOP = 12 * DEG
const OVER_BOTTOM = 3 * DEG
/** One full turn across 1.5 stage widths, the feel of turning a model on a turntable. */
export const TURN_WIDTHS = 1.5
export const KEY_YAW = 15 * DEG
export const KEY_TILT = 10 * DEG
/** Apple's scroll deceleration per millisecond. */
const DECEL = 0.998
const STOP_SPEED = 0.02
/** Critically damped spring back to a tilt limit (response in seconds). */
const SPRING_RESPONSE = 0.3
const TAU = Math.PI * 2

export interface Orbit {
  yaw: number
  tilt: number
  /** Radians per second; zero when at rest. */
  vYaw: number
  vTilt: number
}

/** Radians per pixel of drag for a stage `width` CSS pixels wide. */
export const radiansPerPixel = (width: number) => TAU / (TURN_WIDTHS * Math.max(1, width))

/** Progressive resistance past a bound: follows 1:1 at first and approaches `limit`. */
export function rubberband(over: number, limit: number, constant = 0.55): number {
  return (over * limit * constant) / (limit + constant * Math.abs(over))
}

/** Tilt as shown while dragging to `raw`: inside the limits as is, past them through the rubber band. */
export function bandTilt(raw: number): number {
  if (raw > TILT_MAX) return TILT_MAX + rubberband(raw - TILT_MAX, OVER_TOP)
  if (raw < TILT_MIN) return TILT_MIN + rubberband(raw - TILT_MIN, OVER_BOTTOM)
  return raw
}
export const clampTilt = (tilt: number) => Math.min(TILT_MAX, Math.max(TILT_MIN, tilt))
/** The hard floor and ceiling a spring overshoot may never pass. */
const safeTilt = (tilt: number) => Math.min(TILT_MAX + OVER_TOP, Math.max(TILT_MIN - OVER_BOTTOM, tilt))

/** Inverse of `bandTilt`, so a grab during a rubber-banded spring-back continues from what is on screen. */
export function unbandTilt(shown: number): number {
  const inverse = (over: number, limit: number, c = 0.55) => {
    const a = Math.min(Math.abs(over), limit * 0.999)
    return Math.sign(over) * (a * limit) / (c * (limit - a))
  }
  if (shown > TILT_MAX) return TILT_MAX + inverse(shown - TILT_MAX, OVER_TOP)
  if (shown < TILT_MIN) return TILT_MIN + inverse(shown - TILT_MIN, OVER_BOTTOM)
  return shown
}

/** `yaw` moved by whole turns to sit within half a turn of `target`, so a reset takes the short way round. */
export function nearestTurn(yaw: number, target: number): number {
  return yaw - Math.round((yaw - target) / TAU) * TAU
}

export const moving = (orbit: Orbit) => orbit.vYaw !== 0 || orbit.vTilt !== 0 || orbit.tilt > TILT_MAX || orbit.tilt < TILT_MIN

/** Advances a released orbit by `dt` seconds: momentum decays, a tilt past a limit springs back to it. */
export function stepOrbit(orbit: Orbit, dt: number): Orbit {
  if (dt <= 0) return orbit
  const decay = Math.pow(DECEL, dt * 1000)
  let { yaw, tilt, vYaw, vTilt } = orbit
  yaw += vYaw * (decay - 1) / Math.log(DECEL) / 1000
  vYaw *= decay
  if (Math.abs(vYaw) < STOP_SPEED) vYaw = 0
  const bound = tilt > TILT_MAX ? TILT_MAX : tilt < TILT_MIN ? TILT_MIN : null
  if (bound === null) {
    // A flick that carries past a limit springs back from there on the next step.
    tilt += vTilt * (decay - 1) / Math.log(DECEL) / 1000
    vTilt *= decay
    if (Math.abs(vTilt) < STOP_SPEED && tilt >= TILT_MIN && tilt <= TILT_MAX) vTilt = 0
  } else {
    // Exact critically damped spring: x(t) = (x0 + (v0 + ωx0)t)e^(−ωt).
    const w = TAU / SPRING_RESPONSE
    const x0 = tilt - bound, v0 = vTilt
    const e = Math.exp(-w * dt)
    const x = (x0 + (v0 + w * x0) * dt) * e
    const v = (v0 - w * (v0 + w * x0) * dt) * e
    tilt = bound + x
    vTilt = v
    if (Math.abs(x) < 0.0005 && Math.abs(v) < STOP_SPEED) { tilt = bound; vTilt = 0 }
  }
  return { yaw, tilt: safeTilt(tilt), vYaw, vTilt }
}

/** A pointer sample for the release velocity. */
export interface Sample { t: number; x: number; y: number }
/** Only the last stretch of a drag counts; a finger that stopped before lifting throws nothing. */
const VELOCITY_WINDOW_MS = 100
const STILL_MS = 60

/** Release velocity in pixels per second from recent samples, `[0, 0]` when the pointer rested before release. */
export function releaseVelocity(samples: readonly Sample[], upAt: number): [number, number] {
  const last = samples[samples.length - 1]
  if (!last || upAt - last.t > STILL_MS) return [0, 0]
  const recent = samples.filter(sample => last.t - sample.t <= VELOCITY_WINDOW_MS)
  const first = recent[0]!
  const span = (last.t - first.t) / 1000
  if (span <= 0) return [0, 0]
  return [(last.x - first.x) / span, (last.y - first.y) / span]
}
