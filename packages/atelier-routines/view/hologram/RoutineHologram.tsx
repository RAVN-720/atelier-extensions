import { Pressable } from '../../../../view-ui/Controls'
import { useEffect, useRef, useState } from 'react'
import { Rotate3d } from 'lucide-react'
import type { MoveId } from '../../src/contracts/routines'
import { DEFAULT_PALETTE, drawHologram, swayYaw, type HologramPalette, type Rgb } from './draw'
import { camFor, ease, mix, pose, stillPose, type Body, type Camera } from './engine'
import { bandTilt, clampTilt, KEY_TILT, KEY_YAW, moving, nearestTurn, radiansPerPixel, releaseVelocity, stepOrbit, TILT_MAX, TILT_MIN, unbandTilt, type Orbit, type Sample } from './orbit'
import './hologram.css'

export type HologramMode = 'work' | 'preview' | 'paused'

type Props = {
  move: MoveId | null | undefined
  mode: HologramMode
  /** Accessible name of the canvas, e.g. 全息示範：深蹲. */
  label: string
  className?: string
}

const SPEED: Record<HologramMode, number> = { work: 1, preview: 0.7, paused: 0 }
const ALPHA: Record<HologramMode, number> = { work: 1, preview: 0.5, paused: 0.7 }
const BLEND_SECONDS = 0.8
/** Camera easing per second, shared by move changes, resets and keyboard steps. */
const CAM_EASE = 2.2
/** A press that moves less than this and lifts quickly is a tap; two taps close together reset the view. */
const TAP_SLOP = 8
const TAP_MS = 300
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_SLOP = 24
/** A held drag that hears nothing this long is let go, so a later gesture starts fresh. */
const DRAG_IDLE_MS = 10_000
const HINT = '拖曳可旋轉視角，點兩下回到預設；方向鍵旋轉，Home 回到預設'

function triplet(value: string, fallback: Rgb): Rgb {
  const parts = value.trim().split(/[\s,]+/).map(Number)
  return parts.length === 3 && parts.every(Number.isFinite) ? parts as Rgb : fallback
}
function readPalette(element: Element): HologramPalette {
  if (typeof getComputedStyle !== 'function') return DEFAULT_PALETTE
  const style = getComputedStyle(element)
  const token = (name: string) => style.getPropertyValue(name)
  const css = (name: string, fallback: string) => token(name).trim() || fallback
  return {
    wire: triplet(token('--holo-wire'), DEFAULT_PALETTE.wire),
    worked: triplet(token('--holo-worked'), DEFAULT_PALETTE.worked),
    good: triplet(token('--holo-good'), DEFAULT_PALETTE.good),
    glow: triplet(token('--holo-glow'), DEFAULT_PALETTE.glow),
    labelBg: css('--holo-label-bg', DEFAULT_PALETTE.labelBg),
    labelInk: css('--holo-label-ink', DEFAULT_PALETTE.labelInk),
    font: css('--font', DEFAULT_PALETTE.font)
  }
}

const reducedQuery = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null

type Drag = {
  id: number
  x0: number
  y0: number
  /** Orbit angles at the grab; tilt before the rubber band. */
  yaw0: number
  tilt0: number
  at: number
  samples: Sample[]
  /** Farthest the pointer got from the grab, in CSS pixels. */
  travel: number
  pressed: boolean
  /** The move changed while held: let go back to the new move's camera. */
  resetOnRelease: boolean
}

/**
 * The guided-training hologram: a procedural wire mannequin on a canvas that fills its parent.
 * It animates only while mounted, on screen and in a visible document (the overlay is an always-on-top
 * window, so idle frames cost GPU on every display). Reduced motion draws one still pose.
 * Dragging orbits the camera (yaw without limit, tilt 0–60°) with momentum on release; a double tap,
 * Home or the corner chip returns to the move's camera, and so does a change of move.
 */
