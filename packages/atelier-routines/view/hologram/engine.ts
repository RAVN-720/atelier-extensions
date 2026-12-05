/**
 * Procedural mannequin for the routine hologram: poses built with two-bone IK, a camera per move,
 * the body parts each move works and the joint angle it reads out. Pure math, no DOM.
 * Ported from the approved design canvas (Holo2). Units: metres-ish, y up, z towards the camera's default side.
 */
import type { MoveId } from '../../src/contracts/routines'

export type Vec3 = [number, number, number]

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const len = (a: Vec3) => Math.sqrt(dot(a, a))
export const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return mul(a, 1 / l) }
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k
export const lerp3 = (a: Vec3, b: Vec3, k: number): Vec3 => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)]
/** Cosine ease on 0..1 (clamped). */
export const ease = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x)))
/** 0 → 1 → 0 over period `p`. */
export const osc = (t: number, p: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / p)
export const DEG = Math.PI / 180

/** Segment lengths. */
export const L = { thigh: 0.46, shin: 0.46, upper: 0.29, fore: 0.27, sp1: 0.3, sp2: 0.28, neck: 0.15, hipW: 0.1, shW: 0.19 }

export const JOINTS = ['pelvis', 'chest', 'neck', 'head', 'shL', 'shR', 'hipL', 'hipR', 'elL', 'elR', 'haL', 'haR', 'knL', 'knR', 'ftL', 'ftR'] as const
export type Joint = typeof JOINTS[number]
export type ToeJoint = 'toeL' | 'toeR'

export type Body = Record<Joint, Vec3> & Partial<Record<ToeJoint, Vec3>> & {
  /** 0..1, how hard the move is working right now; pulses the amber parts. */
  effort: number
  /** One-sided moves (march, stretches): which side works, for the readout. */
  liftSide?: 'L' | 'R'
}

type Upper = Pick<Body, 'pelvis' | 'chest' | 'neck' | 'head' | 'shL' | 'shR' | 'hipL' | 'hipR'>
type Partial3 = Upper & Partial<Body>

/** Two-bone IK: the middle joint bends towards `pole`; an unreachable target is clamped onto the reach sphere. */
export function ik(root: Vec3, target: Vec3, l1: number, l2: number, pole: Vec3): { mid: Vec3; end: Vec3 } {
  const d = sub(target, root)
  const dn = norm(d)
  const dist = Math.min(Math.max(len(d), 0.05), l1 + l2 - 0.002)
  const a = (l1 * l1 + dist * dist - l2 * l2) / (2 * dist)
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a))
  const p = norm(sub(pole, mul(dn, dot(pole, dn))))
  return { mid: add(add(root, mul(dn, a)), mul(p, h)), end: add(root, mul(dn, dist)) }
}

