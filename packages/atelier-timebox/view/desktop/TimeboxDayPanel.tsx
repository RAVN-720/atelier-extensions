import { Pressable } from '../../../../view-ui/Controls'
import { Dialog } from '../../../../view-ui/Overlay'
import { List, ListItem, PageHeader } from '../../../../view-ui/Layout'
import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowRight, CalendarCog, ListChecks, ChevronLeft, ChevronRight, CirclePlus, Minus, Plus, RefreshCw, Repeat, Trash2, TriangleAlert, Undo2, X } from 'lucide-react'
import type { DayBlock, DayPlan, DayView, NewItem, RepeatScope, TimeboxNow, UnplacedItem } from '../../src/shared/contracts/timebox'
import type { WorkspaceClient } from '../client/transport'
import { previewCounts, previewOut, previewPlan, repeatLabel, type ItemFields, type Range } from '../client/timebox-edit'
import { blockTitle, clock, dayOfMonth, fragmentCountLabel, longDate, minuteOfDay, shiftDate, weekday } from '../client/timebox-format'
import { useTimeboxDay, useTimeboxDayView, type ReplanFlow, type TimeboxCommands } from '../client/useTimebox'
import { useItemDraft, useTimeboxEdit, type EditPreview, type TimeboxEdit } from '../client/useTimeboxEdit'
import { TimeboxPlanning } from '../screens/TimeboxPlanning'
import { TimeboxReplan } from '../screens/TimeboxReplan'
import { TimeboxReport } from '../screens/TimeboxReport'
import { LoadingSkeleton } from '../controls/LoadingSkeleton'
import { TimeboxCalendars } from './TimeboxCalendars'
import { TimeboxScheduleRules } from './TimeboxScheduleRules'
import { TimeboxComposer } from './TimeboxComposer'
import { ScopeQuestion, TimeboxEditAxis, type Ghost } from './TimeboxEditAxis'
import { RoutineNowCard, routineInProgress, useRoutineToday, type OpenRoutineEvent } from '../screens/TimeboxRoutines'

type Props = {
  client: WorkspaceClient
  now: TimeboxNow | undefined
  /** Host clock, epoch ms. */
  at: number
  today: string
  commands: TimeboxCommands
  flow: ReplanFlow
  onClose: () => void
  onOpenRoutine?: (event: OpenRoutineEvent) => void
  onOpenCalendarAuth?: (url: string) => void
  onLayoutChange?: () => void
}

type SideView = 'calendars' | 'rules'
const SIDE_LABEL: Record<SideView, string> = { calendars: '日曆來源', rules: '排程規則' }

const LEGEND = [{ kind: 'current', label: '現在' }, { kind: 'focus', label: '專注' }, { kind: 'fragment', label: '零碎' }, { kind: 'meeting', label: '會議' }, { kind: 'done', label: '完成' }]

/** Screen 7: a day's calendar in a Google Calendar day view (0:00–24:00), anchored under the badge.
 * Nonmodal: the desktop stays usable; the same button or the close control closes it.
 * From here the user reaches the report flow, and planning when today has no plan.
 * Every day, past or future, is where they add and edit (screens 8–11); a day not planned yet shows its projection
 * with the items that have no time listed under the header. */
