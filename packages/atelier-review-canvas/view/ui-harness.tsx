/** Source-only integration harness: retain the real host card and mount the package view/store in-process.
 * Iframe authorization is guarded separately by the host ExtensionView cases. No core UI mirror exists. */
import { vi } from 'vitest'
vi.mock('@atelier-host/src/client/screens/canvas/HostCanvases', async original => {
  const actual = await original<typeof import('@atelier-host/src/client/screens/canvas/HostCanvases')>()
  const { useEffect, useState, useSyncExternalStore } = await import('react')
  const { HostCanvases } = await import('./src/client/screens/canvas/HostCanvases')
  const { LooseWords } = await import('./src/client/screens/canvas/TaskCanvases')
  const { canvasStore } = await import('./src/client/canvas/canvas-store')
  const { useCanvasState } = await import('./src/client/canvas/useCanvases')
  return { ...actual, HostCanvases: (props: any) => {
    const store = canvasStore(props.client, props.host), state = useCanvasState(store, state => state)
    const channel = actual.reviewChannel(props.client, props.host), snapshot = useSyncExternalStore(channel.subscribe, channel.get)
    const [pages, setPages] = useState<{ pages: unknown[]; pagesSettled: boolean }>({ pages: [], pagesSettled: false })
    useEffect(() => { channel.setOutput({ count: state.list?.canvases.length ?? 0, ...pages }) }, [channel, state.list, pages])
    return <><HostCanvases {...props} onPages={(next: unknown[], settled: boolean) => setPages({ pages: next, pagesSettled: settled })}/>{Object.values(snapshot.inputs).map((input: any) => <LooseWords key={input.visitId} store={store} addFeedback={input.addFeedback}/>)}</>
  } }
})
vi.mock('@atelier-host/src/client/review-decision-host', async () => {
  const { useEffect, useRef } = await import('react')
  const { useCanvasDecision } = await import('./src/client/screens/canvas/useCanvasDecision')
  const { canvasCases } = await import('./src/client/screens/canvas/TaskCanvases')
  const { canvasStore } = await import('./src/client/canvas/canvas-store')
  const { reviewChannel } = await import('@atelier-host/src/client/screens/canvas/HostCanvases')
  return { useCanvasDecision: (props: any) => {
    const result = useCanvasDecision(props), store = canvasStore(props.client, props.taskId)
    const channel = reviewChannel(props.client, { kind: 'task', id: props.taskId })
    const latest = useRef(props); latest.current = props
    const feedback = useRef((text: string) => latest.current.addFeedback(text)).current
    const handler = useRef(async () => {}).current
    useEffect(() => { channel.setInput(props.visitId, { visitId: props.visitId, addFeedback: feedback, feedback: props.feedback, active: props.active }, handler); return () => channel.removeInput(props.visitId, handler) }, [channel, props.visitId, props.feedback, props.active])
    return { ...result, cases: props.report ? canvasCases(store, props.visitId, props.report) : { count: () => 0, open: () => false } }
  } }
})
vi.mock('@atelier-host/src/client/screens/screen-comment-store', async () => import('./src/client/screens/screen-comment-store'))
vi.mock('@atelier-host/src/client/screens/screen-comment-send', async () => import('./src/client/screens/screen-comment-send'))
vi.mock('@atelier-host/src/client/screens/NoteComposer', async () => import('./src/client/screens/NoteComposer'))