/** Unit direction pitched forward by `p` and leaned towards +x by `r` (0, 0 = straight up). */
const dirP = (p: number, r = 0): Vec3 => [Math.sin(r) * Math.cos(p), Math.cos(r) * Math.cos(p), Math.sin(p)]
/** `v` turned about the depth axis so that up leans towards +x by `r`. */
const roll = (v: Vec3, r: number): Vec3 => [v[0] * Math.cos(r) + v[1] * Math.sin(r), -v[0] * Math.sin(r) + v[1] * Math.cos(r), v[2]]
/** Spine from the pelvis with forward pitches per segment (0 = upright) and optional side leans of the lower and upper spine. */
function upper(pelvis: Vec3, p1: number, p2: number, hp: number, r1 = 0, r2 = r1): Upper {
  const chest = add(pelvis, mul(dirP(p1, r1), L.sp1))
  const neck = add(chest, mul(dirP(p2, r2), L.sp2))
  const head = add(neck, mul(dirP(hp, r2), L.neck))
  return {
    pelvis, chest, neck, head,
    shL: add(neck, roll([-L.shW, -0.03, 0], r2)), shR: add(neck, roll([L.shW, -0.03, 0], r2)),
    hipL: add(pelvis, [-L.hipW, 0, 0]), hipR: add(pelvis, [L.hipW, 0, 0])
  }
}
/** Phase of `t` in a loop of `p` seconds, 0..p. */
const phase = (t: number, p: number) => ((t % p) + p) % p
/** Stretches switch sides at half of their loop: which side works, and 0..1 how far into the hold (eases in, and out before the switch). */
function sides(t: number, loop: number, rampIn: number, rampOut: number): { side: -1 | 1; k: number } {
  const ph = phase(t, loop), half = loop / 2
  const local = ph % half
  return { side: ph < half ? -1 : 1, k: ease(Math.min(1, local / rampIn, (half - local) / rampOut)) }
}
const rest = (sh: Vec3, sd: number): Vec3 => add(sh, [sd * 0.06, -0.54, 0.03])
const DEFAULT_TOE: Vec3 = [0, -0.06, 0.14]
function arms(b: Partial3, hL: Vec3, hR: Vec3, pL: Vec3, pR: Vec3) {
  const a = ik(b.shL, hL, L.upper, L.fore, pL), c = ik(b.shR, hR, L.upper, L.fore, pR)
  b.elL = a.mid; b.haL = a.end; b.elR = c.mid; b.haR = c.end
}
function legs(b: Partial3, fL: Vec3, fR: Vec3, pL: Vec3, pR: Vec3) {
  const a = ik(b.hipL, fL, L.thigh, L.shin, pL), c = ik(b.hipR, fR, L.thigh, L.shin, pR)
  b.knL = a.mid; b.ftL = a.end; b.knR = c.mid; b.ftR = c.end
}
const done = (b: Partial3, effort: number): Body => { b.effort = effort; return b as Body }

/** Standing at rest: the figure for unknown moves and the reference pose. */
function stand(): Body {
  const b: Partial3 = upper([0, 0.92, 0], 0, 0, 0)
  legs(b, [-0.13, 0.08, 0.03], [0.13, 0.08, 0.03], [-0.2, 0, 1], [0.2, 0, 1])
  arms(b, rest(b.shL, -1), rest(b.shR, 1), [0, 0, -1], [0, 0, -1])
  return done(b, 0)
}

