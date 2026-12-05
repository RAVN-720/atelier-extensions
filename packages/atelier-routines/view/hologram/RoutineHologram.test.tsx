// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DrawFrame } from './draw'
import { camFor, DEG } from './engine'
import { RoutineHologram } from './RoutineHologram'

const frames = vi.hoisted(() => [] as DrawFrame[])
vi.mock('./draw', async importOriginal => ({ ...await importOriginal<typeof import('./draw')>(), drawHologram: (_canvas: HTMLCanvasElement, frame: DrawFrame) => { frames.push(structuredClone({ ...frame, palette: undefined })) } }))

let observers: Array<{ callback: IntersectionObserverCallback; target: Element | null }> = []
let visibility: DocumentVisibilityState = 'visible'
let reduce = false
let pending: FrameRequestCallback | null = null
const raf = vi.fn((cb: FrameRequestCallback) => { pending = cb; return 1 })
const caf = vi.fn()

beforeEach(() => {
  observers = []
  frames.length = 0
  pending = null
  visibility = 'visible'
  reduce = false
  raf.mockClear(); caf.mockClear()
  vi.stubGlobal('requestAnimationFrame', raf)
  vi.stubGlobal('cancelAnimationFrame', caf)
  vi.stubGlobal('IntersectionObserver', class {
    entry: { callback: IntersectionObserverCallback; target: Element | null }
    constructor(callback: IntersectionObserverCallback) { this.entry = { callback, target: null }; observers.push(this.entry) }
    observe(target: Element) { this.entry.target = target }
    disconnect() {}
    unobserve() {}
  })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
// jsdom lays nothing out; give the canvas a 400×300 stage.
Object.defineProperty(HTMLCanvasElement.prototype, 'clientWidth', { configurable: true, get: () => 400 })
Object.defineProperty(HTMLCanvasElement.prototype, 'clientHeight', { configurable: true, get: () => 300 })

/** Runs animation frames up to `until` ms, 16 ms apart, starting after the last one run. */
let clock = 0
const runFrames = (until: number) => act(() => {
  for (; clock <= until; clock += 16) { const cb = pending; pending = null; cb?.(clock) }
})
const cam = () => frames[frames.length - 1]!.cam
/** jsdom has no PointerEvent: a MouseEvent with the pointer fields and a set time. */
const pointer = (target: Element, type: string, x: number, y: number, t: number, extra: { buttons?: number; pointerType?: string } = {}) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: extra.buttons ?? (type === 'pointerup' ? 0 : 1) })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  Object.defineProperty(event, 'pointerType', { value: extra.pointerType ?? 'mouse' })
  Object.defineProperty(event, 'timeStamp', { value: t })
  act(() => { target.dispatchEvent(event) })
}
const drag = (target: Element, from: [number, number], to: [number, number], t0: number, steps = 5, ms = 16) => {
  pointer(target, 'pointerdown', from[0], from[1], t0)
  for (let i = 1; i <= steps; i++) pointer(target, 'pointermove', from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps, t0 + i * ms)
}
beforeEach(() => { clock = 0 })

const intersect = (isIntersecting: boolean) => act(() => {
  for (const o of observers) o.callback([{ isIntersecting, target: o.target } as IntersectionObserverEntry], {} as IntersectionObserver)
})

it('animates while on screen, stops off screen and on unmount', () => {
  const view = render(<RoutineHologram move="squat" mode="work" label="全息示範：深蹲"/>)
  expect(view.getByRole('img', { name: '全息示範：深蹲' }).tagName).toBe('CANVAS')
  expect(raf).toHaveBeenCalledTimes(1)
  intersect(false)
  expect(caf).toHaveBeenCalledTimes(1)
  raf.mockClear()
  intersect(true)
  expect(raf).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(caf).toHaveBeenCalledTimes(2)
})

it('draws a still pose without a frame loop under reduced motion', () => {
  reduce = true
  const view = render(<RoutineHologram move="plank" mode="work" label="全息示範：棒式"/>)
  view.rerender(<RoutineHologram move="pushup" mode="paused" label="全息示範：伏地挺身"/>)
  intersect(true)
  expect(raf).not.toHaveBeenCalled()
})

