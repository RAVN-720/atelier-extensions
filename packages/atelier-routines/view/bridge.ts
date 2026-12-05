import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'

interface ViewState {
  active: boolean
  revision?: number
  params: Record<string, string | null>
}

interface ViewBridge {
  onState(listener: (state: ViewState) => void): () => void
  call(path: string, input?: unknown, requestId?: string): Promise<unknown>
  emit(name: string, value?: unknown): void
}

export interface RoutineClient {
  call<T>(path: string, input?: unknown, requestId?: string): Promise<T>
  visible(): boolean
  subscribe(listener: () => void): () => void
}

export function mountView(render: (state: ViewState, client: RoutineClient, bridge: ViewBridge) => ReactNode) {
  const target = document.getElementById('root')
  const bridge = (globalThis as typeof globalThis & { atelierView?: ViewBridge }).atelierView
  if (!target || !bridge) return
  const root = createRoot(target)
  const listeners = new Set<() => void>()
  let current: ViewState | undefined
  const client: RoutineClient = {
    call: <T,>(path: string, input?: unknown, requestId?: string) => bridge.call(path, input, requestId) as Promise<T>,
    visible: () => current?.active === true,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
  }
  bridge.onState(state => {
    const previous = current
    current = state
    root.render(render(state, client, bridge))
    if (state.active !== previous?.active || state.revision !== previous?.revision) {
      for (const listener of listeners) listener()
    }
  })
}
