/**
 * Canvas renderer for the routine hologram: wire tubes with a fresnel rim, amber worked parts,
 * joint dots, a floor reflection, projector floor and beam, a light sweep, scanlines, a brief glitch
 * and the joint-angle readout. Ported from the approved design canvas (Holo2).
 */
import type { MoveId } from '../../src/contracts/routines'
import { add, calloutAngle, cross, DEG, focusFor, lerp, lerp3, len, mul, norm, sub, type Body, type BodyPart, type Camera, type Vec3 } from './engine'

export type Rgb = [number, number, number]
export interface HologramPalette {
  wire: Rgb
  worked: Rgb
  good: Rgb
  glow: Rgb
  /** CSS colour of the readout plate. */
  labelBg: string
  /** CSS colour of the readout's second line. */
  labelInk: string
  font: string
}

export const DEFAULT_PALETTE: HologramPalette = {
  wire: [150, 220, 255],
  worked: [255, 200, 125],
  good: [143, 208, 162],
  glow: [110, 195, 255],
  labelBg: 'rgba(10,17,24,0.82)',
  labelInk: 'rgba(192,204,216,0.9)',
  font: 'Inter, "Noto Sans TC", sans-serif'
}

export interface DrawFrame {
  /** Backing-store size in device pixels. */
  W: number
  H: number
  dpr: number
  body: Body
  cam: Camera
  move: MoveId | string | null | undefined
  /** 0..1 while blending from the previous move; the readout waits for 1. */
  blend: number
  /** Seconds, drives the projector effects. */
  time: number
  /** Overall opacity: 1 work, 0.5 preview, 0.7 paused. */
  alpha: number
  palette?: HologramPalette
  /** False under reduced motion: no flicker, sweep, glitch, particles, ripples, spinning arcs or camera sway. */
  effects?: boolean
  /** 0..1 weight of the automatic camera sway (default 1); 0 while the user holds their own angle. */
  sway?: number
}

/** The automatic yaw sway at `time` seconds, at full weight. */
export const swayYaw = (time: number) => 10 * DEG * Math.sin(time * 0.28)

