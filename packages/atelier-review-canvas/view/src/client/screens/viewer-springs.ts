/** Motion for the full-screen viewers (apple-design): springs, resistance and momentum. */

export type SpringConfig = { response: number; damping: number }
/** Critically damped default for moves and zoom (apple-design: damping 1, response ~0.35). */
export const MOVE: SpringConfig = { response: 0.36, damping: 1 }
/** A released pan glides out to its projected resting point. */
export const GLIDE: SpringConfig = { response: 0.6, damping: 1 }
type Axis = { value: number; velocity: number; target: number; config: SpringConfig; moving: boolean; eps: number }

export const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const frame = (cb: FrameRequestCallback) => typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(() => cb(performance.now()), 16) as unknown as number
const cancelFrame = (id: number) => typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id)

/** Independent springs per axis that always re-target from the on-screen value and velocity. */
export class Springs<C extends string> {
  private axes: Record<C, Axis>
  private raf = 0
  private last = 0
  private resting: Array<() => void> = []
  constructor(channels: Record<C, { eps: number; value?: number }>, private readonly onFrame: () => void) {
    this.axes = Object.fromEntries(Object.entries<{ eps: number; value?: number }>(channels).map(([name, { eps, value = 0 }]) =>
      [name, { value, velocity: 0, target: value, config: MOVE, moving: false, eps }])) as Record<C, Axis>
  }
  get(c: C) { return this.axes[c].value }
  target(c: C) { return this.axes[c].target }
  set(c: C, value: number) { Object.assign(this.axes[c], { value, target: value, velocity: 0, moving: false }) }
  /** Freeze at the presentation value: a new touch catches the motion mid-flight. */
  stop(c: C) { const a = this.axes[c]; a.target = a.value; a.velocity = 0; a.moving = false }
  to(c: C, target: number, config: SpringConfig = MOVE, velocity?: number) {
    if (reducedMotion()) { this.set(c, target); this.onFrame(); this.flushRest(); return }
    const a = this.axes[c]
    a.target = target; a.config = config; a.moving = true
    if (velocity !== undefined && Number.isFinite(velocity)) a.velocity = velocity
    if (!this.raf) { this.last = performance.now(); this.raf = frame(this.tick) }
  }
  get moving() { return Object.values<Axis>(this.axes).some(a => a.moving) }
  whenRest(cb: () => void) { if (!this.moving) cb(); else this.resting.push(cb) }
  dispose() { if (this.raf) cancelFrame(this.raf); this.raf = 0; this.resting = [] }
  private flushRest() { if (this.moving) return; const cbs = this.resting; this.resting = []; cbs.forEach(cb => cb()) }
  private tick = () => {
    const now = performance.now()
    const dt = Math.min(0.064, Math.max(0, (now - this.last) / 1000))
    this.last = now
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)))
    for (const a of Object.values<Axis>(this.axes)) {
      if (!a.moving) continue
      const k = (2 * Math.PI / a.config.response) ** 2
      const c = 4 * Math.PI * a.config.damping / a.config.response
      const h = dt / steps
      for (let i = 0; i < steps; i++) {
        a.velocity += (-k * (a.value - a.target) - c * a.velocity) * h
        a.value += a.velocity * h
      }
      if (Math.abs(a.value - a.target) < a.eps && Math.abs(a.velocity) < a.eps * 10) { a.value = a.target; a.velocity = 0; a.moving = false }
    }
    this.onFrame()
    this.raf = this.moving ? frame(this.tick) : 0
    this.flushRest()
  }
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** Progressive resistance past a bound (apple-design §9). */
export const rubberband = (over: number, dimension: number, constant = 0.55) => (over * dimension * constant) / (dimension + constant * Math.abs(over))
export const rubberClamp = (v: number, lo: number, hi: number, dimension: number) => v < lo ? lo - rubberband(lo - v, dimension) : v > hi ? hi + rubberband(v - hi, dimension) : v
/** Where a released motion comes to rest (Apple's exponential-decay projection). */
export const project = (velocity: number, rate = 0.998) => (velocity / 1000) * rate / (1 - rate)

/** The pointer's velocity (px/s) over the last 100 ms of samples. */
export function releaseVelocity(samples: ReadonlyArray<{ t: number; x: number; y: number }>): { x: number; y: number } {
  const now = performance.now()
  const recent = samples.filter(sample => now - sample.t <= 100)
  if (recent.length < 2) return { x: 0, y: 0 }
  const a = recent[0], b = recent[recent.length - 1], dt = (b.t - a.t) / 1000
  return dt > 0.008 ? { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt } : { x: 0, y: 0 }
}
