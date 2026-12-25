import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../view-ui/Controls'
import { Dialog } from '../../../../view-ui/Overlay'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { CirclePlus, Plus, Repeat, Trash2, Undo2, X } from 'lucide-react'
import type { DayBlock, DayPlan, RepeatScope, ReplanProposal, TimeboxNow } from '../../src/shared/contracts/timebox'
import { DayAxis, type AxisDecoration } from '../screens/DayAxis'
import {
  CREATE_MINUTES, RESIZE_STEP, arrivedIn, canMoveStart, canResize, createSlot, dragLength, overlapping, previewMarks, repeatSentence, resizeRange,
  shortTime, snapUp, withRange, type Edge, type PreviewMark, type Range
} from '../client/timebox-edit'
import { blockName, blockTitle, calendarRange, calendarTime } from '../client/timebox-format'
import { dayAxis, overlapColumns, placeBlocks } from '../client/timebox-live'
import { ItemMeta } from './TimeboxMenu'

/** The dashed block for an item being added at a set time. */
export type Ghost = { start: number; minutes: number; title: string }

type Props = {
  plan: DayPlan
  /** The clock on today's axis; null on other days. */
  minute: number | null
  at: number
  now?: TimeboxNow
  /** A day before today: all of it is past, so overlapping is allowed everywhere. */
  pastDay?: boolean
  /** False on a day not planned yet: only the user's own items resize (the host keeps lunch for planning). */
  planned?: boolean
  /** Accessible name of the axis: 11 月 10 日的行程. */
  label?: string
  /** Any day with no preview open: click-create, dragged edges and block cards. */
  editable: boolean
  /** Draws this proposal's marks (screen 9); nothing on the axis takes input. */
  preview: ReplanProposal | null
  ghost: Ghost | null
  onCreate: (start: number, minutes: number, dragged: boolean) => void
  onGhostLength: (minutes: number) => void
  /** Resolves once the host answered (applied, previewed or refused). */
  onResize: (block: DayBlock, range: Range, scope?: RepeatScope) => Promise<unknown>
  onRemove: (block: DayBlock, scope?: RepeatScope) => Promise<unknown>
  /** Footer line while an edge is dragged over other blocks. */
  onHint: (text: string | null) => void
  onLayoutChange?: () => void
}

type Adjust = { blockId: string; edge: Edge; origin: Range; range: Range; pointerId: number | null; startY: number }
type Ask = { kind: 'resize'; block: DayBlock; origin: Range; range: Range } | { kind: 'remove'; block: DayBlock }
type Create = { start: number; end: number; startY: number; pointerId: number; dragged: boolean }
type GhostDrag = { minutes: number; pointerId: number }

const POPOVER_ROOM = 230
/** Pointer capture keeps a drag alive outside its element; a pointer the browser no longer tracks only loses that. */
const capture = (element: Element | null | undefined, pointerId: number) => { try { element?.setPointerCapture?.(pointerId) } catch { /* not an active pointer */ } }
const release = (element: Element | null | undefined, pointerId: number) => { try { element?.releasePointerCapture?.(pointerId) } catch { /* already released */ } }
const sameRange = (a: Range, b: Range) => a.start === b.start && a.end === b.end
const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end

/**
 * The overlay day panel's calendar (screens 9–10): the shared DayAxis over the whole day (0:00–24:00) plus the user's direct edits.
 * - Click empty time on any day, past included: a 60-minute ghost on the 15-minute grid opens the composer; press-and-drag sets its length.
 * - Drag a block edge: the user's own items on any day, past included (not finished ones); focus, fragment and break blocks while upcoming or
 *   current on a planned day; never meetings.
 *   5-minute steps, at least 10 minutes, only a live time label moves; Esc cancels. Keyboard: focus an edge, ↑/↓ by 5 minutes, Enter sends, Esc cancels.
 * - A series occurrence asks 只有這次 / 這次和之後 / 全部 first. Clicking an own block opens its card.
 * - Blocks that overlap (past items may) sit side by side.
 */