export const TimeboxDayPanel = forwardRef<HTMLElement, Props>(function TimeboxDayPanel({ client, now, at, today, commands, flow, onClose, onOpenRoutine, onOpenCalendarAuth, onLayoutChange }, ref) {
  const [offset, setOffset] = useState(0)
  const isToday = offset === 0
  const date = isToday ? today : shiftDate(today, offset)
  const pastDay = date < today
  /** The host's default is today: edits for today leave `date` out. */
  const dateArg = isToday ? undefined : date
  const { view: read, error } = useTimeboxDayView(client, date)
  const { plan: todayPlan } = useTimeboxDay(client, today)
  // Today's plan is read already (the badge's read): it shows at once while the day view loads, and stands in if the host has no day view.
  const view: DayView | undefined = useMemo(() => read ?? (isToday && todayPlan ? { date: today, planned: true, plan: todayPlan, unplaced: [] } : undefined),
    [read, isToday, todayPlan, today])
  const dayPlan = view?.planned ? view.plan : undefined
  const [element, setElement] = useState<HTMLElement | null>(null)
  const own = useCallback((node: HTMLElement | null) => {
    setElement(node)
    if (typeof ref === 'function') ref(node)
    else if (ref) ref.current = node
  }, [ref])
  const edit = useTimeboxEdit(commands, dayPlan)
  const draft = useItemDraft(client)
  const [composing, setComposing] = useState(false)
  const [focusToken, setFocusToken] = useState(0)
  const [hint, setHint] = useState<string | null>(null)
  /** The 日曆 view (screen 12) or the 排程規則 view in place of the day; the back arrow returns. */
  const [side, setSide] = useState<SideView | null>(null)
  const sideButtons = { calendars: useRef<HTMLButtonElement>(null), rules: useRef<HTMLButtonElement>(null) }
  const plus = useRef<HTMLButtonElement>(null)
  const minute = minuteOfDay(at)
  const preview = edit.preview
  const routineDays = useRoutineToday(onOpenRoutine ? client : null)
  const inProgress = isToday && !preview ? routineDays.filter(day => routineInProgress(day, view?.plan.blocks)) : []

  const canEdit = !preview
  const openComposer = useCallback((seed?: Partial<ItemFields>) => { draft.reset(seed); setComposing(true) }, [draft.reset]) // eslint-disable-line react-hooks/exhaustive-deps
  const closeComposer = useCallback((refocus: boolean) => {
    setComposing(false); draft.reset()
    if (refocus) queueMicrotask(() => plus.current?.focus({ preventScroll: true }))
  }, [draft.reset]) // eslint-disable-line react-hooks/exhaustive-deps
  const openRoutine = (routineId: string, on: string) => {
    if (composing) closeComposer(false)
    onOpenRoutine?.({ routineId, date: on, today: on === today, at })
  }
  // The composer belongs to the day shown; another day or a preview closes it.
  useEffect(() => { if (composing && !canEdit) closeComposer(false) }, [canEdit]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (composing) closeComposer(false) }, [date]) // eslint-disable-line react-hooks/exhaustive-deps
  const unplaced = view && !view.planned && !preview ? view.unplaced : []
  useLayoutEffect(() => { onLayoutChange?.() }, [composing, side, preview?.proposal.id, edit.note, hint, unplaced.length, date, inProgress.length, onLayoutChange])

  const submitItem = async (item: NewItem) => {
    const outcome = await edit.submit({ kind: 'add', item, ...(dateArg ? { date: dateArg } : {}) })
    if (!outcome.ok) return outcome
    closeComposer(outcome.kind !== 'proposal')
    return { ok: true as const }
  }
  const create = (start: number, minutes: number, dragged: boolean) => {
    if (composing) { draft.set('fixedStart', start); if (dragged) draft.set('estimateMinutes', minutes) }
    else openComposer({ fixedStart: start, ...(dragged ? { estimateMinutes: minutes } : {}) })
    setFocusToken(token => token + 1)
  }
  const resize = async (block: DayBlock, range: Range, scope?: RepeatScope) => {
    const outcome = await edit.submit({ kind: 'resize', blockId: block.id, start: range.start, end: range.end, ...(dateArg ? { date: dateArg } : {}), ...(scope ? { scope } : {}) })
    if (!outcome.ok && outcome.error) edit.showNote(outcome.error, 'error')
  }
  const remove = (block: DayBlock, scope?: RepeatScope) => edit.remove(block.id, scope, blockTitle(block), dateArg)
  const removeUnplaced = (item: UnplacedItem, scope?: RepeatScope) => edit.remove(item.id, scope, item.title, dateArg)

  const openSide = (next: SideView) => { if (preview) return; if (composing) closeComposer(false); setSide(next) }
  // The report flow from the badge takes the panel.
  useEffect(() => { if (flow.view !== 'main') setSide(null) }, [flow.view])
  const closeSide = () => {
    const button = side && sideButtons[side]
    setSide(null); queueMicrotask(() => button?.current?.focus({ preventScroll: true }))
  }

  // Esc: a side view goes back, a preview is cancelled and the composer closes before the panel does.
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    if (side) { event.preventDefault(); closeSide() }
    else if (preview) { event.preventDefault(); void edit.discard() }
    else if (composing) { event.preventDefault(); closeComposer(true) }
    else if (flow.view !== 'main') { event.preventDefault(); flow.close() }
    else { event.preventDefault(); onClose() }
  }

  const close = <Pressable type="button" className="tbh-panel-icon" aria-label="關閉行事曆" title="關閉行事曆" onClick={onClose}><X size={18} aria-hidden="true"/></Pressable>
  const label = `${longDate(date)}的行事曆`
  const sideButton = (view: SideView) => <Pressable ref={sideButtons[view]} type="button" className="tbh-panel-icon"
    aria-label={SIDE_LABEL[view]} title={SIDE_LABEL[view]} aria-disabled={Boolean(preview) || undefined} onClick={() => openSide(view)}>
    {view === 'calendars' ? <CalendarCog size={18} aria-hidden="true"/> : <ListChecks size={18} aria-hidden="true"/>}</Pressable>
  const sideButtonsShown = <>{sideButton('rules')}{sideButton('calendars')}</>

  let body: ReactNode
  if (flow.view === 'replan' && flow.proposal) body = <TimeboxReplan client={client} proposal={flow.proposal} plan={todayPlan ?? null} at={at} commands={commands} flow={flow} headerEnd={close}/>
  else if (flow.view === 'report' && todayPlan) body = <TimeboxReport client={client} plan={todayPlan} now={now} at={at} commands={commands} flow={flow} onBack={flow.close} headerEnd={close}/>
  else if (side === 'calendars') body = <TimeboxCalendars client={client} onBack={closeSide} headerEnd={close} onOpenAuth={onOpenCalendarAuth}/>
  else if (side === 'rules') body = <TimeboxScheduleRules client={client} portal={element} onBack={closeSide} headerEnd={close}/>
  // Planning reads the meetings and follows the rules: its header reaches both views.
  else if (isToday && todayPlan === null) body = <TimeboxPlanning client={client} date={today} commands={commands} at={at} headerEnd={<span className="tbh-head-actions">{sideButtonsShown}{close}</span>} portalContainer={element ?? undefined}/>
  else body = null

  // The pinned time as a dashed block, past time included.
  const typed = draft.text.trim()
  const pinned = draft.fields.fixedStart
  const ghost: Ghost | null = composing && pinned !== null
    ? { start: pinned, minutes: draft.fields.estimateMinutes, title: typed && draft.guessedTitle ? draft.guessedTitle : typed } : null
  const shownPlan = !view ? undefined : !preview ? view.plan : dayPlan ? previewPlan(dayPlan, preview.proposal) : preview.proposal.preview ?? view.plan

  return <Dialog as="section" ref={own} className="tbh-panel" aria-label={side ? SIDE_LABEL[side] : body ? '今天的時間' : preview ? `${label}，預覽` : label} onKeyDown={keyDown}>
    {body ? <div className="tbh-panel-screen">{body}</div> : <>
      <PageHeader className="tbh-panel-head">
        <Pressable type="button" className="tbh-day" data-today={isToday || undefined} aria-label={isToday ? '今天' : '回到今天'} title={isToday ? undefined : '回到今天'} onClick={() => setOffset(0)} disabled={isToday}>
          <span>{weekday(date)}</span><b>{dayOfMonth(date)}</b>
        </Pressable>
        <div className="tbh-day-text">
          <strong>{longDate(date)}</strong>
          {preview ? <span className="tbh-preview-sub">預覽 · 還沒套用</span>
            : isToday ? <span>現在 {clock(minute)}{now?.next ? ` · 接下來 ${clock(now.next.start)} ${now.next.kind === 'fragment' ? fragmentCountLabel(now.next.fragmentIds.length) : blockTitle(now.next)}` : ''}</span>
              : view && !view.planned && <span>{pastDay ? '沒有排計畫' : '還沒排計畫'}</span>}
        </div>
        <div className="tbh-head-actions">
          <Pressable ref={plus} type="button" className="tbh-panel-plus" aria-label="新增一件事" title="新增一件事" aria-pressed={composing}
            aria-disabled={Boolean(preview) || undefined} onClick={() => { if (preview) return; if (composing) closeComposer(true); else openComposer() }}><Plus size={18} strokeWidth={2.4} aria-hidden="true"/></Pressable>
          {sideButtonsShown}
          <Pressable type="button" className="tbh-panel-icon" aria-label="前一天" title="前一天" aria-disabled={Boolean(preview) || undefined} onClick={() => { if (!preview) setOffset(value => value - 1) }}><ChevronLeft size={18} aria-hidden="true"/></Pressable>
          <Pressable type="button" className="tbh-panel-icon" aria-label="後一天" title="後一天" aria-disabled={Boolean(preview) || undefined} onClick={() => { if (!preview) setOffset(value => value + 1) }}><ChevronRight size={18} aria-hidden="true"/></Pressable>
          {close}
        </div>
      </PageHeader>
      {composing && canEdit && <TimeboxComposer draft={draft} date={date} today={isToday} past={pastDay} minute={isToday ? minute : view?.plan.workStart ?? 9 * 60}
        onSubmit={submitItem} onClose={() => closeComposer(true)} onLayoutChange={onLayoutChange} portalContainer={element ?? undefined} focusToken={focusToken}/>}
      {inProgress.map(day => <div key={day.routine.id} className="tbh-routine-now"><RoutineNowCard day={day} onOpen={entry => openRoutine(entry.routine.id, entry.run.date)}/></div>)}
      {unplaced.length > 0 && <Unplaced items={unplaced} onRemove={removeUnplaced}/>}
      {preview && <PreviewNotes preview={preview} error={edit.previewError}/>}
      <Calendar date={date} today={isToday} pastDay={pastDay} planned={Boolean(preview) || view?.planned !== false} plan={shownPlan} error={error} now={now} at={at}
        editable={canEdit} preview={preview} ghost={ghost} onCreate={create} onGhostLength={minutes => draft.set('estimateMinutes', minutes)}
        onResize={resize} onRemove={remove} onHint={setHint} onLayoutChange={onLayoutChange} onOpenRoutine={onOpenRoutine ? block => { if (block.routineId) openRoutine(block.routineId, date) } : undefined}/>
      {preview && <PreviewTomorrow preview={preview} plan={dayPlan}/>}
      <footer className="tbh-panel-foot">
        {preview ? <PreviewFooter preview={preview} plan={dayPlan} edit={edit}/> : <>
          {edit.note ? <p className="tbh-foot-note" role={edit.note.tone === 'error' ? 'alert' : 'status'} data-tone={edit.note.tone}>{edit.note.text}</p>
            : hint ? <p className="tbh-foot-note">{hint}</p>
              : <div className="tbh-legend">{LEGEND.map(item => <span key={item.kind}><i data-kind={item.kind} aria-hidden="true"/>{item.label}</span>)}</div>}
          {isToday && todayPlan && <Pressable type="button" className="tbh-panel-report" onClick={flow.openReport}>回報延誤</Pressable>}
        </>}
      </footer>
    </>}
  </Dialog>
})

