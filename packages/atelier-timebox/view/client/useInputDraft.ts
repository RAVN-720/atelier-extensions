import { useCallback, useReducer } from 'react'
import type { WorkspaceClient } from './transport'

const stores = new WeakMap<WorkspaceClient, Map<string, { text: string }>>()

/** Keep the user's unsent text across screen visits within this client session. */
export function useInputDraft(client: WorkspaceClient, identity: string) {
  let store = stores.get(client)
  if (!store) { store = new Map(); stores.set(client, store) }
  let draft = store.get(identity)
  if (!draft) { draft = { text: '' }; store.set(identity, draft) }
  const current = draft
  const [, render] = useReducer(n => n + 1, 0)
  const setText = useCallback((text: string) => { current.text = text; render() }, [current])
  const clear = useCallback((expectedText: string) => {
    if (current.text !== expectedText) return
    current.text = ''; render()
  }, [current])
  return { text: current.text, setText, clear }
}
