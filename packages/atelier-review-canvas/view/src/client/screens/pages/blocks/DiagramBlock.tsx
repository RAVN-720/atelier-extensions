import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Maximize2 } from 'lucide-react'
import { CaptureUpdateAction, Excalidraw, convertToExcalidrawElements } from '@excalidraw/excalidraw'
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import '@excalidraw/excalidraw/index.css'
import type { DEdge, DNode, DiagramBlock, DrawingElement } from '../../../../shared/page-blocks'
import { FullLayer, usePageFull } from '../page-full'
import { useBlocksEnv } from './blocks-env'
import { FailureLine } from './answer-blocks'
import type { DiagramSession } from './page-edits'
import { connector, nodeSize, placeNodes } from './diagram-model'

const SHAPE = { box: 'rectangle', diamond: 'diamond', pill: 'ellipse' } as const

/** A page's steps and connections drawn as Excalidraw shapes: each step keeps its id, each connection is an arrow bound to both ends. */
function drawnFrom(nodes: DNode[], edges: DEdge[]): DrawingElement[] {
  const placed = placeNodes(nodes, edges), byId = new Map(placed.map(node => [node.id, node]))
  const skeletons: ExcalidrawElementSkeleton[] = [
    ...placed.map(node => {
      const { w, h } = nodeSize(node)
      return { type: SHAPE[node.shape], id: node.id, x: node.x, y: node.y, width: w, height: h, label: { text: node.label }, ...(node.shape === 'box' ? { roundness: { type: 3 } } : {}) } as ExcalidrawElementSkeleton
    }),
    // Excalidraw binds an arrow to its ends but does not route it: each one is drawn between them here.
    ...edges.filter(edge => byId.has(edge.from) && byId.has(edge.to) && edge.from !== edge.to)
      .map(edge => {
        const line = connector(byId.get(edge.from)!, byId.get(edge.to)!)
        // A bent connection curves through its bend.
        return { type: 'arrow', ...line, ...(line.points.length > 2 ? { roundness: { type: 2 } } : {}), start: { id: edge.from }, end: { id: edge.to }, ...(edge.label ? { label: { text: edge.label } } : {}) } as ExcalidrawElementSkeleton
      })
  ]
  return convertToExcalidrawElements(skeletons, { regenerateIds: false }) as unknown as DrawingElement[]
}
const sceneOf = (session: DiagramSession) => session.scene ?? drawnFrom(session.nodes, session.edges)

/** The host page's light or dark theme, followed while it changes. */
function useTheme(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  const [theme, setTheme] = useState(read)
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return theme
}

/**
 * A flowchart the person draws in Excalidraw, with its tools and shortcuts. The drawing is saved
 * once it rests (`taskPage.edit`); 交給 agent tells the agent what changed. Narrower than 700 px it is
 * view-only on the page; 全螢幕 edits at any width.
 */
export function DiagramBlockView({ block }: { block: DiagramBlock }) {
  const { edits, rev, size } = useBlocksEnv()
  useSyncExternalStore(edits.subscribe, edits.getVersion)
  const session = edits.diagram(block, rev)
  const full = usePageFull({ escape: false })
  const title = block.title ?? '流程圖'
  const handover = edits.handover(block.id)
  const status = <>
    {handover > 0 ? <>
      <span className="bk-dg-changes">你改了 {handover} 處</span>
      <button type="button" className="btn bk-primary bk-small-btn" disabled={session.sending} onClick={() => void edits.sendEdits(block.id)}>交給 agent</button>
    </> : session.sent && <span className="bk-dg-sent" role="status">已交給 agent</span>}
  </>
  const lines = <>
    {session.notice && <p className="bk-dg-notice" role="status">{session.notice}</p>}
    <FailureLine failure={session.failure}/>
  </>
  return <section className="bk-diagram" data-editable={size !== 'narrow' || undefined} data-size={size} aria-label={title}>
    <header className="bk-dg-head">
      {block.title && <h3>{block.title}</h3>}
      <span className="bk-dg-spacer"/>
      {status}
      <button type="button" className="btn bk-small-btn" onClick={event => full.open(event.currentTarget)}><Maximize2 size={15} aria-hidden="true"/>全螢幕</button>
    </header>
    {!full.isOpen && lines}
    <div className="bk-dg-stage">
      {full.isOpen ? <p className="bk-dg-away">正在全螢幕編輯</p> : <Board blockId={block.id} session={session} editable={size !== 'narrow'}/>}
    </div>
    {full.isOpen && <FullLayer title={title} layer={full.layer!} onClose={full.close} escape={false}>
      <div className="bk-dg-full">
        {(handover > 0 || session.sent) && <div className="bk-dg-head"><span className="bk-dg-spacer"/>{status}</div>}
        {lines}
        <div className="bk-dg-stage"><Board blockId={block.id} session={session} editable full/></div>
      </div>
    </FullLayer>}
  </section>
}

/** The editor. It owns the drawing while the person draws; a scene from elsewhere (`sceneVersion`) is loaded into it. */
function Board({ blockId, session, editable, full = false }: { blockId: string; session: DiagramSession; editable: boolean; full?: boolean }) {
  const { edits } = useBlocksEnv()
  const theme = useTheme()
  const api = useRef<ExcalidrawImperativeAPI | null>(null)
  const initial = useMemo(() => sceneOf(session), []) // eslint-disable-line react-hooks/exhaustive-deps -- the editor holds the drawing after it loads
  // The first change after a load is the editor settling what it loaded (text measured, arrows routed), not the person's.
  const settling = useRef(true), loaded = useRef(session.sceneVersion)
  useEffect(() => {
    if (session.sceneVersion === loaded.current || !api.current) return
    loaded.current = session.sceneVersion
    settling.current = true
    api.current.updateScene({ elements: sceneOf(session) as never, captureUpdate: CaptureUpdateAction.NEVER })
  }, [session])
  return <Excalidraw
    initialData={{ elements: initial as never }}
    excalidrawAPI={value => { api.current = value }}
    onChange={elements => {
      const drawing = elements as unknown as DrawingElement[]
      if (settling.current) {
        settling.current = false
        edits.shown(blockId, drawing)
        // The whole drawing in view, never enlarged past its own size.
        api.current?.scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.9, maxZoom: 1 })
        return
      }
      if (editable) edits.draw(blockId, drawing)
    }}
    viewModeEnabled={!editable}
    theme={theme}
    langCode="zh-TW"
    autoFocus={full}
    handleKeyboardGlobally={full}
    UIOptions={{ tools: { image: false }, canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: null } }}/>
}