type P2 = [number, number, number]
const LV = 4
const clamp01 = (a: number) => Math.max(0, Math.min(1, a))
const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${clamp01(a).toFixed(3)})`
/** Slightly lighter ink for the floor and particles, derived from the glow colour. */
const lift = (c: Rgb, k: number): Rgb => [Math.round(lerp(c[0], 255, k)), Math.round(lerp(c[1], 255, k)), Math.round(lerp(c[2], 255, k))]

export function drawHologram(canvas: HTMLCanvasElement, frame: DrawFrame): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const { W, H, dpr, cam, move, blend, time } = frame
  const al = frame.alpha
  const pal = frame.palette ?? DEFAULT_PALETTE
  const fx = frame.effects !== false
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.clearRect(0, 0, W, H)

  const b: Body = { ...frame.body }
  const toe = (f: Vec3, k: 'toeL' | 'toeR') => b[k] ?? add(f, [0, -0.06, 0.14])
  b.toeL = toe(b.ftL, 'toeL')
  b.toeR = toe(b.ftR, 'toeR')
  const tipL = add(b.haL, mul(norm(sub(b.haL, b.elL)), 0.09))
  const tipR = add(b.haR, mul(norm(sub(b.haR, b.elR)), 0.09))

  const K = 0.36 * Math.min(H, W * 1.15) * cam.zoom
  const camD = 4
  const yaw = cam.yaw + (fx ? (frame.sway ?? 1) * swayYaw(time) : 0)
  const cy = Math.cos(yaw), sy = Math.sin(yaw), ct = Math.cos(cam.tilt), st = Math.sin(cam.tilt)
  const P = (p: Vec3): P2 => {
    const x = p[0], y = p[1] - cam.ty, z = p[2] - cam.tz
    const x1 = x * cy + z * sy, z1 = -x * sy + z * cy
    const y2 = y * ct - z1 * st, z2 = y * st + z1 * ct
    const s = camD / (camD - z2)
    return [W / 2 + x1 * K * s, H * 0.53 - y2 * K * s, s]
  }
  const camZ = (n: Vec3) => { const z1 = -n[0] * sy + n[2] * cy; return n[1] * st + z1 * ct }
  const flick = fx ? al * (0.96 + 0.04 * Math.sin(time * 29) * Math.sin(time * 6.1)) : al
  const fz = focusFor(move)
  const pulse = 0.55 + 0.45 * (Number.isFinite(b.effort) ? b.effort : 0.5)
  const floorInk = lift(pal.glow, 0.25)
  const brightInk = lift(pal.glow, 0.4)

  // ─── Wire body: rings and ribs bucketed by rim level (fresnel) ───
  const level = (n: Vec3) => {
    const z = camZ(n), rim = 1 - Math.abs(z)
    if (z >= 0) return rim > 0.86 ? 3 : rim > 0.6 ? 2 : rim > 0.28 ? 1 : 0
    return rim > 0.7 ? 1 : 0
  }
  const makeSet = () => Array.from({ length: LV }, () => [] as number[])
  let cyan = makeSet(), amber = makeSet()
  const mass: Array<[P2, P2, number, number]> = []
  const pushSeg = (set: number[][], p: P2, q: P2, lv: number) => { set[lv].push(p[0], p[1], q[0], q[1]) }

  const tube = (a: Vec3, c: Vec3, r0: number, r1: number, part: BodyPart, ex = 1, ez = 1) => {
    const axis = sub(c, a)
    const Lb = len(axis)
    if (Lb < 0.005) return
    const an = mul(axis, 1 / Lb)
    let side = sub([1, 0, 0], mul(an, an[0]))
    if (len(side) < 0.25) side = sub([0, 0, 1], mul(an, an[2]))
    const u = norm(side), v = cross(an, u)
    const hl = fz[part] ?? 0
    const set = hl ? amber : cyan
    const nRing = Math.max(2, Math.round(Lb / 0.045))
    const nSeg = 14
    const lv: number[] = [], nrm: Array<[number, number]> = []
    for (let k = 0; k <= nSeg; k++) {
      const th = (k / nSeg) * Math.PI * 2
      nrm.push([Math.cos(th), Math.sin(th)])
      lv.push(level(norm(add(mul(u, Math.cos(th) / ex), mul(v, Math.sin(th) / ez)))))
    }
    let prev: P2[] | null = null
    for (let i = 0; i <= nRing; i++) {
      const t = i / nRing
      const cc = lerp3(a, c, t)
      const r = lerp(r0, r1, t)
      const ring: P2[] = []
      for (let k = 0; k <= nSeg; k++) ring.push(P(add(cc, add(mul(u, r * ex * nrm[k][0]), mul(v, r * ez * nrm[k][1])))))
      for (let k = 0; k < nSeg; k++) pushSeg(set, ring[k], ring[k + 1], Math.max(lv[k], lv[k + 1]))
      if (prev) for (let k = 0; k < nSeg; k += 2) pushSeg(set, prev[k], ring[k], Math.min(3, lv[k] + 1))
      prev = ring
    }
    const pa = P(a), pc = P(c)
    mass.push([pa, pc, ((r0 + r1) / 2) * Math.max(ex, ez) * K * (pa[2] + pc[2]) / 2, hl])
  }

  const sphere = (cen: Vec3, R: number, up: Vec3, part: BodyPart) => {
    const an = norm(up)
    let side = sub([1, 0, 0], mul(an, an[0]))
    if (len(side) < 0.25) side = sub([0, 0, 1], mul(an, an[2]))
    const u = norm(side), v = cross(an, u)
    const hl = fz[part] ?? 0
    const set = hl ? amber : cyan
    const ptN = (phi: number, th: number): Vec3 => add(mul(an, Math.sin(phi)), add(mul(u, Math.cos(phi) * Math.cos(th)), mul(v, Math.cos(phi) * Math.sin(th))))
    const trace = (count: number, at: (k: number) => Vec3) => {
      let pp: P2 | null = null, pl = 0
      for (let k = 0; k <= count; k++) {
        const n = at(k)
        const q = P(add(cen, mul(n, R))), l = level(n)
        if (pp) pushSeg(set, pp, q, Math.max(l, pl))
        pp = q; pl = l
      }
    }
    for (let i = -2; i <= 2; i++) trace(16, k => ptN(i * 30 * DEG, (k / 16) * Math.PI * 2))
    for (let j = 0; j < 8; j++) trace(10, k => ptN(-Math.PI / 2 + (k / 10) * Math.PI, (j / 8) * Math.PI * 2))
    const pc = P(cen)
    mass.push([pc, pc, R * K * pc[2] * 1.05, hl])
  }

  const buildBody = (bb: Body, tl: Vec3, tr: Vec3) => {
    cyan = makeSet(); amber = makeSet(); mass.length = 0
    tube(bb.pelvis, bb.chest, 0.13, 0.15, 'core', 1.15, 0.72)
    tube(bb.chest, bb.neck, 0.15, 0.1, 'chest', 1.2, 0.7)
    tube(bb.neck, lerp3(bb.neck, bb.head, 0.45), 0.045, 0.04, 'neck')
    tube(bb.neck, bb.shL, 0.06, 0.055, 'shoulder')
    tube(bb.neck, bb.shR, 0.06, 0.055, 'shoulder')
    tube(bb.shL, bb.elL, 0.052, 0.042, 'upperarm')
    tube(bb.shR, bb.elR, 0.052, 0.042, 'upperarm')
    tube(bb.elL, bb.haL, 0.04, 0.032, 'forearm')
    tube(bb.elR, bb.haR, 0.04, 0.032, 'forearm')
    tube(bb.haL, tl, 0.034, 0.026, 'hand')
    tube(bb.haR, tr, 0.034, 0.026, 'hand')
    tube(bb.hipL, bb.knL, 0.078, 0.056, 'thigh')
    tube(bb.hipR, bb.knR, 0.078, 0.056, 'thigh')
    tube(bb.knL, bb.ftL, 0.054, 0.038, 'calf')
    tube(bb.knR, bb.ftR, 0.054, 0.038, 'calf')
    tube(bb.ftL, bb.toeL!, 0.038, 0.028, 'foot')
    tube(bb.ftR, bb.toeR!, 0.038, 0.028, 'foot')
    sphere(bb.head, 0.112, sub(bb.head, bb.neck), 'head')
  }

  const strokeBody = (A: number) => {
    ctx.globalCompositeOperation = 'lighter'
    ctx.lineCap = 'round'
    for (const m of mass) {
      const a = m[3] ? 0.07 + 0.06 * pulse * m[3] : 0.05
      ctx.strokeStyle = rgba(m[3] ? pal.worked : pal.glow, a * A)
      ctx.lineWidth = m[2] * 2
      ctx.beginPath(); ctx.moveTo(m[0][0], m[0][1]); ctx.lineTo(m[1][0], m[1][1]); ctx.stroke()
    }
    const alphas = [0.07, 0.18, 0.4, 0.85]
    const widths = [0.8, 0.9, 1.1, 1.5]
    const paint = (set: number[][], col: Rgb, boost: number) => {
      for (let l = 0; l < LV; l++) {
        const arr = set[l]
        if (!arr.length) continue
        ctx.strokeStyle = rgba(col, alphas[l] * A * boost)
        ctx.lineWidth = widths[l] * dpr
        ctx.beginPath()
        for (let i = 0; i < arr.length; i += 4) { ctx.moveTo(arr[i], arr[i + 1]); ctx.lineTo(arr[i + 2], arr[i + 3]) }
        ctx.stroke()
      }
    }
    paint(cyan, pal.wire, 1)
    paint(amber, pal.worked, 0.75 + 0.35 * pulse)
  }

  const g0 = P([0, 0, cam.tz])

  // ─── Reflection: the body mirrored under the floor, fading with depth ───
  const mirror = { ...b } as Body
  const flip = (p: Vec3): Vec3 => [p[0], -p[1], p[2]]
  for (const key of Object.keys(b) as Array<keyof Body>) {
    const value = b[key]
    if (Array.isArray(value)) (mirror as unknown as Record<string, Vec3>)[key] = flip(value as Vec3)
  }
  buildBody(mirror, flip(tipL), flip(tipR))
  strokeBody(0.22 * flick)
  ctx.globalCompositeOperation = 'destination-out'
  const fade = ctx.createLinearGradient(0, g0[1] - 0.05 * K, 0, g0[1] + 0.9 * K)
  fade.addColorStop(0, 'rgba(0,0,0,0.25)')
  fade.addColorStop(1, 'rgba(0,0,0,1)')
  ctx.fillStyle = fade
  ctx.fillRect(0, g0[1] - 0.6 * K, W, H)

  // ─── Floor: glow, rings, spokes, spinning arcs, contact ripples ───
  ctx.globalCompositeOperation = 'lighter'
  ctx.save()
  ctx.translate(g0[0], g0[1])
  ctx.scale(1, Math.max(0.14, st * 1.5))
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, K * 1.1)
  glow.addColorStop(0, rgba(pal.glow, 0.2 * flick))
  glow.addColorStop(0.6, rgba(pal.glow, 0.06 * flick))
  glow.addColorStop(1, rgba(pal.glow, 0))
  ctx.fillStyle = glow
  ctx.beginPath(); ctx.arc(0, 0, K * 1.1, 0, Math.PI * 2); ctx.fill()
  ctx.restore()
  const groundPath = (pts: P2[]) => { ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.stroke() }
  const circle = (cx: number, cz: number, r: number, steps: number, from = 0, arc = Math.PI * 2) => {
    const pts: P2[] = []
    for (let k = 0; k <= steps; k++) { const th = from + (k / steps) * arc; pts.push(P([cx + Math.cos(th) * r, 0, cz + Math.sin(th) * r])) }
    return pts
  }
  ;[0.35, 0.7, 1.05].forEach((r, i) => {
    ctx.strokeStyle = rgba(floorInk, (0.32 - i * 0.08) * flick)
    ctx.lineWidth = 1 * dpr
    groundPath(circle(0, cam.tz, r, 72))
  })
  for (let k = 0; k < 24; k++) {
    const th = (k / 24) * Math.PI * 2
    const r2 = k % 2 ? 0.66 : 1.02
    const a1 = P([Math.cos(th) * 0.38, 0, cam.tz + Math.sin(th) * 0.38])
    const a2 = P([Math.cos(th) * r2, 0, cam.tz + Math.sin(th) * r2])
    ctx.strokeStyle = rgba(floorInk, 0.07 * flick)
    ctx.beginPath(); ctx.moveTo(a1[0], a1[1]); ctx.lineTo(a2[0], a2[1]); ctx.stroke()
  }
  if (fx) {
    const spin = time * 0.35
    ctx.lineWidth = 2 * dpr
    for (let i = 0; i < 3; i++) {
      ctx.strokeStyle = rgba(brightInk, 0.55 * flick)
      groundPath(circle(0, cam.tz, 1.05, 12, spin + (i * Math.PI * 2) / 3, 0.55))
    }
    ctx.lineWidth = 1 * dpr
    const contacts: Array<Vec3 | undefined> = [b.toeL, b.toeR, b.ftL, b.ftR, b.knL, b.knR, b.haL, b.haR, b.elL, b.elR]
    contacts.forEach((p, idx) => {
      if (!p || p[1] > 0.09) return
      const ph = (time * 0.9 + idx * 0.13) % 1
      ctx.strokeStyle = rgba(lift(pal.glow, 0.55), 0.5 * (1 - ph) * flick)
      groundPath(circle(p[0], p[2], 0.04 + ph * 0.1, 24))
    })
  }
  // Projector beam
  const beam = ctx.createLinearGradient(0, g0[1], 0, g0[1] - K * 2.1)
  beam.addColorStop(0, rgba(pal.glow, 0.08 * flick))
  beam.addColorStop(1, rgba(pal.glow, 0))
  ctx.fillStyle = beam
  ctx.beginPath()
  ctx.moveTo(g0[0] - K * 0.8, g0[1]); ctx.lineTo(g0[0] - K * 0.5, g0[1] - K * 2.1)
  ctx.lineTo(g0[0] + K * 0.5, g0[1] - K * 2.1); ctx.lineTo(g0[0] + K * 0.8, g0[1])
  ctx.closePath(); ctx.fill()
  if (fx) {
    for (let i = 0; i < 22; i++) {
      const h1 = Math.sin(i * 91.7) * 43758.5453, r1 = h1 - Math.floor(h1)
      const h2 = Math.sin(i * 12.9) * 24634.6345, r2 = h2 - Math.floor(h2)
      const life = (time * (0.1 + r2 * 0.1) + r1) % 1
      const th = r1 * Math.PI * 2, rr = 0.2 + r2 * 0.75
      const q = P([Math.cos(th) * rr, life * 1.9, cam.tz + Math.sin(th) * rr])
      ctx.fillStyle = rgba(lift(pal.glow, 0.5), 0.55 * Math.sin(Math.PI * life) * flick)
      ctx.fillRect(q[0] - dpr, q[1] - dpr, 2 * dpr, 2 * dpr)
    }
  }

  // ─── Body and joint dots ───
  buildBody(b, tipL, tipR)
  strokeBody(flick)
  ctx.globalCompositeOperation = 'lighter'
  for (const key of ['shL', 'shR', 'elL', 'elR', 'hipL', 'hipR', 'knL', 'knR'] as const) {
    const q = P(b[key])
    ctx.fillStyle = rgba(lift(pal.wire, 0.7), 0.85 * flick)
    ctx.beginPath(); ctx.arc(q[0], q[1], 1.8 * dpr, 0, Math.PI * 2); ctx.fill()
  }

  if (fx) {
    // Light sweep across what is drawn only
    ctx.globalCompositeOperation = 'source-atop'
    const sweepY = H * (1.15 - ((time * 0.24) % 1.5))
    const swg = ctx.createLinearGradient(0, sweepY - 26 * dpr, 0, sweepY + 26 * dpr)
    const sweepInk = lift(pal.wire, 0.6)
    swg.addColorStop(0, rgba(sweepInk, 0))
    swg.addColorStop(0.5, rgba(sweepInk, 0.4))
    swg.addColorStop(1, rgba(sweepInk, 0))
    ctx.fillStyle = swg
    ctx.fillRect(0, sweepY - 26 * dpr, W, 52 * dpr)
  }

  // Scanlines
  ctx.globalCompositeOperation = 'destination-out'
  ctx.fillStyle = 'rgba(0,0,0,0.2)'
  const step = Math.max(3, Math.round(3 * dpr))
  for (let y = 0; y < H; y += step) ctx.fillRect(0, y, W, Math.max(1, Math.round(dpr)))

  ctx.globalCompositeOperation = 'source-over'
  if (fx) {
    // A brief glitch slice every few seconds
    const gt = time % 4.7
    if (gt < 0.12) {
      const by = Math.floor(H * (0.25 + 0.5 * ((Math.floor(time / 4.7) * 0.618) % 1)))
      const bh = Math.floor(10 * dpr)
      const dx = Math.round((gt < 0.06 ? 6 : -4) * dpr)
      try { ctx.drawImage(canvas, 0, by, W, bh, dx, by, W, bh) } catch { /* nothing drawn yet */ }
    }
  }

  // ─── Joint angle readout ───
  const reading = blend >= 1 && al > 0.6 ? calloutAngle(move, b) : null
  if (reading) {
    const col = reading.good ? pal.good : pal.wire
    const J = P(b[reading.joint])
    const t1 = `${reading.label} ${reading.degrees}°`
    const t2 = `目標 ${reading.target}°`
    const big = `600 ${Math.round(13 * dpr)}px ${pal.font}`
    const small = `500 ${Math.round(11 * dpr)}px ${pal.font}`
    ctx.font = big
    const w1 = ctx.measureText(t1).width
    ctx.font = small
    const w2 = ctx.measureText(t2).width
    const bw = Math.max(w1, w2) + 16 * dpr, bh = 40 * dpr
    // The label goes out to the side with more room and stays inside the stage at any camera angle.
    const reach = (54 + 14) * dpr + bw, pad = 8 * dpr
    let dir = J[0] < W * 0.55 ? -1 : 1
    if (dir < 0 ? J[0] - reach < pad : J[0] + reach > W - pad) {
      const other = -dir
      if (other < 0 ? J[0] - reach >= pad : J[0] + reach <= W - pad) dir = other
    }
    const ex = J[0] + dir * 54 * dpr, ey = Math.min(H - pad - bh / 2, Math.max(pad + bh / 2, J[1] - 40 * dpr))
    const bx = Math.min(W - pad - bw, Math.max(pad, dir > 0 ? ex + 14 * dpr : ex - 14 * dpr - bw)), byy = ey - bh / 2
    ctx.strokeStyle = rgba(col, 0.9)
    ctx.lineWidth = 1.2 * dpr
    ctx.beginPath(); ctx.arc(J[0], J[1], 6 * dpr, 0, Math.PI * 2); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(J[0] + dir * 6 * dpr * 0.7, J[1] - 6 * dpr * 0.7); ctx.lineTo(ex, ey); ctx.lineTo(ex + dir * 14 * dpr, ey); ctx.stroke()
    ctx.fillStyle = pal.labelBg
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, byy, bw, bh, 8 * dpr); else ctx.rect(bx, byy, bw, bh)
    ctx.fill()
    ctx.strokeStyle = rgba(col, 0.55)
    ctx.stroke()
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = rgba(col, 1)
    ctx.font = big
    ctx.fillText(t1, bx + 8 * dpr, byy + 17 * dpr)
    ctx.fillStyle = pal.labelInk
    ctx.font = small
    ctx.fillText(t2, bx + 8 * dpr, byy + 32 * dpr)
  }
}