it('orbits 1:1 while dragged, carries momentum on release and stops the sway', () => {
  const view = render(<RoutineHologram move="squat" mode="work" label="全息示範：深蹲"/>)
  const canvas = view.getByRole('img', { name: '全息示範：深蹲' })
  runFrames(2000)
  const before = cam().yaw
  const reset = view.getByRole('button', { name: '回到預設視角' })
  expect(reset.hasAttribute('data-rotated')).toBe(false)
  // 600 px is one turn on a 400 px stage: 150 px is a quarter turn, held still so nothing is thrown.
  drag(canvas, [100, 100], [250, 100], 2000)
  runFrames(2100)
  const sway = frames[frames.length - 1]!.sway!
  expect(sway).toBe(0)
  expect(reset.hasAttribute('data-rotated')).toBe(true)
  const held = cam().yaw
  // The grab took over the swaying angle on screen, so a quarter turn lands a quarter turn from it.
  expect(Math.abs(held - before - Math.PI / 2)).toBeLessThan(12 * DEG)
  pointer(canvas, 'pointerup', 250, 100, 2300)
  runFrames(2400)
  expect(cam().yaw).toBeCloseTo(held, 5)

  // A quick flick keeps turning after release, then settles.
  drag(canvas, [100, 100], [200, 100], 3000, 4, 10)
  pointer(canvas, 'pointerup', 200, 100, 3042)
  const released = frames.length
  runFrames(3100)
  const thrownFrom = frames[released - 1]?.cam.yaw ?? cam().yaw
  runFrames(6000)
  expect(cam().yaw - thrownFrom).toBeGreaterThan(0.5)
  const settled = cam().yaw
  runFrames(6500)
  expect(cam().yaw).toBeCloseTo(settled, 4)
})

it('double-click, double-tap, Home and the chip return to the move camera', () => {
  const view = render(<RoutineHologram move="squat" mode="work" label="全息示範：深蹲"/>)
  const canvas = view.getByRole('img', { name: '全息示範：深蹲' })
  const home = camFor('squat')
  const back = (t: number) => { runFrames(t); expect(cam().yaw).toBeCloseTo(home.yaw, 2); expect(cam().tilt).toBeCloseTo(home.tilt, 2) }
  const turn = (t: number) => { drag(canvas, [100, 100], [400, 200], t); pointer(canvas, 'pointerup', 400, 200, t + 300); runFrames(t + 400); expect(Math.abs(cam().yaw - home.yaw)).toBeGreaterThan(1) }

  turn(0)
  fireEvent.doubleClick(canvas)
  // Eased back with the move-change easing, not cut.
  runFrames(clock + 16)
  expect(Math.abs(cam().yaw - home.yaw)).toBeGreaterThan(0.5)
  back(4000)

  turn(5000)
  for (const t of [5500, 5650]) { pointer(canvas, 'pointerdown', 50, 50, t, { pointerType: 'touch' }); pointer(canvas, 'pointerup', 52, 51, t + 60, { pointerType: 'touch' }) }
  back(9000)

  turn(10000)
  fireEvent.keyDown(canvas, { key: 'Home' })
  back(14000)

  turn(15000)
  fireEvent.click(view.getByRole('button', { name: '回到預設視角' }))
  back(19000)
  // Sway comes back once the view is the move's again.
  expect(frames[frames.length - 1]!.sway).toBeGreaterThan(0.9)
})

it('ends a drag whose pointerup was lost', () => {
  const view = render(<RoutineHologram move="squat" mode="work" label="全息示範：深蹲"/>)
  const canvas = view.getByRole('img', { name: '全息示範：深蹲' })
  drag(canvas, [100, 100], [150, 100], 0)
  // Native click-through swallowed the release: the next move arrives with no button down.
  pointer(canvas, 'pointermove', 160, 100, 200, { buttons: 0 })
  runFrames(500)
  const yaw = cam().yaw
  pointer(canvas, 'pointermove', 300, 100, 600, { buttons: 0 })
  runFrames(700)
  expect(cam().yaw).toBeCloseTo(yaw, 6)
})
