import { useCallback, useEffect } from 'react'
import type { CanvasDetail } from '../../shared/contracts/canvas'
import type { CanvasDraft, CanvasOp } from './canvas-model'
import type { CanvasState, CanvasStore } from './canvas-store'
import { useCanvasState } from './useCanvases'

const NO_OPS: CanvasOp[] = [], NO_DRAFTS: CanvasDraft[] = []

/** One canvas with this device's pending writes on top. `detail` is null only before its first read. */
export function useCanvas(store: CanvasStore, canvasId: string): { detail: CanvasDetail | null; ops: CanvasOp[]; drafts: CanvasDraft[]; error: string } {
  useEffect(() => { store.open(canvasId) }, [store, canvasId])
  return {
    detail: useCanvasState(store, useCallback((state: CanvasState) => state.details[canvasId] ?? (state.detailErrors[canvasId] ? null : state.previews?.[canvasId]) ?? null, [canvasId])),
    ops: useCanvasState(store, useCallback((state: CanvasState) => state.ops[canvasId] ?? NO_OPS, [canvasId])),
    drafts: useCanvasState(store, useCallback((state: CanvasState) => state.drafts[canvasId] ?? NO_DRAFTS, [canvasId])),
    error: useCanvasState(store, useCallback((state: CanvasState) => state.detailErrors[canvasId] ?? '', [canvasId]))
  }
}
