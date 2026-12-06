import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { CaptureUpdateAction, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw'

/** What the hit test needs of an Excalidraw element. */
type Shape = {
  id: string; type: string; x: number; y: number; width: number; height: number; angle: number
  isDeleted?: boolean; locked?: boolean; containerId?: string | null; strokeWidth?: number
  points?: readonly (readonly [number, number])[]
}
const LINEAR = new Set(['arrow', 'line', 'freedraw'])

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/**
 * Whether a scene point lands on something a press would select or drag: a shape (its rotated box), a
 * line or arrow (its path), or the box of the selection with its handles. Anything else is empty canvas.
 */
export function hitsDrawing(elements: readonly Shape[], selected: Readonly<Record<string, boolean>>, x: number, y: number, zoom: number) {
  const tolerance = 8 / zoom, handles = 28 / zoom
  let selection: [number, number, number, number] | null = null
  for (const element of elements) {
    if (element.isDeleted || element.containerId) continue
    const isSelected = !!selected[element.id]
    if (isSelected) {
      const box: [number, number, number, number] = LINEAR.has(element.type) && element.points?.length
        ? element.points.reduce<[number, number, number, number]>((bounds, [px, py]) => [Math.min(bounds[0], element.x + px), Math.min(bounds[1], element.y + py), Math.max(bounds[2], element.x + px), Math.max(bounds[3], element.y + py)], [Infinity, Infinity, -Infinity, -Infinity])
        : [element.x, element.y, element.x + element.width, element.y + element.height]
      selection = selection ? [Math.min(selection[0], box[0]), Math.min(selection[1], box[1]), Math.max(selection[2], box[2]), Math.max(selection[3], box[3])] : box
    }
    if (element.locked) continue
    if (LINEAR.has(element.type) && element.points?.length) {
      const reach = tolerance + (element.strokeWidth ?? 1) / 2
      const points = element.points
      if (points.length === 1 && Math.hypot(x - element.x - points[0][0], y - element.y - points[0][1]) <= reach) return true
      for (let index = 1; index < points.length; index++) {
        if (distanceToSegment(x, y, element.x + points[index - 1][0], element.y + points[index - 1][1], element.x + points[index][0], element.y + points[index][1]) <= reach) return true
      }
      continue
    }
    // The point turned into the element's own frame, so a rotated shape is tested as drawn.
    const cx = element.x + element.width / 2, cy = element.y + element.height / 2
    const cos = Math.cos(-element.angle), sin = Math.sin(-element.angle)
    const lx = cx + (x - cx) * cos - (y - cy) * sin, ly = cy + (x - cx) * sin + (y - cy) * cos
    const left = Math.min(element.x, element.x + element.width), top = Math.min(element.y, element.y + element.height)
    if (lx >= left - tolerance && lx <= left + Math.abs(element.width) + tolerance && ly >= top - tolerance && ly <= top + Math.abs(element.height) + tolerance) return true
  }
  return !!selection && x >= selection[0] - handles && x <= selection[2] + handles && y >= selection[1] - handles && y <= selection[3] + handles
}

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

/**
 * Mouse moves on the drawing as in a map: dragging empty canvas (or anything while Space is held) moves
 * the view, Shift+drag on empty canvas draws a selection box, and dragging a shape still moves it.
 * Space over the drawing never scrolls the page. Touch keeps Excalidraw's own gestures.
 * Returns the cleanup.
 */
export function panByDrag(stage: HTMLElement, api: () => ExcalidrawImperativeAPI | null): () => void {
  let hovering = false, space = false
  let pan: { pointer: number; x: number; y: number; scrollX: number; scrollY: number; moved: boolean; space: boolean } | null = null
  const mark = (value: 'hover' | 'drag' | null) => { if (value) stage.dataset.pan = value; else delete stage.dataset.pan }
  const canvasOf = (target: EventTarget | null) => target instanceof HTMLCanvasElement && target.classList.contains('interactive') && stage.contains(target) ? target : null
  /** Whether the press belongs to the view (true) or to Excalidraw (false). */
  const wantsPan = (event: PointerEvent) => {
    const editor = api()
    if (!editor || event.pointerType === 'touch' || event.button !== 0 || !canvasOf(event.target)) return false
    const state = editor.getAppState()
    if (state.viewModeEnabled || state.editingTextElement || state.newElement) return false
    if (space) return true
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false
    if (!['selection', 'lasso'].includes(state.activeTool.type)) return false
    const point = viewportCoordsToSceneCoords({ clientX: event.clientX, clientY: event.clientY }, state)
    return !hitsDrawing(editor.getSceneElements() as unknown as Shape[], state.selectedElementIds, point.x, point.y, state.zoom.value)
  }
  const onDown = (event: PointerEvent) => {
    if (!wantsPan(event)) return
    const state = api()!.getAppState()
    event.preventDefault()
    event.stopPropagation()
    ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
    // Pressing the drawing gives it the keyboard, as Excalidraw's own press would.
    stage.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
    pan = { pointer: event.pointerId, x: event.clientX, y: event.clientY, scrollX: state.scrollX, scrollY: state.scrollY, moved: false, space }
    mark('drag')
  }
  const onMove = (event: PointerEvent) => {
    if (pan && event.pointerId === pan.pointer) {
      event.stopPropagation()
      const editor = api()
      if (!editor) return
      const dx = event.clientX - pan.x, dy = event.clientY - pan.y
      if (!pan.moved && Math.hypot(dx, dy) < 3) return
      pan.moved = true
      const zoom = editor.getAppState().zoom.value
      editor.updateScene({ appState: { scrollX: pan.scrollX + dx / zoom, scrollY: pan.scrollY + dy / zoom }, captureUpdate: CaptureUpdateAction.NEVER })
      return
    }
    if (event.pointerType === 'touch' || event.buttons !== 0) return
    const canvas = canvasOf(event.target)
    if (!canvas) { if (stage.dataset.pan === 'hover') mark(null); return }
    const editor = api(), state = editor?.getAppState()
    const idle = !!state && !state.viewModeEnabled && !state.editingTextElement && !state.newElement && ['selection', 'lasso'].includes(state.activeTool.type)
    const empty = idle && !event.shiftKey && (() => {
      const point = viewportCoordsToSceneCoords({ clientX: event.clientX, clientY: event.clientY }, state!)
      return !hitsDrawing(editor!.getSceneElements() as unknown as Shape[], state!.selectedElementIds, point.x, point.y, state!.zoom.value)
    })()
    mark(empty || space ? 'hover' : null)
  }
  const onUp = (event: PointerEvent) => {
    if (!pan || event.pointerId !== pan.pointer) return
    event.stopPropagation()
    const { moved, space: spaced } = pan
    pan = null
    mark(space ? 'hover' : null)
    // A click on empty canvas clears the selection, as it does in Excalidraw.
    if (!moved && !spaced) api()?.updateScene({ appState: { selectedElementIds: {}, selectedGroupIds: {}, selectedLinearElement: null } as never, captureUpdate: CaptureUpdateAction.NEVER })
  }
  const onEnter = () => { hovering = true }
  const onLeave = () => { hovering = false; if (!pan && stage.dataset.pan === 'hover') mark(null) }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== ' ' || typing(event.target)) return
    const inside = event.target instanceof Node && stage.contains(event.target)
    if (!hovering && !inside) return
    // The page under the drawing does not scroll; the press moves the view instead.
    event.preventDefault()
    if (event.repeat) return
    space = true
    if (!pan) mark('hover')
  }
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key !== ' ' || !space) return
    space = false
    if (!pan) mark(null)
  }
  const onBlur = () => { space = false; if (!pan) mark(null) }
  stage.addEventListener('pointerdown', onDown, true)
  stage.addEventListener('pointermove', onMove, true)
  stage.addEventListener('pointerup', onUp, true)
  stage.addEventListener('pointercancel', onUp, true)
  stage.addEventListener('pointerenter', onEnter)
  stage.addEventListener('pointerleave', onLeave)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('blur', onBlur)
  return () => {
    stage.removeEventListener('pointerdown', onDown, true)
    stage.removeEventListener('pointermove', onMove, true)
    stage.removeEventListener('pointerup', onUp, true)
    stage.removeEventListener('pointercancel', onUp, true)
    stage.removeEventListener('pointerenter', onEnter)
    stage.removeEventListener('pointerleave', onLeave)
    document.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('keyup', onKeyUp, true)
    window.removeEventListener('blur', onBlur)
  }
}

/**
 * Keeps the middle of the view in place while the drawing's box changes size (opening or closing full
 * screen, a wider panel): Excalidraw itself pins the top-left corner.
 */
export function keepCenter(stage: HTMLElement, api: () => ExcalidrawImperativeAPI | null): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {}
  let last: { width: number; height: number } | null = null
  const observer = new ResizeObserver(() => {
    const { width, height } = stage.getBoundingClientRect()
    const editor = api()
    if (!width || !height) return
    if (editor && last) {
      editor.refresh()
      const state = editor.getAppState(), zoom = state.zoom.value
      editor.updateScene({ appState: { scrollX: state.scrollX + (width - last.width) / 2 / zoom, scrollY: state.scrollY + (height - last.height) / 2 / zoom }, captureUpdate: CaptureUpdateAction.NEVER })
    }
    last = { width, height }
  })
  observer.observe(stage)
  return () => observer.disconnect()
}
