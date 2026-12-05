// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DEG } from './engine'
import { bandTilt, clampTilt, moving, nearestTurn, releaseVelocity, rubberband, stepOrbit, TILT_MAX, TILT_MIN, unbandTilt, type Orbit } from './orbit'

const run = (orbit: Orbit, seconds: number, dt = 1 / 60) => {
  let o = orbit
  for (let t = 0; t < seconds; t += dt) o = stepOrbit(o, dt)
  return o
}

describe('hologram orbit', () => {

  it('keeps tilt between eye level and 60°, rubber-banding past either end', () => {
    expect(clampTilt(-0.3)).toBe(TILT_MIN)
    expect(clampTilt(2)).toBe(TILT_MAX)
    expect(bandTilt(30 * DEG)).toBe(30 * DEG)
    const pulled = bandTilt(TILT_MAX + 1)
    expect(pulled).toBeGreaterThan(TILT_MAX)
    expect(pulled).toBeLessThan(TILT_MAX + 12 * DEG)
    // Never more than a few degrees under eye level: the camera stays above the floor.
    expect(bandTilt(-5)).toBeGreaterThan(-3 * DEG)
    expect(rubberband(0.01, 1)).toBeCloseTo(0.0055, 3)
    for (const raw of [TILT_MAX + 0.05, TILT_MAX + 0.4, TILT_MIN - 0.02, 0.4]) expect(unbandTilt(bandTilt(raw))).toBeCloseTo(raw, 6)
  })

  it('takes the short way round to a reset', () => {
    expect(nearestTurn(5 * Math.PI * 2 + 0.3, 0.5)).toBeCloseTo(0.3)
    expect(nearestTurn(-Math.PI * 2 * 3 + 1, 0.5)).toBeCloseTo(1)
    expect(nearestTurn(0.5 + Math.PI * 0.9, 0.5)).toBeCloseTo(0.5 + Math.PI * 0.9)
  })

  it('carries a flick and decays it like a scroll, the same at any frame rate', () => {
    const start: Orbit = { yaw: 0, tilt: 20 * DEG, vYaw: 3, vTilt: 0 }
    const fast = run(start, 4, 1 / 120)
    const slow = run(start, 4, 1 / 30)
    expect(fast.vYaw).toBe(0)
    expect(moving(fast)).toBe(false)
    // Apple's projection: v · 0.998 / (1 − 0.998) / 1000 ≈ 0.5 s worth of the release speed.
    expect(fast.yaw).toBeCloseTo(1.5, 1)
    expect(slow.yaw).toBeCloseTo(fast.yaw, 2)
    const early = stepOrbit(start, 0.1)
    expect(early.vYaw).toBeLessThan(3)
    expect(early.yaw).toBeGreaterThan(0.2)
  })

  it('springs a tilt past the top back to the limit without passing the hard stop', () => {
    let o: Orbit = { yaw: 0, tilt: TILT_MAX - 0.05, vYaw: 0, vTilt: 4 }
    let peak = 0
    for (let i = 0; i < 240; i++) { o = stepOrbit(o, 1 / 60); peak = Math.max(peak, o.tilt) }
    expect(peak).toBeGreaterThan(TILT_MAX)
    expect(peak).toBeLessThanOrEqual(TILT_MAX + 12 * DEG)
    expect(o.tilt).toBe(TILT_MAX)
    expect(moving(o)).toBe(false)
    const low = run({ yaw: 0, tilt: TILT_MIN - 2 * DEG, vYaw: 0, vTilt: 0 }, 1.5)
    expect(low.tilt).toBe(TILT_MIN)
  })

  it('throws only the last stretch of a drag, and nothing after the pointer rested', () => {
    const samples = [{ t: 0, x: 0, y: 0 }, { t: 200, x: 10, y: 0 }, { t: 250, x: 60, y: 5 }, { t: 300, x: 110, y: 10 }]
    expect(releaseVelocity(samples, 305)).toEqual([1000, 100])
    expect(releaseVelocity(samples, 420)).toEqual([0, 0])
    expect(releaseVelocity([{ t: 10, x: 0, y: 0 }], 12)).toEqual([0, 0])
    expect(releaseVelocity([], 0)).toEqual([0, 0])
  })
})