export function TimeboxEditAxis({ plan, minute, at, now, pastDay = false, planned = true, label, editable, preview, ghost, onCreate, onGhostLength, onResize, onRemove, onHint, onLayoutChange }: Props) {
  useUiLocale()
  const axisRef = useRef<HTMLDivElement>(null)
  const [adjust, setAdjustState] = useState<Adjust | null>(null)
  const adjustRef = useRef<Adjust | null>(null)
  const setAdjust = (next: Adjust | null) => { adjustRef.current = next; setAdjustState(next) }
  const [pending, setPending] = useState<{ blockId: string; range: Range } | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [card, setCard] = useState<string | null>(null)
  const [create, setCreateState] = useState<Create | null>(null)
  const createRef = useRef<Create | null>(null)
  const setCreate = (next: Create | null) => { createRef.current = next; setCreateState(next) }
  const [ghostDrag, setGhostDragState] = useState<GhostDrag | null>(null)
  const ghostDragRef = useRef<GhostDrag | null>(null)
  const setGhostDrag = (next: GhostDrag | null) => { ghostDragRef.current = next; setGhostDragState(next) }
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const ghostEl = useRef<HTMLDivElement>(null)

  const axis = dayAxis(plan, true, 'day')
  const nowMinute = minute ?? Number.POSITIVE_INFINITY
  /** Time that is over: a past day, or before now today. Past items are recorded as-is and may overlap. */
  const isPast = (range: Range) => pastDay || (minute !== null && range.end <= minute)

  // Leaving edit mode (a preview, another day) drops anything half done.
  useEffect(() => {
    if (editable) return
    setAdjust(null); setPending(null); setAsk(null); setCard(null); setCreate(null); setGhostDrag(null)
  }, [editable])
  useLayoutEffect(() => { onLayoutChange?.() }, [ask, card, onLayoutChange])

  // Esc while an edge moves cancels it before the panel sees the key.
  const adjusting = adjust !== null
  useEffect(() => {
    if (!adjusting) return
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation()
      setAdjust(null)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [adjusting])

  // A dragged edge over other blocks says what 放開 will do.
  const hintKey = adjust ? `${adjust.blockId}:${adjust.range.start}:${adjust.range.end}` : ''
  useEffect(() => {
    const current = adjustRef.current
    if (!current || isPast(current.range)) { onHint(null); return }
    const hits = overlapping(plan, current.range, current.blockId)
    const fixed = hits.find(block => block.fixed || block.kind === 'meeting')
    onHint(fixed ? msg`會撞到${blockName(fixed)}` : hits.length ? msg`放開後會推到${hits.map(blockName).join('、')}，會先開預覽` : null)
  }, [hintKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onHint(null), []) // eslint-disable-line react-hooks/exhaustive-deps

  /** Minutes per pixel; jsdom (no layout) reads one minute per pixel, as the axis draws. */
  const scale = () => {
    const rect = axisRef.current?.getBoundingClientRect()
    return rect && rect.height > 0 ? (axis.end - axis.start) / rect.height : 1
  }
  const minuteAt = (clientY: number) => axis.start + (clientY - (axisRef.current?.getBoundingClientRect().top ?? 0)) * scale()
  /** The user's own items reach anywhere in the day; other blocks not before now. */
  const bounds = (block: DayBlock): Range => block.own || nowMinute === Number.POSITIVE_INFINITY ? { start: axis.start, end: axis.end }
    : { start: Math.max(axis.start, snapUp(nowMinute, RESIZE_STEP)), end: axis.end }
  /** The current block cannot end before now. */
  const clampRange = (block: DayBlock, range: Range): Range =>
    block.status === 'current' ? { start: range.start, end: Math.max(range.end, Math.min(axis.end, snapUp(nowMinute, RESIZE_STEP))) } : range

  const commit = async (block: DayBlock, range: Range, scope?: RepeatScope) => {
    setAsk(null); setPending({ blockId: block.id, range })
    await onResize(block, range, scope)
    if (mounted.current) setPending(null)
  }
  const finish = (block: DayBlock, current: Adjust) => {
    setAdjust(null)
    if (sameRange(current.range, current.origin)) return
    if (block.seriesId) {
      setPending({ blockId: block.id, range: current.range })
      setAsk({ kind: 'resize', block, origin: current.origin, range: current.range })
      return
    }
    void commit(block, current.range)
  }

  const handle = (block: DayBlock, edge: Edge) => {
    const value = edge === 'start' ? block.start : block.end
    const pointerDown = (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || pending || ask) return
      event.preventDefault(); event.stopPropagation()
      capture(event.currentTarget, event.pointerId)
      setCard(null)
      const origin = { start: block.start, end: block.end }
      setAdjust({ blockId: block.id, edge, origin, range: origin, pointerId: event.pointerId, startY: event.clientY })
    }
    const pointerMove = (event: ReactPointerEvent<HTMLElement>) => {
      const current = adjustRef.current
      if (!current || current.pointerId !== event.pointerId) return
      const delta = (event.clientY - current.startY) * scale()
      setAdjust({ ...current, range: clampRange(block, resizeRange(current.origin, current.edge, delta, bounds(block))) })
    }
    const pointerUp = (event: ReactPointerEvent<HTMLElement>) => {
      const current = adjustRef.current
      if (!current || current.pointerId !== event.pointerId) return
      release(event.currentTarget, event.pointerId)
      finish(block, current)
    }
    const pointerCancel = (event: ReactPointerEvent<HTMLElement>) => { if (adjustRef.current?.pointerId === event.pointerId) setAdjust(null) }
    const keyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
      const current = adjustRef.current?.blockId === block.id && adjustRef.current.edge === edge ? adjustRef.current : null
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        if (pending || ask) return
        const origin = current?.origin ?? { start: block.start, end: block.end }
        const base = current?.range ?? origin
        const delta = (edge === 'end' ? base.end - origin.end : base.start - origin.start) + (event.key === 'ArrowDown' ? RESIZE_STEP : -RESIZE_STEP)
        setAdjust({ blockId: block.id, edge, origin, range: clampRange(block, resizeRange(origin, edge, delta, bounds(block))), pointerId: null, startY: 0 })
      } else if (event.key === 'Enter' && current) {
        event.preventDefault()
        finish(block, current)
      }
    }
    const label = msg`${edge === 'start' ? uiText('開始') : uiText('結束')}時間：${blockTitle(block)}`
    const moving = adjustRef.current?.blockId === block.id && adjustRef.current.edge === edge
    return <span key={edge} className="tbh-resize" data-edge={edge} data-active={moving || undefined} role="separator" aria-orientation="horizontal" tabIndex={0}
      aria-label={label} title={msg`${label}。拖動，或用上下鍵每次 5 分，Enter 送出`}
      aria-valuemin={axis.start} aria-valuemax={axis.end} aria-valuenow={value} aria-valuetext={calendarTime(value)}
      onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerCancel}
      onKeyDown={keyDown} onBlur={() => { if (adjustRef.current?.pointerId === null) setAdjust(null) }}
      onClick={event => event.stopPropagation()}/>
  }

  // ─── Click-create on empty time ───
  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!editable || event.button !== 0 || adjustRef.current || pending || ask || card) return
    if ((event.target as Element).closest('.tb-block:not([data-kind="free"]), .tbh-pop, .tbh-ghost, .tbh-live')) return
    const start = createSlot(Math.max(axis.start, minuteAt(event.clientY)), axis.end)
    if (start === null) return
    capture(event.currentTarget, event.pointerId)
    setCreate({ start, end: Math.min(axis.end, start + CREATE_MINUTES), startY: event.clientY, pointerId: event.pointerId, dragged: false })
  }
  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = createRef.current
    if (current && current.pointerId === event.pointerId) {
      if (!current.dragged && Math.abs(event.clientY - current.startY) < 4) return
      setCreate({ ...current, dragged: true, end: Math.min(axis.end, current.start + dragLength(current.start, minuteAt(event.clientY))) })
      return
    }
    const drag = ghostDragRef.current
    if (drag && ghost && drag.pointerId === event.pointerId) setGhostDrag({ ...drag, minutes: dragLength(ghost.start, minuteAt(event.clientY)) })
  }
  const pointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = createRef.current
    if (current && current.pointerId === event.pointerId) {
      setCreate(null)
      // Near midnight the ghost is cut at the end of the day: its length counts as set.
      const minutes = current.end - current.start
      onCreate(current.start, minutes, current.dragged || minutes !== CREATE_MINUTES)
      return
    }
    const drag = ghostDragRef.current
    if (drag && drag.pointerId === event.pointerId) { setGhostDrag(null); onGhostLength(drag.minutes) }
  }
  const pointerCancel = () => { setCreate(null); setGhostDrag(null) }

  // ─── What the axis draws ───
  const active = adjust ?? (pending ? { blockId: pending.blockId, range: pending.range, edge: 'end' as Edge } : null)
  const shown = active ? withRange(plan, active.blockId, active.range) : plan
  const shownGhost: Ghost | null = create ? { start: create.start, minutes: create.end - create.start, title: ghost?.title ?? '' }
    : ghost && editable ? { ...ghost, minutes: ghostDrag?.minutes ?? ghost.minutes } : null
  const ghostRange = shownGhost ? { start: shownGhost.start, end: shownGhost.start + shownGhost.minutes } : null
  const marks = preview ? previewMarks(preview) : null
  // Columns come from the day as it stands, so a block being dragged over others does not reshuffle them.
  const columns = overlapColumns(placeBlocks(plan, minute))
  // The composer opening above pushes the calendar down: keep the ghost the user placed in view.
  const ghostKey = shownGhost && !create ? `${shownGhost.start}:${shownGhost.minutes}` : ''
  useLayoutEffect(() => { if (ghostKey) ghostEl.current?.scrollIntoView?.({ block: 'nearest' }) }, [ghostKey])

  const baseDecoration = (block: DayBlock): AxisDecoration | undefined => {
    if (preview && marks) return previewDecoration(block, marks.get(block.id), block.kind === 'fragment' ? arrivedIn(block, preview) : 0)
    if (block.kind === 'free') return ghostRange && overlaps(ghostRange, block) ? { mark: 'hidden' } : undefined
    const moving = active?.blockId === block.id
    const dim = !moving && active !== null && overlaps(active.range, block)
    const badge = block.seriesId ? <Repeat size={12} role="img" aria-label={uiText("重複")}/> : undefined
    if (!editable) return badge ? { badge } : undefined
    const resizable = canResize(block) && (planned || block.own === true)
    const extra = <>
      {block.own && <Pressable type="button" className="tbh-block-hit" data-block={block.id} aria-label={`${blockTitle(block)}，${calendarRange(block.start, block.end)}`}
        aria-haspopup="dialog" aria-expanded={card === block.id} onClick={() => setCard(open => open === block.id ? null : block.id)}/>}
      {resizable && canMoveStart(block) && handle(block, 'start')}
      {resizable && handle(block, 'end')}
    </>
    return { mark: moving ? 'resizing' : dim ? 'dim' : undefined, badge, extra }
  }
  const decorate = (block: DayBlock): AxisDecoration | undefined => {
    const decoration = baseDecoration(block)
    const column = columns.get(block.id)
    return column ? { ...decoration, columns: column } : decoration
  }

  const axisHeight = axis.end - axis.start
  const below = (end: number) => end - axis.start + 8
  const place = (start: number, end: number) => below(end) + POPOVER_ROOM > axisHeight && start - axis.start > POPOVER_ROOM
    ? { top: start - axis.start - 8, above: true } : { top: below(end), above: false }
  const cardBlock = card ? plan.blocks.find(block => block.id === card && block.own) ?? null : null
  const refocusHit = (blockId: string) => queueMicrotask(() => {
    const hit = [...axisRef.current?.querySelectorAll<HTMLButtonElement>('.tbh-block-hit') ?? []].find(button => button.dataset.block === blockId)
    hit?.focus({ preventScroll: true })
  })
  const remove = async (block: DayBlock, scope?: RepeatScope) => { setAsk(null); setCard(null); await onRemove(block, scope) }

  return <div className="tbh-axis-edit" data-editable={editable || undefined} data-creating={create ? true : undefined}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerCancel}>
    <DayAxis ref={axisRef} plan={shown} minute={minute} at={at} now={now} variant="calendar" range="day" label={label} decorate={decorate}>
      {shownGhost && <div ref={ghostEl} className="tb-block tbh-ghost" data-tall aria-hidden="true"
        style={{ top: shownGhost.start - axis.start + 1, height: Math.max(20, shownGhost.minutes - 2) }}>
        <span className="tb-block-title">{shownGhost.title || uiText('新的時間盒')}</span>
        <span className="tb-block-detail">{calendarRange(shownGhost.start, shownGhost.start + shownGhost.minutes)} · {shownGhost.minutes} {uiText("分")}</span>
        {!create && <span className="tbh-resize" data-edge="end" onPointerDown={event => {
          if (event.button !== 0) return
          event.preventDefault(); event.stopPropagation()
          capture(event.currentTarget.closest('.tbh-axis-edit'), event.pointerId)
          setGhostDrag({ minutes: shownGhost.minutes, pointerId: event.pointerId })
        }}/>}
      </div>}
      {active && <span className="tbh-live" role="status" style={{ top: (active.edge === 'start' ? active.range.start : active.range.end) - axis.start + (active.edge === 'start' ? -32 : 6) }}>
        {calendarRange(active.range.start, active.range.end)} · {active.range.end - active.range.start} {uiText("分")}
      </span>}
      {cardBlock && !ask && <BlockCard block={cardBlock} {...place(cardBlock.start, cardBlock.end)}
        onClose={refocus => { setCard(null); if (refocus) refocusHit(cardBlock.id) }}
        onDelete={() => { if (cardBlock.seriesId) { setCard(null); setAsk({ kind: 'remove', block: cardBlock }) } else void remove(cardBlock) }}/>}
      {ask && <ScopeQuestion kind={ask.kind} detail={ask.kind === 'resize' ? msg`${ask.origin.end - ask.origin.start} 分 → ${ask.range.end - ask.range.start} 分` : null}
        {...(ask.kind === 'resize' ? place(ask.range.start, ask.range.end) : place(ask.block.start, ask.block.end))}
        onAnswer={scope => { if (ask.kind === 'resize') void commit(ask.block, ask.range, scope); else void remove(ask.block, scope) }}
        onCancel={() => { setAsk(null); setPending(null) }}/>}
    </DayAxis>
  </div>
}

