/** What the host passes the view: `active` gates calls and events, `params` carries the host-owned state as strings. */
export interface ViewState {
  active: boolean
  revision?: string | number
  params: Record<string, string | null>
}

/** The subset of `globalThis.atelierView` this view uses. */
export interface ViewBridge {
  onState(listener: (state: ViewState) => void): () => void
  call(path: string, input?: unknown, requestId?: string): Promise<unknown>
  setDeviceState(value: unknown): Promise<void>
  onDeviceState(listener: (value: unknown) => void): () => void
  emit(name: string, value?: unknown): void
}

export const bridge = (globalThis as typeof globalThis & { atelierView?: ViewBridge }).atelierView

/** A host-supplied id: 1–200 characters with no surrounding space. */
export function validId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim() ? value : null
}

/** A JSON array of ids from a param, at most 200; anything else is an empty list. */
export function parseIds(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value.map(validId).filter((id): id is string => id !== null).slice(0, 200)
  } catch { return [] }
}
