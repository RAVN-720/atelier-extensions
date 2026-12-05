import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import { ArrowUpRight, Diamond, MousePointer2, RectangleHorizontal, Trash2, Undo2, X } from 'lucide-react'
import type { DEdge, DShape, DiagramBlock } from '../../../../shared/page-blocks'
import { useBlocksEnv, useWidth } from './blocks-env'
import { FailureLine } from './answer-blocks'
import { MAX_EDGES, MAX_NODES } from './page-edits'
import { bounds, edgeKey, edgePath, fitView, newId, nodeSize, snap, type DiagramOp, type Placed } from './diagram-model'

type Tool = 'select' | DShape | 'connect'
type Selection = { kind: 'node' | 'edge'; id: string } | null
type View = { x: number; y: number; k: number }
type Gesture =
  | { kind: 'drag'; pointerId: number; id: string; ox: number; oy: number; sx: number; sy: number; moved: boolean }
  | { kind: 'pan'; pointerId: number; sx: number; sy: number; vx: number; vy: number; moved: boolean }
  | { kind: 'pinch'; dist: number; mx: number; my: number; view: View }

const NEW_LABEL: Record<DShape, string> = { box: '新步驟', diamond: '條件？', pill: '結束' }
const SHAPE_NAME: Record<DShape, string> = { box: '方框', diamond: '菱形', pill: '圓角' }
const MIN_K = 0.3, MAX_K = 2

function PillIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="2" y="7" width="20" height="10" rx="5"/></svg>
}
const TOOLS: { tool: Tool; label: string; title: string; Icon: () => ReactElement }[] = [
  { tool: 'select', label: '選取', title: '選取與移動', Icon: () => <MousePointer2 size={20} aria-hidden="true"/> },
  { tool: 'box', label: '方框', title: '方框：點空白處放一個步驟', Icon: () => <RectangleHorizontal size={20} aria-hidden="true"/> },
  { tool: 'diamond', label: '菱形', title: '菱形：條件', Icon: () => <Diamond size={20} aria-hidden="true"/> },
  { tool: 'pill', label: '圓角', title: '圓角：開始或結束', Icon: PillIcon },
  { tool: 'connect', label: '連線', title: '連線：點起點，再點終點', Icon: () => <ArrowUpRight size={20} aria-hidden="true"/> }
]

/**
 * A flowchart the person edits (F1): drag, add, connect, rename, delete, undo. Each completed
 * gesture is one operation, shown at once and saved as the whole diagram (`taskPage.edit`).
 * Narrower than 700 px it is view-only: pan and zoom.
 */
