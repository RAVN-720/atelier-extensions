// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { add, calloutAngle, camFor, ik, JOINTS, len, lerp3, MOVE_IDS, mul, norm, pose, stillPose, sub, type Vec3 } from './engine'

const finite = (v: Vec3) => v.length === 3 && v.every(Number.isFinite)

describe('hologram poses', () => {
  const moves = [...MOVE_IDS, null, undefined, 'jumpsquat']
  it.each(moves.map(move => [String(move), move]))('%s has finite joints at every time', (_name, move) => {
    for (const t of [0, 0.4, 1.3, 2.7, 7.1]) {
      const body = pose(move, t)
      for (const joint of JOINTS) expect(finite(body[joint]), `${String(move)} ${joint} @${t}`).toBe(true)
      if (body.toeL) expect(finite(body.toeL)).toBe(true)
      expect(Number.isFinite(body.effort)).toBe(true)
    }
    expect(Object.values(camFor(move)).every(Number.isFinite)).toBe(true)
  })

  it('covers every move id the contract names', () => {
    expect([...MOVE_IDS].sort()).toEqual(['armcircle', 'catcow', 'chestopener', 'hamstretch', 'hipcircle', 'jack', 'march', 'plank', 'pushup', 'quadstretch', 'squat'])
  })

  it.each(['hipcircle', 'quadstretch', 'hamstretch', 'chestopener'])('%s keeps a foot on the floor and nothing below it', move => {
    for (let t = 0; t < 20; t += 0.25) {
      const body = pose(move, t)
      expect(Math.min(body.ftL[1], body.ftR[1]), `${move} @${t}`).toBeLessThan(0.1)
      for (const joint of JOINTS) expect(body[joint][1], `${move} ${joint} @${t}`).toBeGreaterThan(0.02)
    }
  })

})

describe('ik', () => {
  it('keeps both segment lengths when the target is reachable', () => {
    const root: Vec3 = [0, 1, 0]
    for (const target of [[0.2, 0.3, 0.1], [0, 0.5, 0.4], [-0.3, 0.8, 0.2]] as Vec3[]) {
      const { mid, end } = ik(root, target, 0.46, 0.46, [0, 0, 1])
      expect(len(sub(mid, root))).toBeCloseTo(0.46, 5)
      expect(len(sub(end, mid))).toBeCloseTo(0.46, 5)
      expect(end[0]).toBeCloseTo(target[0], 5)
      expect(end[1]).toBeCloseTo(target[1], 5)
    }
  })

})

describe('joint angles', () => {

  it('squat knee goes from a soft standing bend to about 90° at the bottom', () => {
    const standing = calloutAngle('squat', pose('squat', 0))!
    const bottom = calloutAngle('squat', stillPose('squat'))!
    expect(standing.label).toBe('膝')
    // The design's standing frame keeps a soft knee (~133°), not a locked one.
    expect(standing.degrees).toBeGreaterThan(125)
    expect(standing.degrees - bottom.degrees).toBeGreaterThan(30)
    expect(bottom.degrees).toBeLessThanOrEqual(100)
  })

  it('stretches hold one side, then switch at half of the loop', () => {
    const quadL = pose('quadstretch', 5), quadR = pose('quadstretch', 15)
    expect(quadL.liftSide).toBe('L')
    expect(quadL.ftL[1]).toBeGreaterThan(0.75)
    expect(quadR.liftSide).toBe('R')
    expect(quadR.ftR[1]).toBeGreaterThan(0.75)
    // Heel at the glute: the knee folds right up and the hand holds the foot.
    expect(calloutAngle('quadstretch', quadL)).toMatchObject({ joint: 'knL', good: true })
    const fingertip = add(quadL.haL, mul(norm(sub(quadL.haL, quadL.elL)), 0.09))
    expect(len(sub(fingertip, lerp3(quadL.ftL, quadL.toeL!, 0.45)))).toBeLessThan(0.08)
    const ham = pose('hamstretch', 5)
    expect(calloutAngle('hamstretch', ham)).toMatchObject({ joint: 'knL', good: true })
    expect(ham.ftL[2]).toBeGreaterThan(0.3)
    // Hinged forward from the hips: the head is well in front of the pelvis.
    expect(ham.head[2] - ham.pelvis[2]).toBeGreaterThan(0.35)
    expect(calloutAngle('hamstretch', pose('hamstretch', 15))!.joint).toBe('knR')
  })

})