export function RoutineHologram({ move, mode, label, className }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  // Latest props for the frame loop, without restarting it.
  const props = useRef({ move, mode })
  props.current = { move, mode }
  const redraw = useRef<() => void>(() => {})
  const resetView = useRef<() => void>(() => {})
  const [rotated, setRotated] = useState(false)

  useEffect(() => {
    const element = canvas.current
    const box = wrap.current
    if (!element || !box) return
    const palette = readPalette(element)
    const sim = {
      clock: 0, last: 0, time: 0, cur: null as MoveId | null | undefined, prev: null as MoveId | null | undefined, blend: 1, cam: null as Camera | null,
      /** The user's angle; null follows the move's camera. */
      orbit: null as Orbit | null,
      drag: null as Drag | null,
      /** Weight of the automatic sway: off while the user holds their own angle. */
      sway: 1,
      /** False until the first frame names a move; that first one is not a change. */
      seen: false,
      lastTap: null as { t: number; x: number; y: number } | null
    }
    let raf = 0
    let intersecting = true
    let disposed = false
    let idle: ReturnType<typeof setTimeout> | undefined
    const query = reducedQuery()
    let reduced = Boolean(query?.matches)

    const size = () => {
      const dpr = window.devicePixelRatio || 1
      const W = Math.round(element.clientWidth * dpr), H = Math.round(element.clientHeight * dpr)
      if (W && H && (element.width !== W || element.height !== H)) { element.width = W; element.height = H }
      return { W, H, dpr }
    }

    const reset = () => {
      sim.orbit = null
      const target = camFor(props.current.move)
      if (sim.cam) sim.cam.yaw = nearestTurn(sim.cam.yaw, target.yaw)
      setRotated(false)
    }

    /** One frame; `dt` in seconds (0 for a still redraw). */
    const paint = (dt: number, ts: number) => {
      const { move: m, mode: md } = props.current
      if (sim.cur !== m) {
        sim.prev = sim.cur; sim.cur = m; sim.blend = sim.prev != null && !reduced ? 0 : 1
        if (sim.seen && sim.drag) sim.drag.resetOnRelease = true
        else if (sim.seen && sim.orbit) reset()
      }
      sim.seen = true
      const { W, H, dpr } = size()
      if (!W || !H) return
      if (ts) sim.time = ts / 1000
      let body: Body
      const target = camFor(m)
      if (reduced) {
        body = stillPose(m)
        sim.blend = 1
        sim.cam = { ...target }
        if (sim.orbit) { sim.cam.yaw = sim.orbit.yaw; sim.cam.tilt = sim.orbit.tilt }
      } else {
        sim.clock += dt * SPEED[md]
        sim.blend = Math.min(1, sim.blend + dt / BLEND_SECONDS)
        body = pose(m, sim.clock)
        if (sim.blend < 1 && sim.prev != null) body = mix(pose(sim.prev, sim.clock), body, ease(sim.blend))
        // A released flick runs on; while held or flicking the camera is the orbit itself, otherwise it eases there.
        let direct = Boolean(sim.drag && sim.orbit)
        if (sim.orbit && !sim.drag && moving(sim.orbit)) { sim.orbit = stepOrbit(sim.orbit, dt); direct = true }
        if (sim.orbit) { target.yaw = sim.orbit.yaw; target.tilt = sim.orbit.tilt }
        if (!sim.cam) sim.cam = { ...target }
        const k = Math.min(1, dt * CAM_EASE)
        for (const key of Object.keys(target) as Array<keyof Camera>) sim.cam[key] += (target[key] - sim.cam[key]) * k
        if (direct) { sim.cam.yaw = target.yaw; sim.cam.tilt = target.tilt }
        sim.sway += ((sim.orbit ? 0 : 1) - sim.sway) * k
      }
      drawHologram(element, { W, H, dpr, body, cam: sim.cam!, move: m, blend: sim.blend, time: sim.time, alpha: ALPHA[md], palette, effects: !reduced, sway: sim.sway })
    }

    const frame = (ts: number) => {
      raf = 0
      const dt = sim.last ? Math.min(0.1, (ts - sim.last) / 1000) : 0
      sim.last = ts
      try { paint(dt, ts) } catch { /* a bad frame must not stop the loop */ }
      schedule()
    }
    const running = () => !disposed && !reduced && intersecting && document.visibilityState !== 'hidden'
    function schedule() {
      if (raf || !running()) return
      raf = requestAnimationFrame(frame)
    }
    const stop = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      // The next start measures from its own first frame, not across the pause.
      sim.last = 0
    }
    const still = () => { try { paint(0, 0) } catch { /* nothing to draw on */ } }
    const update = () => {
      if (running()) schedule()
      else { stop(); if (reduced && !disposed) still() }
    }
    redraw.current = () => { if (!running()) still() }
    resetView.current = () => { reset(); redraw.current() }

    /** Takes over the angle on screen (sway included) so a grab or key never jumps. */
    const capture = (): Orbit => {
      if (sim.orbit) { sim.orbit = { ...sim.orbit, vYaw: 0, vTilt: 0 }; return sim.orbit }
      const cam = sim.cam ?? camFor(props.current.move)
      const yaw = cam.yaw + (reduced ? 0 : sim.sway * swayYaw(sim.time))
      if (sim.cam) sim.cam.yaw = yaw
      sim.sway = 0
      sim.orbit = { yaw, tilt: cam.tilt, vYaw: 0, vTilt: 0 }
      setRotated(true)
      return sim.orbit
    }
    const settled = () => {
      const target = camFor(props.current.move)
      return !sim.cam || (Math.abs(sim.cam.yaw - target.yaw) < 0.002 && Math.abs(sim.cam.tilt - target.tilt) < 0.002)
    }

    const armIdle = () => { clearTimeout(idle); idle = setTimeout(() => release(null), DRAG_IDLE_MS) }
    const down = (event: PointerEvent) => {
      if (sim.drag || (event.pointerType === 'mouse' && event.button !== 0)) return
      try { element.setPointerCapture?.(event.pointerId) } catch { /* synthetic pointer */ }
      // Interrupt a flick or a reset on the frame it is showing; a view at rest waits for the first move.
      if (sim.orbit || !settled()) capture()
      const start = sim.orbit
      sim.drag = {
        id: event.pointerId, x0: event.clientX, y0: event.clientY, yaw0: start?.yaw ?? 0, tilt0: start ? unbandTilt(start.tilt) : 0,
        at: event.timeStamp, samples: [{ t: event.timeStamp, x: event.clientX, y: event.clientY }], travel: 0, pressed: event.buttons !== 0, resetOnRelease: false
      }
      armIdle()
    }
    const track = (event: PointerEvent) => {
      const drag = sim.drag
      if (!drag || drag.id !== event.pointerId) return
      // On the overlay a pointerup can be lost to native click-through; a move with no button down ends the drag.
      if (event.pointerType === 'mouse' && event.buttons === 0 && drag.pressed) { release(null); return }
      if (event.buttons !== 0) drag.pressed = true
      armIdle()
      const dx = event.clientX - drag.x0, dy = event.clientY - drag.y0
      drag.travel = Math.max(drag.travel, Math.hypot(dx, dy))
      drag.samples.push({ t: event.timeStamp, x: event.clientX, y: event.clientY })
      while (drag.samples.length > 2 && event.timeStamp - drag.samples[0].t > 150) drag.samples.shift()
      if (!sim.orbit) {
        if (!dx && !dy) return
        const grabbed = capture()
        drag.yaw0 = grabbed.yaw; drag.tilt0 = grabbed.tilt
      }
      const r = radiansPerPixel(element.clientWidth)
      // Reduced motion has no spring to bring a pulled tilt back, so it stops at the limit.
      const tilt = drag.tilt0 + dy * r
      sim.orbit = { yaw: drag.yaw0 + dx * r, tilt: reduced ? clampTilt(tilt) : bandTilt(tilt), vYaw: 0, vTilt: 0 }
      redraw.current()
    }
    /** Ends the drag; `event` is the pointerup that carries the release velocity, null when it was lost or cancelled. */
    const release = (event: PointerEvent | null) => {
      const drag = sim.drag
      if (!drag) return
      sim.drag = null
      clearTimeout(idle)
      try { if (element.hasPointerCapture?.(drag.id)) element.releasePointerCapture(drag.id) } catch { /* already released */ }
      if (drag.resetOnRelease) { reset(); redraw.current(); return }
      if (event && drag.travel < TAP_SLOP && event.timeStamp - drag.at < TAP_MS) {
        const tap = { t: event.timeStamp, x: event.clientX, y: event.clientY }
        const last = sim.lastTap
        if (last && tap.t - last.t < DOUBLE_TAP_MS && Math.hypot(tap.x - last.x, tap.y - last.y) < DOUBLE_TAP_SLOP) {
          sim.lastTap = null
          reset()
        } else sim.lastTap = tap
        redraw.current()
        return
      }
      sim.lastTap = null
      if (sim.orbit && !reduced) {
        // A lost or cancelled release throws nothing; a tilt past a limit still springs back.
        const [vx, vy] = event ? releaseVelocity(drag.samples, event.timeStamp) : [0, 0]
        const r = radiansPerPixel(element.clientWidth)
        let vTilt = vy * r
        // Past a limit the band already resists; throwing further out would only lengthen the spring-back.
        if ((sim.orbit.tilt > TILT_MAX && vTilt > 0) || (sim.orbit.tilt < TILT_MIN && vTilt < 0)) vTilt = 0
        sim.orbit = { ...sim.orbit, vYaw: vx * r, vTilt }
      }
      redraw.current()
    }
    const up = (event: PointerEvent) => { if (sim.drag?.id === event.pointerId) release(event) }
    const cancel = (event: PointerEvent) => { if (sim.drag?.id === event.pointerId) release(null) }
    const blur = () => release(null)
    const doubleClick = () => { reset(); redraw.current() }
    const key = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'Home') { event.preventDefault(); reset(); redraw.current(); return }
      const yaw = event.key === 'ArrowRight' ? KEY_YAW : event.key === 'ArrowLeft' ? -KEY_YAW : 0
      const tilt = event.key === 'ArrowUp' ? KEY_TILT : event.key === 'ArrowDown' ? -KEY_TILT : 0
      if (!yaw && !tilt) return
      event.preventDefault()
      const orbit = capture()
      sim.orbit = { yaw: orbit.yaw + yaw, tilt: clampTilt(orbit.tilt + tilt), vYaw: 0, vTilt: 0 }
      redraw.current()
    }
    element.addEventListener('pointerdown', down)
    element.addEventListener('pointermove', track)
    element.addEventListener('pointerup', up)
    element.addEventListener('pointercancel', cancel)
    element.addEventListener('lostpointercapture', cancel)
    element.addEventListener('dblclick', doubleClick)
    element.addEventListener('keydown', key)
    window.addEventListener('blur', blur)

    const observer = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(entries => { const entry = entries[entries.length - 1]; if (entry) { intersecting = entry.isIntersecting; update() } })
      : null
    observer?.observe(box)
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!running()) still() }) : null
    resize?.observe(box)
    const visibility = () => update()
    document.addEventListener('visibilitychange', visibility)
    const motion = (event: MediaQueryListEvent) => { reduced = event.matches; update() }
    query?.addEventListener?.('change', motion)

    if (reduced) still()
    update()
    return () => {
      disposed = true
      stop()
      clearTimeout(idle)
      observer?.disconnect()
      resize?.disconnect()
      document.removeEventListener('visibilitychange', visibility)
      query?.removeEventListener?.('change', motion)
      element.removeEventListener('pointerdown', down)
      element.removeEventListener('pointermove', track)
      element.removeEventListener('pointerup', up)
      element.removeEventListener('pointercancel', cancel)
      element.removeEventListener('lostpointercapture', cancel)
      element.removeEventListener('dblclick', doubleClick)
      element.removeEventListener('keydown', key)
      window.removeEventListener('blur', blur)
      redraw.current = () => {}
      resetView.current = () => {}
    }
  }, [])

  // A still canvas (reduced motion, hidden, paused off screen) follows move and mode changes.
  useEffect(() => { redraw.current() }, [move, mode])

  return <div ref={wrap} className={className ? `rt-holo ${className}` : 'rt-holo'}>
    <canvas ref={canvas} role="img" aria-label={label} aria-description={HINT} tabIndex={0}/>
    <Pressable type="button" className="rt-holo-reset" data-rotated={rotated || undefined} aria-label="回到預設視角" title="拖曳可旋轉；點這裡回到預設視角"
      onClick={() => resetView.current()}><span><Rotate3d size={14} aria-hidden="true"/></span></Pressable>
  </div>
}