/** 「排計畫時放進去」: items saved for a day not planned yet that have no set time; planning places them. Shown directly, each with 刪除. */
function Unplaced({ items, onRemove }: { items: UnplacedItem[]; onRemove: (item: UnplacedItem, scope?: RepeatScope) => Promise<unknown> }) {
  const [asking, setAsking] = useState<string | null>(null)
  const root = useRef<HTMLElement>(null)
  const refocus = (id: string) => queueMicrotask(() => {
    const button = [...root.current?.querySelectorAll<HTMLButtonElement>('.tbh-unplaced-remove') ?? []].find(entry => entry.dataset.item === id)
    button?.focus({ preventScroll: true })
  })
  return <section ref={root} className="tbh-unplaced" aria-label="排計畫時放進去">
    <span className="tbh-unplaced-label">排計畫時放進去</span>
    <List>
      {items.map(item => <ListItem key={item.id} className="tbh-unplaced-row">
        <strong>{item.title}</strong>
        <span>{item.estimateMinutes} 分</span>
        {item.repeat && <span className="tbh-unplaced-repeat"><Repeat size={12} aria-hidden="true"/>{repeatLabel(item.repeat)}</span>}
        <Pressable type="button" className="tbh-panel-icon tbh-unplaced-remove" data-item={item.id} aria-label={`刪除${item.title}`} title="刪除"
          aria-expanded={item.seriesId ? asking === item.id : undefined} onClick={() => { if (item.seriesId) setAsking(open => open === item.id ? null : item.id); else void onRemove(item) }}>
          <Trash2 size={16} aria-hidden="true"/>
        </Pressable>
        {asking === item.id && <ScopeQuestion kind="remove" detail={null}
          onAnswer={scope => { setAsking(null); void onRemove(item, scope) }} onCancel={() => { setAsking(null); refocus(item.id) }}/>}
      </ListItem>)}
    </List>
  </section>
}