export function DiagramBlockView({ block }: { block: DiagramBlock }) {
  const { edits, rev, size } = useBlocksEnv()
  useSyncExternalStore(edits.subscribe, edits.getVersion)
  const session = edits.diagram(block, rev)
  const editable = size !== 'narrow'
  const [tool, setTool] = useState<Tool>('select')
  const [selection, setSelection] = useState<Selection>(null)
  const [connectFrom, setConnectFrom] = useState<string | null>(null)
  const [live, setLiveState] = useState<{ id: string; x: number; y: number } | null>(null)
  // The drag's position as of the last move, whether or not React has drawn it yet.
  const liveRef = useRef(live)
  const setLive = (next: typeof live) => { liveRef.current = next; setLiveState(next) }
  const [view, setView] = useState<View>({ x: 24, y: 24, k: 1 })
  const [focusLabel, setFocusLabel] = useState(0)
  const stage = useRef<HTMLDivElement>(null), gesture = useRef<Gesture | null>(null), pointers = useRef(new Map<number, { x: number; y: number }>())
  const width = useWidth(stage), fitted = useRef(false)
  const viewRef = useRef(view); viewRef.current = view

  const content = session.content
  const shown = useMemo(() => live ? content.nodes.map(node => node.id === live.id ? { ...node, x: live.x, y: live.y } : node) : content.nodes, [content.nodes, live])
  const byId = useMemo(() => new Map(shown.map(node => [node.id, node])), [shown])
  const selectedNode = selection?.kind === 'node' ? byId.get(selection.id) ?? null : null
  const selectedEdge = selection?.kind === 'edge' ? content.edges.find(edge => edgeKey(edge) === selection.id) ?? null : null
  const apply = (op: DiagramOp) => edits.apply(block.id, op)

  // Fit the whole diagram once, when the stage first has a size.
  useLayoutEffect(() => {
    if (fitted.current || !width || !stage.current) return
    fitted.current = true
    setView(fitView(content.nodes, width, stage.current.clientHeight))
  }, [width, content.nodes])
  useEffect(() => { if (!editable) { setTool('select'); setConnectFrom(null) } }, [editable])
  useEffect(() => {
    if ((tool === 'connect' && content.edges.length >= MAX_EDGES) || (tool !== 'select' && tool !== 'connect' && content.nodes.length >= MAX_NODES)) { setTool('select'); setConnectFrom(null) }
  }, [tool, content.nodes.length, content.edges.length])

  // Two-finger scroll pans; pinch (ctrl + wheel on a trackpad) zooms around the pointer. Needs a non-passive listener.
  useEffect(() => {
    const element = stage.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const current = viewRef.current
      if (event.ctrlKey || event.metaKey) {
        const box = element.getBoundingClientRect(), px = event.clientX - box.left, py = event.clientY - box.top
        const k = Math.max(MIN_K, Math.min(MAX_K, current.k * Math.exp(-event.deltaY * 0.01)))
        setView({ k, x: px - ((px - current.x) / current.k) * k, y: py - ((py - current.y) / current.k) * k })
      } else setView({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [])

  const world = (clientX: number, clientY: number) => {
    const box = stage.current!.getBoundingClientRect(), current = viewRef.current
    return { x: (clientX - box.left - current.x) / current.k, y: (clientY - box.top - current.y) / current.k }
  }
  const targetOf = (element: EventTarget | null) => {
    const hit = (element as Element | null)?.closest?.('[data-node],[data-edge]') as HTMLElement | SVGElement | null
    return hit ? hit.dataset.node ? { kind: 'node' as const, id: hit.dataset.node } : { kind: 'edge' as const, id: hit.dataset.edge! } : null
  }

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const element = stage.current!
    try { element.setPointerCapture(event.pointerId) } catch { /* a pointer that already left */ }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.current.size === 2) {
      // A second finger: the drag stops where it started, and the two fingers pan and zoom.
      setLive(null)
      const [a, b] = [...pointers.current.values()]
      gesture.current = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: viewRef.current }
      return
    }
    if (pointers.current.size > 2) return
    element.focus({ preventScroll: true })
    const target = targetOf(event.target), at = world(event.clientX, event.clientY)
    const pan = () => { gesture.current = { kind: 'pan', pointerId: event.pointerId, sx: event.clientX, sy: event.clientY, vx: viewRef.current.x, vy: viewRef.current.y, moved: false } }
    if (!editable) return pan()
    if (tool === 'connect') {
      if (target?.kind !== 'node') { setConnectFrom(null); return }
      if (!connectFrom) { setConnectFrom(target.id); setSelection(target); return }
      if (connectFrom !== target.id && !content.edges.some(edge => edge.from === connectFrom && edge.to === target.id)) {
        const edge: DEdge = { id: newId('e-', id => content.edges.some(entry => entry.id === id)), from: connectFrom, to: target.id }
        apply({ kind: 'connect', edge })
        setSelection({ kind: 'edge', id: edgeKey(edge) })
      }
      setConnectFrom(null)
      return
    }
    if (tool !== 'select' && !target) {
      const shape = tool, { w, h } = nodeSize({ shape, label: NEW_LABEL[shape] })
      const node: Placed = { id: newId('n-', id => content.nodes.some(entry => entry.id === id)), label: NEW_LABEL[shape], shape, x: snap(at.x - w / 2), y: snap(at.y - h / 2) }
      apply({ kind: 'add', node })
      setSelection({ kind: 'node', id: node.id })
      setTool('select')
      setFocusLabel(count => count + 1)
      return
    }
    if (target?.kind === 'node') {
      const node = byId.get(target.id)!
      setSelection(target)
      gesture.current = { kind: 'drag', pointerId: event.pointerId, id: node.id, ox: at.x - node.x, oy: at.y - node.y, sx: event.clientX, sy: event.clientY, moved: false }
      return
    }
    if (target?.kind === 'edge') { setSelection(target); return }
    pan()
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const current = gesture.current
    if (!current) return
    if (current.kind === 'pinch') {
      const [a, b] = [...pointers.current.values()]
      if (!a || !b) return
      const box = stage.current!.getBoundingClientRect(), dist = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
      const k = Math.max(MIN_K, Math.min(MAX_K, current.view.k * dist / current.dist))
      const ox = current.mx - box.left, oy = current.my - box.top
      setView({ k, x: mx - box.left - ((ox - current.view.x) / current.view.k) * k, y: my - box.top - ((oy - current.view.y) / current.view.k) * k })
      return
    }
    if (current.pointerId !== event.pointerId) return
    if (!current.moved && Math.hypot(event.clientX - current.sx, event.clientY - current.sy) < 3) return
    current.moved = true
    if (current.kind === 'pan') { setView(view => ({ ...view, x: current.vx + event.clientX - current.sx, y: current.vy + event.clientY - current.sy })); return }
    const at = world(event.clientX, event.clientY)
    const x = Math.max(0, snap(at.x - current.ox)), y = Math.max(0, snap(at.y - current.oy))
    const was = liveRef.current
    if (!was || was.id !== current.id || was.x !== x || was.y !== y) setLive({ id: current.id, x, y })
  }
  const up = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId)
    try { stage.current?.releasePointerCapture(event.pointerId) } catch { /* already released */ }
    const current = gesture.current
    if (!current) return
    if (current.kind === 'pinch') { if (pointers.current.size < 2) gesture.current = null; return }
    if (current.pointerId !== event.pointerId) return
    gesture.current = null
    if (current.kind === 'pan') { if (!current.moved) { setSelection(null); setConnectFrom(null) } return }
    const node = content.nodes.find(entry => entry.id === current.id), last = liveRef.current
    if (event.type !== 'pointercancel' && current.moved && last && node && (last.x !== node.x || last.y !== node.y)) apply({ kind: 'move', id: current.id, x: last.x, y: last.y })
    setLive(null)
  }

  const removeSelection = () => {
    if (selectedNode) { apply({ kind: 'remove', id: selectedNode.id }); setSelection(null) }
    else if (selectedEdge) { apply({ kind: 'disconnect', key: edgeKey(selectedEdge) }); setSelection(null) }
  }
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!editable) return
    if ((event.key === 'Delete' || event.key === 'Backspace') && selection) { event.preventDefault(); removeSelection() }
    else if (event.key === 'Escape') { setSelection(null); setConnectFrom(null); setTool('select') }
    else if (event.key.toLowerCase() === 'z' && (event.metaKey || event.ctrlKey) && !event.shiftKey) { event.preventDefault(); edits.undo(block.id) }
  }
  const setShape = (shape: DShape) => {
    if (!selectedNode || selectedNode.shape === shape) return
    const before = nodeSize(selectedNode), after = nodeSize({ shape, label: selectedNode.label })
    apply({ kind: 'shape', id: selectedNode.id, shape, x: snap(selectedNode.x + before.w / 2 - after.w / 2), y: snap(selectedNode.y + before.h / 2 - after.h / 2) })
  }

  const box = bounds(shown), edgeBox = { x: box.x - 200, y: box.y - 200, w: box.w + 400, h: box.h + 400 }
  const handover = edits.handover(block.id)
  const fullNodes = content.nodes.length >= MAX_NODES, fullEdges = content.edges.length >= MAX_EDGES
  const limit = !editable ? '' : [fullNodes ? `最多 ${MAX_NODES} 個步驟` : '', fullEdges ? `最多 ${MAX_EDGES} 條連線` : ''].filter(Boolean).join('，')
  const hint = !editable ? '' : tool === 'connect' ? (connectFrom ? '點終點' : '點起點') : tool !== 'select' ? '點空白處放置' : ''
  const title = block.title ?? '流程圖'
  return <section className="bk-diagram" data-editable={editable || undefined} data-size={size} aria-label={title}>
    <header className="bk-dg-head">
      {block.title && <h3>{block.title}</h3>}
      {hint && <span className="bk-dg-hint" role="status">{hint}</span>}
      <span className="bk-dg-spacer"/>
      {editable && <button type="button" className="btn bk-small-btn" disabled={!session.canUndo} onClick={() => edits.undo(block.id)}><Undo2 size={15} aria-hidden="true"/>復原</button>}
      {handover > 0 ? <>
        <span className="bk-dg-changes">你改了 {handover} 處</span>
        <button type="button" className="btn bk-primary bk-small-btn" disabled={session.sending} onClick={() => void edits.sendEdits(block.id)}>交給 agent</button>
      </> : session.sent && <span className="bk-dg-sent" role="status">已交給 agent</span>}
    </header>
    {session.notice && <p className="bk-dg-notice" role="status">{session.notice}</p>}
    {limit && <p className="bk-dg-notice">{limit}</p>}
    <FailureLine failure={session.failure}/>
    <div className="bk-dg-body">
      {editable && <div className="bk-dg-tools" role="toolbar" aria-label="工具" aria-orientation="vertical">
        {TOOLS.map(({ tool: value, label, title: tip, Icon }) => <button key={value} type="button" className="bk-dg-tool" aria-label={label} title={tip} aria-pressed={tool === value}
          disabled={value === 'connect' ? fullEdges : value !== 'select' && fullNodes}
          onClick={() => { setTool(value); setConnectFrom(null) }}><Icon/></button>)}
      </div>}
      <div ref={stage} className="bk-dg-stage" tabIndex={0} aria-label={`${title}：${content.nodes.length} 個步驟、${content.edges.length} 條連線`} data-tool={tool}
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${16 * view.k}px ${16 * view.k}px` }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
        <div className="bk-dg-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          <svg className="bk-dg-edges" aria-hidden="true" viewBox={`${edgeBox.x} ${edgeBox.y} ${edgeBox.w} ${edgeBox.h}`}
            style={{ left: edgeBox.x, top: edgeBox.y, width: edgeBox.w, height: edgeBox.h }}>
            {content.edges.map(edge => {
              const from = byId.get(edge.from), to = byId.get(edge.to)
              if (!from || !to || from === to) return null
              const path = edgePath(from, to), id = edgeKey(edge)
              return <g key={id} data-edge={id} data-selected={selection?.kind === 'edge' && selection.id === id || undefined}>
                <line className="bk-dg-hit" x1={path.x1} y1={path.y1} x2={path.x2} y2={path.y2}/>
                <line className="bk-dg-line" x1={path.x1} y1={path.y1} x2={path.x2} y2={path.y2}/>
                <polygon className="bk-dg-head-mark" points={path.head}/>
              </g>
            })}
          </svg>
          {shown.map(node => {
            const { w, h } = nodeSize(node), on = selection?.kind === 'node' && selection.id === node.id || connectFrom === node.id
            return <div key={node.id} className="bk-dg-node" data-node={node.id} data-shape={node.shape} data-selected={on || undefined}
              style={{ left: node.x, top: node.y, width: w, height: h }}>
              {node.shape === 'diamond' && <svg className="bk-dg-diamond" viewBox={`0 0 ${w} ${h}`} aria-hidden="true"><polygon points={`${w / 2},1 ${w - 1},${h / 2} ${w / 2},${h - 1} 1,${h / 2}`}/></svg>}
              <span>{node.label}</span>
            </div>
          })}
          {content.edges.map(edge => {
            const from = byId.get(edge.from), to = byId.get(edge.to)
            if (!edge.label || !from || !to || from === to) return null
            const { mid } = edgePath(from, to), id = edgeKey(edge)
            return <span key={id} className="bk-dg-label" data-edge={id} data-selected={selection?.kind === 'edge' && selection.id === id || undefined} style={{ left: mid.x, top: mid.y }}>{edge.label}</span>
          })}
        </div>
      </div>
      {editable && <aside className="bk-dg-panel" aria-label="屬性">
        {selectedNode ? <NodePanel key={selectedNode.id} node={selectedNode} edges={content.edges} byId={byId} focus={focusLabel}
          onLabel={label => apply({ kind: 'label', id: selectedNode.id, label })} onShape={setShape}
          onRemoveEdge={edge => apply({ kind: 'disconnect', key: edgeKey(edge) })} onRemove={removeSelection}/>
          : selectedEdge ? <EdgePanel key={edgeKey(selectedEdge)} edge={selectedEdge} byId={byId}
            onLabel={label => apply({ kind: 'edgeLabel', key: edgeKey(selectedEdge), label })} onRemove={removeSelection}/>
            : <p className="bk-dg-count">{content.nodes.length} 個步驟 · {content.edges.length} 條連線</p>}
      </aside>}
    </div>
  </section>
}

/** Text typed here is committed on Enter or when the field loses focus; Esc puts the old text back. */
function CommitField({ id, label, value, placeholder, onCommit, focus, allowEmpty = false }: { id: string; label: string; value: string; placeholder?: string; onCommit: (value: string) => void; focus?: number; allowEmpty?: boolean }) {
  const [text, setText] = useState(value)
  const field = useRef<HTMLInputElement>(null), skip = useRef(false)
  useEffect(() => { setText(value) }, [value])
  useEffect(() => { if (focus) { field.current?.focus(); field.current?.select() } }, [focus])
  const commit = () => {
    if (skip.current) { skip.current = false; return }
    const next = text.trim()
    if (next === value || (!next && !allowEmpty)) { setText(value); return }
    onCommit(next)
  }
  return <div className="bk-dg-field">
    <label htmlFor={id}>{label}</label>
    <input ref={field} id={id} type="text" value={text} placeholder={placeholder} maxLength={200} onChange={event => setText(event.currentTarget.value)} onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); commit(); skip.current = true; event.currentTarget.blur() }
        else if (event.key === 'Escape') { skip.current = true; setText(value); event.currentTarget.blur() }
      }}/>
  </div>
}

function NodePanel({ node, edges, byId, focus, onLabel, onShape, onRemoveEdge, onRemove }: {
  node: Placed; edges: DEdge[]; byId: Map<string, Placed>; focus: number
  onLabel: (label: string) => void; onShape: (shape: DShape) => void; onRemoveEdge: (edge: DEdge) => void; onRemove: () => void
}) {
  const own = edges.filter(edge => edge.from === node.id || edge.to === node.id)
  return <>
    <CommitField id={`bk-node-${node.id}`} label="文字" value={node.label} onCommit={onLabel} focus={focus}/>
    <div className="bk-dg-field" role="group" aria-labelledby={`bk-shape-${node.id}`}>
      <span id={`bk-shape-${node.id}`}>形狀</span>
      <div className="bk-dg-shapes">{(['box', 'diamond', 'pill'] as const).map(shape => <button key={shape} type="button" className="btn bk-small-btn" aria-pressed={node.shape === shape} onClick={() => onShape(shape)}>{SHAPE_NAME[shape]}</button>)}</div>
    </div>
    <div className="bk-dg-field">
      <span>連線 · {own.length}</span>
      {!!own.length && <ul className="bk-dg-edges-list">{own.map(edge => {
        const outgoing = edge.from === node.id, other = byId.get(outgoing ? edge.to : edge.from)
        return <li key={edgeKey(edge)}><span>{outgoing ? '→ ' : '← '}{other?.label ?? ''}{edge.label ? `（${edge.label}）` : ''}</span>
          <button type="button" className="bk-icon-btn" aria-label={`刪除連線：${outgoing ? node.label : other?.label} → ${outgoing ? other?.label : node.label}`} onClick={() => onRemoveEdge(edge)}><X size={16} aria-hidden="true"/></button></li>
      })}</ul>}
    </div>
    <button type="button" className="btn bk-danger bk-small-btn" onClick={onRemove}><Trash2 size={15} aria-hidden="true"/>刪除步驟</button>
  </>
}

function EdgePanel({ edge, byId, onLabel, onRemove }: { edge: DEdge; byId: Map<string, Placed>; onLabel: (label: string) => void; onRemove: () => void }) {
  return <>
    <p className="bk-dg-edge-name">{byId.get(edge.from)?.label} → {byId.get(edge.to)?.label}</p>
    <CommitField id={`bk-edge-${edgeKey(edge)}`} label="條件文字" value={edge.label ?? ''} placeholder="例如：是" onCommit={onLabel} allowEmpty/>
    <button type="button" className="btn bk-danger bk-small-btn" onClick={onRemove}><Trash2 size={15} aria-hidden="true"/>刪除連線</button>
  </>
}
