import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { bridge, hostRequest } from './bridge'
import { HostCanvases, type PageTab } from './src/client/screens/canvas/HostCanvases'
import { pageFull } from './src/client/screens/pages/page-full'
import { setMediaOpener } from './src/client/screens/pages/blocks/media'
import { setDrawioUrl } from './src/client/screens/pages/blocks/drawio-url'
import { LooseWords, canvasCases } from './src/client/screens/canvas/TaskCanvases'
import { useCanvasDecision } from './src/client/screens/canvas/useCanvasDecision'
import { canvasStore } from './src/client/canvas/canvas-store'
import { useCanvasState } from './src/client/canvas/useCanvases'
import { CallError } from './src/client/transport'
import type { CanvasHost } from './src/shared/contracts/canvas'
import './view.css'

const client = { connection: { url: '' }, watch: async () => {}, async call<T>(path: string, input?: unknown, requestId?: string): Promise<T> {
  try { return await bridge.call(path, input, requestId) } catch (error: any) { throw new CallError(error.message, error.definitive === true, error.code) }
} }
let state: any = null
const subscribers = new Set<() => void>()
setMediaOpener(request => bridge.openMedia(request))
bridge.onState((next: any) => { state = next; setDrawioUrl(next.drawio?.url ?? null); for (const fn of subscribers) fn() })
const subscribe = (fn: () => void) => { subscribers.add(fn); return () => { subscribers.delete(fn) } }
const output = { count: 0, decisions: {} as Record<string, unknown>, cases: {} as Record<string, number>, caseLinks: {} as Record<string, boolean>, pages: [] as PageTab[], pagesSettled: false }
let published = ''
function publish() { const raw = JSON.stringify(output); if (raw !== published) { published = raw; bridge.emit('snapshot', output) } }

function Decision({ input, command, host }: { input: any; command: any; host: CanvasHost }) {
  const latest = useRef(input); latest.current = input
  const pending = useRef<Promise<unknown>[]>([])
  const notes = useRef<any[]>(input.notes); notes.current = input.notes
  const request = (value: any) => hostRequest('decision', { ...value, visitId: input.visitId })
  const mutate = (value: any) => { const result = request(value); pending.current.push(result); void result.catch(() => {}) }
  const addFeedback = (text: string) => mutate({ kind: 'addFeedback', text })
  const args = { ...input, client, labelOf: (option: any) => input.labels[input.options.indexOf(option)] ?? option.label,
    refused: (key: string) => input.refused.includes(key), addFeedback,
    notes: { comments: input.notes, ready: input.notesReady, current: () => notes.current,
      clear: (sent: any[]) => { notes.current = notes.current.filter(item => !sent.some(entry => entry.id === item.id && entry.text === item.text)); mutate({ kind: 'clearNotes', sent }) },
      remove: (id: string) => { notes.current = notes.current.filter(item => item.id !== id); mutate({ kind: 'removeNote', id }) }, add: () => {}, update: () => {}, requestOpen: () => {}, openRequest: null },
    complete: async (option: any, look: unknown) => { const queued = pending.current.splice(0); await Promise.all(queued); return request({ kind: 'complete', key: option.condition ?? '', look }) }
  }
  const decision = useCanvasDecision(args)
  const store = canvasStore(client, host), full = useCanvasState(store, value => value)
  const seen = useRef(0)
  useEffect(() => {
    if (!command || command.seq <= seen.current || command.value?.visitId !== input.visitId || input.active === false) return
    seen.current = command.seq
    void hostRequest('commandAck', { seq: command.seq }).then(accepted => {
    if (!accepted) return
    if (command.name === 'choose') {
      const option = input.options.find((entry: any) => !entry.retry && (entry.condition ?? '') === command.value.key)
      if (option && !decision.choose(option)) void args.complete(option, undefined).catch(() => {})
    } else if (command.name === 'case' && input.report) canvasCases(store, input.visitId, input.report).open(command.value.caseId, null)
    }).catch(() => {})
  }, [command, input, decision, store])
  const status = JSON.stringify({ on: decision.on, count: decision.count, busy: decision.busy, error: decision.error })
  const cases = input.report ? Object.fromEntries(input.report.cases.map((entry: any) => [entry.id, canvasCases(store, input.visitId, input.report).count(entry.id)])) : {}
  const casesText = JSON.stringify(cases)
  const linksText = JSON.stringify(input.report ? Object.fromEntries(input.report.cases.map((entry: any) => [entry.id, canvasCases(store, input.visitId, input.report).has(entry.id)])) : {})
  // The carried canvases are all read, so caseLinks is final (a summary waits for it instead of showing every row first).
  const linksReady = input.report ? canvasCases(store, input.visitId, input.report).ready() : true
  useEffect(() => { output.decisions[input.visitId] = JSON.parse(status); output.cases = JSON.parse(casesText); output.caseLinks = JSON.parse(linksText); output.caseLinksReady = linksReady; publish() }, [input.visitId, status, casesText, linksText, linksReady, full])
  useEffect(() => () => { delete output.decisions[input.visitId]; publish() }, [input.visitId])
  return <LooseWords store={store} addFeedback={addFeedback}/>
}
const onPages = (pages: PageTab[], settled: boolean) => { output.pages = pages; output.pagesSettled = settled; publish() }
function App() {
  const current = useSyncExternalStore(subscribe, () => state)
  if (!current) return null
  return <Review key={current.params.host} state={current}/>
}
function Review({ state }: { state: any }) {
  const host: CanvasHost = JSON.parse(state.params.host), store = canvasStore(client, host)
  const full = useCanvasState(store, value => value)
  const htmlFull = useSyncExternalStore(pageFull.subscribe, pageFull.get)
  // A task's canvases are tabs with no viewer or sheet of their own.
  const expanded = (host.kind !== 'task' && (!!full.view || !!full.sheet)) || full.voice || htmlFull
  useEffect(() => { void bridge.setExpanded(expanded).catch(() => {}) }, [expanded])
  useEffect(() => { output.count = full.host === 'off' ? 0 : full.list?.canvases.length ?? 0; publish() }, [full])
  return <><HostCanvases client={client} host={host} revision={state.revision} active={state.active} showList={state.params.showList !== 'false'}
      page={state.params.page || null} allowScripts={state.params.allowScripts === 'true'} onPages={onPages}
      onOpenPage={id => bridge.emit('openPage', id)} onFile={(path, canvasId) => bridge.emit('file', { path, canvasId })}/>
    {host.kind === 'task' && Object.values(state.data?.inputs ?? {}).map((input: any) => <Decision key={input.visitId} input={{ ...input, active: input.active && state.active }} command={state.data?.command} host={host}/>)}</>
}
createRoot(document.getElementById('root')!).render(<App/> )