type CalendarProps = {
  date: string; today: boolean; pastDay: boolean; planned: boolean; plan: DayPlan | undefined; error: string; now: TimeboxNow | undefined; at: number
  editable: boolean; preview: EditPreview | null; ghost: Ghost | null
  onCreate: (start: number, minutes: number, dragged: boolean) => void
  onGhostLength: (minutes: number) => void
  onResize: (block: DayBlock, range: Range, scope?: RepeatScope) => Promise<unknown>
  onRemove: (block: DayBlock, scope?: RepeatScope) => Promise<unknown>
  onHint: (text: string | null) => void
  onLayoutChange?: () => void
  onOpenRoutine?: (block: DayBlock) => void
}

function Calendar({ date, today, pastDay, planned, plan, error, now, at, editable, preview, ghost, onCreate, onGhostLength, onResize, onRemove, onHint, onLayoutChange, onOpenRoutine }: CalendarProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const minute = today ? minuteOfDay(at) : null
  // Open like a calendar's day view: on the now line today, at the work start (or an earlier first block) on other days.
  const anchored = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!plan || !scroller.current || anchored.current === date) return
    anchored.current = date
    if (minute !== null) { scroller.current.scrollTop = Math.max(0, minute - 140); return }
    const first = Math.min(plan.workStart, ...plan.blocks.filter(block => block.kind !== 'free').map(block => block.start))
    // The axis sits 12px into the scroller; keep the hour label above the anchor in view.
    scroller.current.scrollTop = Math.max(0, Math.floor(first / 60) * 60 - 4)
  }, [plan, date, minute])
  return <div ref={scroller} className="tbh-panel-scroll" aria-busy={plan === undefined || undefined}>
    {plan ? <TimeboxEditAxis plan={plan} minute={minute} at={at} now={today ? now : undefined} pastDay={pastDay} planned={planned} label={today ? '今天的行程' : `${longDate(date)}的行程`}
      editable={editable} preview={preview?.proposal ?? null} ghost={ghost}
      onCreate={onCreate} onGhostLength={onGhostLength} onResize={onResize} onRemove={onRemove} onHint={onHint} onLayoutChange={onLayoutChange} onOpenRoutine={onOpenRoutine}/>
      : error ? <p className="tb-error" role="alert">讀不到這天的行程：{error}</p>
      : <LoadingSkeleton label="這天的行程"/>}
  </div>
}