const POSES: Record<MoveId, (t: number) => Body> = {
  squat(t) {
    const s = ease(osc(t, 3.4))
    const b: Partial3 = upper([0, lerp(0.92, 0.55, s), lerp(0, -0.2, s)], lerp(0, 38 * DEG, s), lerp(0, 30 * DEG, s), lerp(0, 12 * DEG, s))
    legs(b, [-0.17, 0.08, 0.04], [0.17, 0.08, 0.04], [-0.35, 0, 1], [0.35, 0, 1])
    const hand = (sh: Vec3, sd: number) => add(sh, lerp3([sd * 0.04, -0.54, 0.04], [sd * 0.02, -0.03, 0.54], s))
    arms(b, hand(b.shL, -1), hand(b.shR, 1), [-0.2, -0.3, -1], [0.2, -0.3, -1])
    return done(b, s)
  },
  pushup(t) {
    const s = ease(osc(t, 3))
    const e = lerp(30, 9, s) * DEG
    const knee: Vec3 = [0, 0.05, -0.45]
    const dir: Vec3 = [0, Math.sin(e), Math.cos(e)]
    const p = Math.PI / 2 - e
    const b: Partial3 = upper(add(knee, mul(dir, 0.46)), p, p, p + 10 * DEG)
    b.knL = add(knee, [-0.11, 0, 0]); b.knR = add(knee, [0.11, 0, 0])
    b.ftL = add(b.knL, [0, 0.2, -0.4]); b.ftR = add(b.knR, [0, 0.2, -0.4])
    b.toeL = add(b.ftL, [0, 0.01, -0.13]); b.toeR = add(b.ftR, [0, 0.01, -0.13])
    arms(b, [-0.25, 0.02, 0.46], [0.25, 0.02, 0.46], [-0.8, 0.6, -0.2], [0.8, 0.6, -0.2])
    return done(b, s)
  },
  jack(t) {
    const P = 2.6, ph = (((t % P) + P) % P) / P
    const side = ph < 0.5 ? -1 : 1
    const s = Math.sin(Math.PI * ((ph % 0.5) / 0.5))
    const b: Partial3 = upper([side * 0.05 * s, 0.92 - 0.04 * s, 0], 0, 0, 0)
    const out: Vec3 = [side * (0.12 + 0.3 * s), 0.08 + 0.04 * Math.sin(Math.PI * s), 0.03]
    const stay: Vec3 = [-side * 0.12, 0.08, 0.03]
    legs(b, side < 0 ? out : stay, side < 0 ? stay : out, [-0.2, 0, 1], [0.2, 0, 1])
    const a = lerp(12, 160, s) * DEG
    const hand = (sh: Vec3, sd: number) => add(sh, mul([sd * Math.sin(a), -Math.cos(a), 0.08], 0.55))
    arms(b, hand(b.shL, -1), hand(b.shR, 1), [0, 0, -1], [0, 0, -1])
    return done(b, s)
  },
  plank(t) {
    const br = Math.sin((t * 2 * Math.PI) / 3.5) * 0.01
    const e = 11 * DEG
    const toe: Vec3 = [0, 0.02, -0.82]
    const dir: Vec3 = [0, Math.sin(e), Math.cos(e)]
    const pelvis = add(toe, mul(dir, 0.92))
    pelvis[1] += br
    const p = Math.PI / 2 - e
    const b: Partial3 = upper(pelvis, p, p, p + 12 * DEG)
    b.ftL = [-0.11, 0.12, -0.74]; b.ftR = [0.11, 0.12, -0.74]
    b.toeL = [-0.11, 0.02, -0.84]; b.toeR = [0.11, 0.02, -0.84]
    b.knL = lerp3(b.hipL, b.ftL, 0.5); b.knR = lerp3(b.hipR, b.ftR, 0.5)
    b.elL = [b.shL[0] + 0.02, 0.04, b.shL[2] + 0.02]; b.elR = [b.shR[0] - 0.02, 0.04, b.shR[2] + 0.02]
    b.haL = [-0.07, 0.04, b.shL[2] + 0.27]; b.haR = [0.07, 0.04, b.shR[2] + 0.27]
    return done(b, 0.7 + 0.3 * Math.sin(t * 2))
  },
  march(t) {
    const P = 1.5, ph = (((t % P) + P) % P) / P
    const leftUp = ph < 0.5
    const s = Math.sin(Math.PI * ((ph % 0.5) / 0.5))
    const b: Partial3 = upper([0, 0.92 + 0.01 * s, 0], 0, 0, 0)
    const lift = (x: number): Vec3 => [x, 0.08 + 0.38 * s, 0.04 + 0.22 * s]
    legs(b, leftUp ? lift(-0.11) : [-0.11, 0.08, 0.03], leftUp ? [0.11, 0.08, 0.03] : lift(0.11), [0, 0, 1], [0, 0, 1])
    const sw = (sh: Vec3, fwd: boolean) => { const a = (fwd ? 45 : -25) * DEG * s; return add(sh, mul([0, -Math.cos(a), Math.sin(a)], 0.46)) }
    arms(b, sw(b.shL, !leftUp), sw(b.shR, leftUp), [0, -0.2, -1], [0, -0.2, -1])
    const body = done(b, s)
    body.liftSide = leftUp ? 'L' : 'R'
    return body
  },
  armcircle(t) {
    const w = (2 * Math.PI * t) / 1.5
    const b: Partial3 = upper([0, 0.92, 0], 0, 0, 0)
    legs(b, [-0.15, 0.08, 0.03], [0.15, 0.08, 0.03], [-0.2, 0, 1], [0.2, 0, 1])
    const h = (sh: Vec3, sd: number) => add(sh, [sd * 0.53, 0.12 * Math.sin(w), 0.12 * Math.cos(w)])
    arms(b, h(b.shL, -1), h(b.shR, 1), [0, -1, 0], [0, -1, 0])
    return done(b, 0.6)
  },
  catcow(t) {
    const s = ease(osc(t, 5))
    const pelvis: Vec3 = [0, 0.5, -0.15]
    const neck: Vec3 = [0, 0.57, 0.4]
    const chest = add(lerp3(pelvis, neck, 0.5), [0, lerp(-0.07, 0.1, s), 0])
    const head = add(neck, mul(norm([0, lerp(0.75, -0.8, s), lerp(0.7, 0.55, s)]), 0.15))
    const b: Partial3 = {
      pelvis, chest, neck, head,
      shL: [-0.19, 0.55, 0.4], shR: [0.19, 0.55, 0.4],
      hipL: [-0.1, 0.5, -0.15], hipR: [0.1, 0.5, -0.15],
      knL: [-0.11, 0.05, -0.15], knR: [0.11, 0.05, -0.15],
      ftL: [-0.11, 0.06, -0.6], ftR: [0.11, 0.06, -0.6],
      toeL: [-0.11, 0.02, -0.74], toeR: [0.11, 0.02, -0.74]
    }
    arms(b, [-0.2, 0.04, 0.42], [0.2, 0.04, 0.42], [0, 0, -1], [0, 0, -1])
    return done(b, s)
  },
  hipcircle(t) {
    // One circle every 4 s, reversing at half of the 16 s loop (順逆各半); the chest stays over the feet.
    const P = 16, ph = phase(t, P)
    const th = (2 * Math.PI * (ph < P / 2 ? ph : P - ph)) / 4
    const r = 0.07
    const pelvis: Vec3 = [r * Math.cos(th), 0.9, r * Math.sin(th)]
    const r1 = Math.asin((-0.9 * pelvis[0]) / L.sp1), p1 = Math.asin((-0.9 * pelvis[2]) / L.sp1)
    const b: Partial3 = upper(pelvis, p1, 0.25 * p1, 0, r1, 0.25 * r1)
    legs(b, [-0.16, 0.08, 0.03], [0.16, 0.08, 0.03], [-0.35, 0, 1], [0.35, 0, 1])
    // Hands on the hips, elbows out.
    const hand = (hip: Vec3, sd: number) => add(hip, [sd * 0.1, 0.08, 0.03])
    arms(b, hand(b.hipL, -1), hand(b.hipR, 1), [-1, 0.1, -0.5], [1, 0.1, -0.5])
    return done(b, 0.55 + 0.25 * Math.abs(Math.sin(th)))
  },
  quadstretch(t) {
    // Stand on one leg, the other heel pulled to the glute by the same-side hand, knees together; left then right.
    // The lifted leg is posed by angle so the knee stays down while the heel swings back and up around it.
    const { side, k } = sides(t, 20, 1.4, 1)
    const br = Math.sin((2 * Math.PI * t) / 5)
    // The standing leg straightens a little under the weight.
    const b: Partial3 = upper([-side * 0.035 * k, lerp(0.9, 0.97, k) + 0.003 * br, 0], 2 * DEG * k, 0, 0)
    const hip = side < 0 ? b.hipL : b.hipR
    // k = 0 matches the soft-kneed stand (foot on the floor under the hip).
    const thighBack = lerp(-27, 6 + br, k) * DEG, shinBack = thighBack + lerp(54, 146, k) * DEG
    const knee = add(hip, [side * lerp(0.02, -0.035, k), -L.thigh * Math.cos(thighBack), -L.thigh * Math.sin(thighBack)])
    const ankle = add(knee, [0, -L.shin * Math.cos(shinBack), -L.shin * Math.sin(shinBack)])
    // The foot turns with the shin: toes forward on the floor, pointing back at the glute.
    const toeTurn = shinBack - lerp(27, 0, k) * DEG
    const toeOff: Vec3 = [0, DEFAULT_TOE[1] * Math.cos(toeTurn) - DEFAULT_TOE[2] * Math.sin(toeTurn), DEFAULT_TOE[1] * Math.sin(toeTurn) + DEFAULT_TOE[2] * Math.cos(toeTurn)]
    const standing: Vec3 = [-side * lerp(0.12, 0.08, k), 0.08, lerp(0.03, 0, k)]
    const support = ik(side < 0 ? b.hipR : b.hipL, standing, L.thigh, L.shin, [-side * 0.15, 0, 1])
    if (side < 0) { b.knL = knee; b.ftL = ankle; b.toeL = add(ankle, toeOff); b.knR = support.mid; b.ftR = support.end; b.toeR = add(support.end, DEFAULT_TOE) }
    else { b.knR = knee; b.ftR = ankle; b.toeR = add(ankle, toeOff); b.knL = support.mid; b.ftL = support.end; b.toeL = add(support.end, DEFAULT_TOE) }
    const grip = add(ankle, mul(toeOff, 0.45))
    const shLift = side < 0 ? b.shL : b.shR, shFree = side < 0 ? b.shR : b.shL
    const hold = lerp3(rest(shLift, side), grip, k)
    const balance = lerp3(rest(shFree, -side), add(shFree, [-side * 0.2, -0.47, 0.1]), k)
    arms(b, side < 0 ? hold : balance, side < 0 ? balance : hold, [-0.6, 0, side < 0 ? -1 : -0.2], [0.6, 0, side < 0 ? -0.2 : -1])
    const body = done(b, 0.4 + 0.45 * k + 0.1 * br)
    body.liftSide = side < 0 ? 'L' : 'R'
    return body
  },
  hamstretch(t) {
    // A long stance: sit into the bent back leg (its thigh steeper than the front leg, so the legs never cross in profile); the front leg
    // reaches forward straight, heel down, toes up;
    // hinge from the hips with a flat back, hands on the bent thigh; left then right.
    const { side, k } = sides(t, 20, 1.6, 1.2)
    const br = osc(t, 5)
    const hinge = k * lerp(50, 56, br) * DEG
    const b: Partial3 = upper([0, lerp(0.92, 0.78, k), lerp(0, -0.18, k)], hinge, hinge, hinge - 12 * DEG * k)
    const front = lerp3([side * 0.12, 0.08, 0.03], [side * 0.1, 0.07, 0.42], k)
    const back = lerp3([-side * 0.12, 0.08, 0.03], [-side * 0.12, 0.08, -0.35], k)
    const frontPole: Vec3 = [side * 0.1, 0, 1], backPole: Vec3 = [-side * 0.2, 0, 1]
    legs(b, side < 0 ? front : back, side < 0 ? back : front, side < 0 ? frontPole : backPole, side < 0 ? backPole : frontPole)
    const toeUp = lerp3(DEFAULT_TOE, [0, 0.1, 0.09], k)
    b.toeL = add(b.ftL!, side < 0 ? toeUp : DEFAULT_TOE)
    b.toeR = add(b.ftR!, side < 0 ? DEFAULT_TOE : toeUp)
    const backHip = side < 0 ? b.hipR : b.hipL, backKnee = side < 0 ? b.knR! : b.knL!
    const thigh = add(lerp3(backHip, backKnee, 0.55), [0, 0.06, 0.03])
    const hand = (sh: Vec3, sd: number) => lerp3(rest(sh, sd), add(thigh, [sd * 0.05, 0, 0]), k)
    arms(b, hand(b.shL, -1), hand(b.shR, 1), [-1, 0, 0.3], [1, 0, 0.3])
    const body = done(b, 0.4 + 0.5 * k * (0.8 + 0.2 * br))
    body.liftSide = side < 0 ? 'L' : 'R'
    return body
  },
  chestopener(t) {
    // Hands clasped behind the back, straight arms drawn back and down, shoulder blades squeezed, chest up; the breath lifts the arms.
    const br = ease(osc(t, 5))
    // Standing tall: knees nearly straight.
    const b: Partial3 = upper([0, 0.985, 0.01], -1 * DEG - 1 * DEG * br, -4 * DEG - 3 * DEG * br, -6 * DEG - 3 * DEG * br)
    b.shL = add(b.shL, [0.02, -0.01, -0.04]); b.shR = add(b.shR, [-0.02, -0.01, -0.04])
    legs(b, [-0.12, 0.08, 0.01], [0.12, 0.08, 0.01], [-0.2, 0, 1], [0.2, 0, 1])
    const a = lerp(22, 36, br) * DEG
    const hand = (sh: Vec3, sd: number): Vec3 => {
      const inward = sd * 0.035 - sh[0]
      const reach = Math.sqrt(Math.max(0, 0.557 * 0.557 - inward * inward))
      return [sd * 0.035, sh[1] - reach * Math.cos(a), sh[2] - reach * Math.sin(a)]
    }
    arms(b, hand(b.shL, -1), hand(b.shR, 1), [-0.6, 0, -1], [0.6, 0, -1])
    return done(b, 0.5 + 0.4 * br)
  }
}

