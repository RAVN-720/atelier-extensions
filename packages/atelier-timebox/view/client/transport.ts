import { useEffect, useMemo, useState } from 'react'
import type { ExternalViewBridge as ViewBridge, ViewState } from '../../../../view-ui/bridge'

export interface WorkspaceTransport {
  readonly active?: boolean
  call<T>(path: string, input?: unknown, requestId?: string, signal?: AbortSignal): Promise<T>
  watch(onChange: () => void, signal: AbortSignal, onChat?: (conversationId: string) => void, onAccounts?: () => void): Promise<void>
}

export interface WorkspaceClient extends WorkspaceTransport { readonly connection: { url: string } }

export class CallError extends Error {
  constructor(message: string, readonly definitive: boolean, readonly code?: string) { super(message) }
}

const INITIAL: ViewState = { active: false, params: {} }

export function createViewClient(view: ViewBridge) {
  let state = INITIAL
  const listeners = new Set<() => void>()
  return {
    get active() { return state.active },
    connection: { url: 'extension://atelier-timebox' },
    async call<T>(path: string, input?: unknown, requestId?: string, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) throw signal.reason
      const reply = view.call(path, input, requestId).catch((error: unknown) => {
        if (!(error instanceof Error)) throw error
        const { definitive, code } = error as Error & { definitive?: boolean; code?: string }
        throw new CallError(error.message, definitive === true, code)
      })
      if (!signal) return reply as Promise<T>
      // A date selection can retire one reader even when the view stays open.
      return new Promise<T>((resolve, reject) => {
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        void reply.then(
          value => { signal.removeEventListener('abort', abort); resolve(value as T) },
          error => { signal.removeEventListener('abort', abort); reject(error) }
        )
      })
    },
    watch(onChange: () => void, signal: AbortSignal): Promise<void> {
      return new Promise(resolve => {
        if (signal.aborted) { resolve(); return }
        listeners.add(onChange)
        signal.addEventListener('abort', () => { listeners.delete(onChange); resolve() }, { once: true })
      })
    },
    sync(next: ViewState) {
      const previous = state
      state = next
      if (previous.active !== next.active) {
        document.dispatchEvent(new Event(next.active ? 'atelier:resume' : 'atelier:background'))
      } else if (next.active && previous.revision !== next.revision) {
        for (const listener of [...listeners]) listener()
      }
    }
  } satisfies WorkspaceClient & { sync(state: ViewState): void }
}

export function useViewClient(view: ViewBridge) {
  const client = useMemo(() => createViewClient(view), [view])
  const [state, setState] = useState<ViewState>(INITIAL)
  useEffect(() => view.onState(next => { client.sync(next); setState(next) }), [view, client])
  return { client, state }
}