/** The rebuilt banner, deadline warnings and a refused rebuild or 套用, above the calendar. */
function PreviewNotes({ preview, error }: { preview: EditPreview; error: string }) {
  const warnings = preview.proposal.warnings ?? []
  if (!preview.rebuiltNote && !warnings.length && !error) return null
  return <div className="tbh-preview-notes">
    {preview.rebuiltNote && <p className="tbh-banner" role="status"><RefreshCw size={16} aria-hidden="true"/>{preview.rebuiltNote}</p>}
    {warnings.map(warning => <p key={warning} className="tbh-banner" data-tone="butter" role="alert"><TriangleAlert size={16} aria-hidden="true"/>{warning}</p>)}
    {error && <p className="tbh-banner" data-tone="error" role="alert">{error}</p>}
  </div>
}

/** 「移到明天」: what this preview moves out of today, with the reason; a cancelled meeting or a lunch with no room is a plain removed row. */
function PreviewTomorrow({ preview, plan }: { preview: EditPreview; plan: DayPlan | null | undefined }) {
  const { moved, removed } = previewOut(preview.proposal, plan)
  if (!moved.length && !removed.length) return null
  const estimate = preview.request.kind === 'add' ? preview.request.item.estimateMinutes : 0
  return <section className="tbh-tomorrow" aria-label={moved.length ? '移到明天' : '今天拿掉'}>
    {moved.length > 0 && <span className="tbh-tomorrow-label">移到明天</span>}
    {moved.map(item => {
      const minutes = item.minutes || estimate
      return <div key={item.key} className="tbh-tomorrow-row">
        <ArrowRight size={14} aria-hidden="true"/>
        <strong>{item.title}</strong>
        {minutes > 0 && <span>{minutes} 分</span>}
        {item.reason && <em>{item.reason}</em>}
      </div>
    })}
    {removed.map(item => <div key={item.key} className="tbh-tomorrow-row" data-removed>
      <Minus size={14} role="img" aria-label="拿掉"/>
      <strong>{item.title}</strong>
      {item.note && <em>{item.note}</em>}
    </div>)}
  </section>
}