/** Screen 9 marks: new (dashed accent, ⊕, why), inserted rest (sage strip), moved (↶ 原 3:10), arrived fragments (+N). */
function previewDecoration(block: DayBlock, mark: PreviewMark | undefined, arrived: number): AxisDecoration | undefined {
  if (mark?.kind === 'added') return { mark: 'added', badge: <CirclePlus size={16} strokeWidth={2.2} role="img" aria-label={uiText("新增")}/>, meta: <ItemMeta block={block}/>, note: mark.note }
  if (mark?.kind === 'rest') return { mark: 'rest', title: msg`休息 ${block.end - block.start} 分`, time: '', note: mark.note, minHeight: 12, badge: <Plus size={12} strokeWidth={2.4} role="img" aria-label={uiText("新增")}/> }
  if (mark?.kind === 'moved' && mark.from !== null) {
    return { mark: 'moved', note: mark.note, badge: <span className="tbh-moved-from" title={msg`原本 ${calendarTime(mark.from)}`}><Undo2 size={13} aria-hidden="true"/>{uiText("原")} {shortTime(mark.from)}</span> }
  }
  if (mark?.kind === 'changed') return { mark: 'changed', note: mark.note }
  if (arrived > 0) return { badge: <span className="tbh-arrived" title={msg`剛進來 ${arrived} 件`}>+{arrived}</span> }
  return undefined
}

