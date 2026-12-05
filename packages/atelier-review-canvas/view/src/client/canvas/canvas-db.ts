import type { CanvasDraft, CanvasOp } from './canvas-model'
import { hostRequest } from '../../../bridge'
export interface LocalRow { canvasId: string; draft?: Omit<CanvasDraft, 'live'>; op?: CanvasOp }
export const localKey = (scope: string, canvasId: string, id: string): string[] => [scope, canvasId, id]
export const readLocal = (scope: string): Promise<LocalRow[]> => hostRequest('localRead', scope)
export const writeLocal = (puts: Array<{ key: string[]; row: LocalRow }>, deletes: string[][]): Promise<unknown> => hostRequest('localWrite', { puts, deletes })
export const hasLocal = (key: string[]): Promise<boolean> => hostRequest('localHas', key)
export async function closeLocalForTests() { await (globalThis as any).atelierView?.closeLocalForTests?.() }
