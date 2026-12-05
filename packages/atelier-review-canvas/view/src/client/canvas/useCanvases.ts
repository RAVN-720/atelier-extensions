import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { CanvasHost, CanvasSummary } from '../../shared/contracts/canvas'
import type { WorkspaceClient } from '../transport'
import { canvasStore, type CanvasState, type CanvasStore } from './canvas-store'

/** One value of a task's canvases; re-renders only when that value changes. Reads nothing by itself. */
export function useCanvasState<T>(store: CanvasStore, select: (state: CanvasState) => T): T {
  return useSyncExternalStore(store.subscribe, useCallback(() => select(store.get()), [store, select]))
}

const selectList = (state: CanvasState) => state.host === 'off' ? NONE : state.list?.canvases ?? NONE
const NONE: CanvasSummary[] = []

/** The task's canvases, re-read on mount and on every workspace snapshot. Empty on an older daemon. */
export function useCanvases(client: WorkspaceClient, taskId: string | CanvasHost, revision?: number): { store: CanvasStore; canvases: CanvasSummary[] } {
  const store = canvasStore(client, taskId)
  useEffect(() => { void store.refresh() }, [store, revision])
  return { store, canvases: useCanvasState(store, selectList) }
}