export const MOVE_IDS = Object.keys(POSES) as MoveId[]
const known = (move: string | null | undefined): move is MoveId => Boolean(move && move in POSES)

/** The body for `move` at time `t` seconds; unknown or missing moves stand still. */
export function pose(move: MoveId | string | null | undefined, t: number): Body {
  return known(move) ? POSES[move](t) : stand()
}

/** A representative still frame (the deepest point of the move) for reduced motion. */
export const STILL_T: Record<MoveId, number> = {
  squat: 1.7, pushup: 1.5, jack: 0.65, plank: 0, march: 0.375, armcircle: 0.4, catcow: 2.5,
  hipcircle: 1, quadstretch: 5, hamstretch: 5, chestopener: 2.5
}
export function stillPose(move: MoveId | string | null | undefined): Body {
  return pose(move, known(move) ? STILL_T[move] : 0)
}

/** Blend two bodies joint by joint (k = 0 → a, 1 → b). */
export function mix(a: Body, b: Body, k: number): Body {
  const out = { ...b } as Body
  const record = out as unknown as Record<string, unknown>
  const from = a as unknown as Record<string, unknown>
  for (const key of Object.keys(b)) {
    const value = (b as unknown as Record<string, unknown>)[key]
    if (Array.isArray(value) && Array.isArray(from[key])) record[key] = lerp3(from[key] as Vec3, value as Vec3, k)
  }
  return out
}