/** Closes on Esc and on a pointer down outside `root`. */
function useDismiss(root: RefObject<HTMLElement | null>, onDismiss: (refocus: boolean) => void) {
  const dismiss = useRef(onDismiss); dismiss.current = onDismiss
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) dismiss.current(false) }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [root])
  return (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
    event.preventDefault(); event.stopPropagation()
    dismiss.current(true)
  }
}

/** An own block's card: title, time, repeat, priority and deadline, 刪除 (not on a finished one). */
function BlockCard({ block, top, above, onClose, onDelete }: { block: DayBlock; top: number; above: boolean; onClose: (refocus: boolean) => void; onDelete: () => void }) {
  useUiLocale()
  const root = useRef<HTMLDivElement>(null)
  const keyDown = useDismiss(root, onClose)
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>('.tbh-pop-close')?.focus({ preventScroll: true })
    root.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  const title = blockTitle(block)
  return <Dialog ref={root} className="tbh-pop tbh-block-card" aria-label={title} data-above={above || undefined} style={{ top }} onKeyDown={keyDown}>
    <div className="tbh-pop-head">
      <strong>{title}</strong>
      <Pressable type="button" className="tbh-pop-close" aria-label={uiText("關閉")} title={uiText("關閉")} onClick={() => onClose(true)}><X size={16} aria-hidden="true"/></Pressable>
    </div>
    <span className="tbh-pop-line">{calendarRange(block.start, block.end)} · {block.end - block.start} {uiText("分")}</span>
    {block.repeat && <span className="tbh-pop-line"><Repeat size={14} aria-hidden="true"/>{repeatSentence(block.repeat)}</span>}
    <ItemMeta block={block}/>
    {block.status !== 'done' && <div className="tbh-pop-actions">
      <Pressable type="button" className="tbh-danger-action" onClick={onDelete}><Trash2 size={16} aria-hidden="true"/>{uiText("刪除")}</Pressable>
    </div>}
  </Dialog>
}

