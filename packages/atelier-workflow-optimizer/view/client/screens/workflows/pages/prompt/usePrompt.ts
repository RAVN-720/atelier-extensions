import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { PromptTarget } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import type { WorkflowPagesAPI } from '../api'
import { promptStore, type PromptState, type PromptStore } from './store'

export type OptimizeState = 'idle' | 'run' | 'diff' | 'done'
export interface PromptDocument extends PromptState { state: OptimizeState; store: PromptStore }

/** One prompt while it is on screen. */
export function usePrompt(api: WorkflowPagesAPI, target: PromptTarget, { wanted, active, revision, offline, onChanged }: { wanted: boolean; active: boolean; revision?: number; offline: boolean; onChanged: () => void }): PromptDocument {
  const key = `${target.kind}:${target.id}:${target.nodeId ?? ''}`
  const store = useMemo(() => promptStore(api, target), [api, key]), shown = useSyncExternalStore(store.subscribe, store.get)
  useEffect(() => { if (wanted) void store.read() }, [wanted, store, revision])
  // The step graph and the rings show what a write changed.
  const changed = useRef(onChanged), { view } = shown, seen = `${view?.rev}:${view?.score?.total}:${view?.issues.length}`, last = useRef({ store, seen })
  changed.current = onChanged
  useEffect(() => {
    if (last.current.store === store && last.current.seen !== seen && last.current.seen !== 'undefined:undefined:undefined') changed.current()
    last.current = { store, seen }
  }, [store, seen])
  const away = useRef(offline)
  useEffect(() => {
    if (away.current && !offline) store.retry()
    away.current = offline
  }, [store, offline])
  useEffect(() => { addEventListener('online', store.retry); return () => removeEventListener('online', store.retry) }, [store])
  // A run that ends without an event is still noticed, and so is a first read that failed.
  const running = view?.proposal?.state === 'running', translating = view?.translation?.state === 'running', scoring = view?.scoreState === 'running', unread = !view && shown.readFailed
  useEffect(() => {
    if (!wanted || !active || !(running || translating || scoring || unread)) return
    const timer = setInterval(() => void store.read(), running ? 700 : unread ? 4000 : 2500)
    return () => clearInterval(timer)
  }, [wanted, active, running, translating, scoring, unread, store])
  const proposal = view?.proposal?.state
  return { ...shown, readFailed: shown.readFailed && !view, store, state: proposal === 'running' ? 'run' : proposal === 'ready' ? 'diff' : shown.applied ? 'done' : 'idle' }
}