export interface Camera { yaw: number; ty: number; tz: number; tilt: number; zoom: number }
const FLOOR_MOVES: ReadonlySet<string> = new Set(['pushup', 'plank', 'catcow'])
const STANDING_CAM: Camera = { yaw: 32 * DEG, ty: 0.86, tz: 0, tilt: 10 * DEG, zoom: 1.02 }
/** Stretches whose shape only reads in profile: the folded shin behind the glute, the hip hinge over a straight leg, hands clasped behind. */
const PROFILE_CAMS: Partial<Record<MoveId, Camera>> = {
  quadstretch: { ...STANDING_CAM, yaw: 88 * DEG },
  hamstretch: { yaw: 72 * DEG, ty: 0.66, tz: 0.03, tilt: 10 * DEG, zoom: 1.05 },
  chestopener: { ...STANDING_CAM, ty: 0.9, yaw: 100 * DEG }
}
/** Floor moves are seen more from the side and lower; standing ones three-quarter; some stretches in profile. */
export function camFor(move: MoveId | string | null | undefined): Camera {
  if (known(move) && PROFILE_CAMS[move]) return { ...PROFILE_CAMS[move]! }
  return move && FLOOR_MOVES.has(move)
    ? { yaw: 62 * DEG, ty: 0.32, tz: -0.14, tilt: 16 * DEG, zoom: 1.15 }
    : { ...STANDING_CAM }
}