/** ⊕ n · ↶ n · → 明天 n, then 取消 / 套用. */
function PreviewFooter({ preview, plan, edit }: { preview: EditPreview; plan: DayPlan | null | undefined; edit: TimeboxEdit }) {
  const counts = previewCounts(preview.proposal, plan)
  const apply = useRef<HTMLButtonElement>(null)
  // The preview replaces the composer the user typed in: 套用 takes the focus.
  useLayoutEffect(() => { apply.current?.focus({ preventScroll: true }) }, [])
  const parts = [counts.added && `新增 ${counts.added}`, counts.moved && `移動 ${counts.moved}`, counts.tomorrow && `移到明天 ${counts.tomorrow}`].filter(Boolean).join('、')
  return <>
    <span className="tbh-preview-counts" role="img" aria-label={parts || '沒有其他變動'}>
      {counts.added > 0 && <span title="新增"><CirclePlus size={14} strokeWidth={2.2} aria-hidden="true"/>{counts.added}</span>}
      {counts.moved > 0 && <span title="移動"><Undo2 size={13} strokeWidth={2.2} aria-hidden="true"/>{counts.moved}</span>}
      {counts.tomorrow > 0 && <span title="移到明天"><ArrowRight size={14} aria-hidden="true"/>明天 {counts.tomorrow}</span>}
    </span>
    <Pressable type="button" className="tbh-panel-report" onClick={() => void edit.discard()}>取消</Pressable>
    <Pressable ref={apply} type="button" className="tbh-panel-apply" aria-disabled={edit.applying || undefined} onClick={() => void edit.apply()}>套用</Pressable>
  </>
}