const SCOPES: Array<[RepeatScope, string]> = [['one', '只有這次'], ['following', '這次和之後'], ['all', '全部']]

/** 只有這次 / 這次和之後 / 全部 before a series occurrence is resized or removed. `top` places it on the axis; without it the host's styles do. */
export function ScopeQuestion({ kind, detail, top, above = false, onAnswer, onCancel }: {
  kind: 'resize' | 'remove'; detail: string | null; top?: number; above?: boolean; onAnswer: (scope: RepeatScope) => void; onCancel: () => void
}) {
  useUiLocale()
  const root = useRef<HTMLDivElement>(null)
  const dismiss = useDismiss(root, () => onCancel())
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>('.tbh-scope-option')?.focus({ preventScroll: true })
    root.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  const keyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const options = [...root.current?.querySelectorAll<HTMLElement>('.tbh-scope-option') ?? []]
    const index = options.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus()
      return
    }
    dismiss(event)
  }
  const question = kind === 'resize' ? uiText('重複的時間盒，要改哪幾次？') : uiText('重複的時間盒，要刪除哪幾次？')
  return <Dialog ref={root} className="tbh-pop tbh-scope" aria-label={kind === 'resize' ? uiText('要改哪幾次') : uiText('要刪除哪幾次')} data-above={above || undefined} style={{ top }} onKeyDown={keyDown}>
    <strong>{question}</strong>
    {detail && <span className="tbh-pop-sub">{detail}</span>}
    {SCOPES.map(([scope, label]) => <Pressable key={scope} type="button" className="tbh-scope-option" onClick={() => onAnswer(scope)}>{uiText(label)}</Pressable>)}
    <div className="tbh-pop-actions"><Pressable type="button" className="tbh-text-action" onClick={onCancel}>{uiText("取消")}</Pressable></div>
  </Dialog>
}