export type BodyPart = 'core' | 'chest' | 'neck' | 'shoulder' | 'upperarm' | 'forearm' | 'hand' | 'thigh' | 'calf' | 'foot' | 'head'
/** Parts each move works, drawn amber; the value scales the glow. */
export const FOCUS: Record<MoveId, Partial<Record<BodyPart, number>>> = {
  squat: { thigh: 1, core: 0.6 },
  pushup: { chest: 1, upperarm: 1, shoulder: 0.7 },
  jack: { shoulder: 1, thigh: 0.7, calf: 0.7 },
  plank: { core: 1, shoulder: 0.7 },
  march: { thigh: 1, core: 0.6 },
  armcircle: { shoulder: 1, upperarm: 0.8 },
  catcow: { core: 1, chest: 0.6 },
  hipcircle: { core: 1, thigh: 0.5 },
  quadstretch: { thigh: 1 },
  hamstretch: { thigh: 1 },
  chestopener: { chest: 1, shoulder: 0.8 }
}
export const focusFor = (move: MoveId | string | null | undefined): Partial<Record<BodyPart, number>> => known(move) ? FOCUS[move] : {}

export interface Callout { at: Joint; a: Joint; c: Joint; label: string; target: number }
/** The joint angle each move reads out, with its target. */
export const CALLOUTS: Partial<Record<MoveId, Callout>> = {
  squat: { at: 'knR', a: 'hipR', c: 'ftR', label: '膝', target: 90 },
  pushup: { at: 'elR', a: 'shR', c: 'haR', label: '手肘', target: 90 },
  jack: { at: 'shR', a: 'hipR', c: 'haR', label: '手臂', target: 160 },
  plank: { at: 'hipR', a: 'shR', c: 'ftR', label: '身體', target: 180 },
  march: { at: 'hipL', a: 'shL', c: 'knL', label: '抬腿', target: 90 },
  quadstretch: { at: 'knL', a: 'hipL', c: 'ftL', label: '膝', target: 35 },
  hamstretch: { at: 'knL', a: 'hipL', c: 'ftL', label: '前膝', target: 180 }
}

/** Angle at `b` between `a` and `c`, in degrees. */
export function angleAt(a: Vec3, b: Vec3, c: Vec3): number {
  return Math.acos(Math.max(-1, Math.min(1, dot(norm(sub(a, b)), norm(sub(c, b)))))) / DEG
}

export interface CalloutReading { joint: Joint; label: string; degrees: number; target: number; good: boolean }
const mirrored = (joint: Joint) => joint.replace(/L$/, 'R') as Joint
/** The move's readout on this body (one-sided moves read whichever side works, `liftSide`); null for moves without one. */
export function calloutAngle(move: MoveId | string | null | undefined, body: Body): CalloutReading | null {
  const co = known(move) ? CALLOUTS[move] : undefined
  if (!co) return null
  const right = body.liftSide === 'R'
  const at: Joint = right ? mirrored(co.at) : co.at
  const a: Joint = right ? mirrored(co.a) : co.a
  const c: Joint = right ? mirrored(co.c) : co.c
  const degrees = Math.round(angleAt(body[a], body[at], body[c]))
  return { joint: at, label: co.label, degrees, target: co.target, good: Math.abs(degrees - co.target) <= 12 }
}
