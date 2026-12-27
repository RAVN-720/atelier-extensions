import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button, Pressable } from '../../../view-ui/Controls'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { EmptyState, List, ListItem, PageHeader } from '../../../view-ui/Layout'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, BellRing, CircleCheck, Clock, Flag, MessageCircle, MessageCircleQuestion, RotateCcw, RotateCw, Search, type LucideIcon } from 'lucide-react'
import type { MatterDetail, MatterSummary, MatterTimelineEntry, MatterTimelineKind } from '../src/contracts'
import type { ViewBridge, ViewState } from '../../../view-ui/bridge'
import { useViewResource } from '../../../tools/view-reads/resource'
import { useSustainedText } from '../../../view-ui/useSustainedText'
import './matters.css'

const DAY = 24 * 60 * 60_000
const clock = (at: number) => new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
const dayStart = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime() }
/** 今天 16:25 / 明天 09:00 / 昨天 21:10 / 11/24 09:00 */
export function matterTime(at: number, now = Date.now()) {
  const days = Math.round((dayStart(at) - dayStart(now)) / DAY)
  const day = days === 0 ? uiText('今天') : days === 1 ? uiText('明天') : days === -1 ? uiText('昨天') : new Intl.DateTimeFormat(getLocale(), { month: 'numeric', day: 'numeric' }).format(at)
  return `${day} ${clock(at)}`
}

const unread = (matter: MatterSummary) => matter.status === 'active' && matter.unread === true
function rowWhen(matter: MatterSummary) {
  if (matter.status === 'closed') return matter.closedAt ? msg`${matterTime(matter.closedAt)} 結束` : ''
  return matter.nextCheckAt ? msg`下次 ${matterTime(matter.nextCheckAt)}` : ''
}

const UnreadDot = () => { useUiLocale(); return <span className="unread-dot" role="img" aria-label={uiText("未讀")}/> }

export function MattersPanel({ view }: { view: ViewBridge }) {
  const [state, setState] = useState<ViewState | null>(null)
  useEffect(() => view.onState(setState), [view])
  if (!state) return null
  return <Matters view={view} state={state}/>
}

function Matters({ view, state }: { view: ViewBridge; state: ViewState }) {
  useUiLocale()
  const [status, setStatus] = useState<'active' | 'closed'>('active')
  const { active, revision, params } = state
  const selected = params.projectId ?? null
  const listMode = params.mode === 'list'
  const read = useCallback(() => view.call('matter.list', {}) as Promise<MatterSummary[]>, [view])
  const { value: matters, error, refreshAfterWrite } = useViewResource(read, active && listMode, revision, { scope: view, key: 'matter.list' })
  const shownError = useSustainedText(matters ? error : null)
  if (selected) return <MatterView active={active} key={selected} view={view} projectId={selected} revision={revision}
    onSeen={listMode ? refreshAfterWrite : undefined} onBack={() => listMode ? view.emit('select', null) : view.emit('back')}/>
  if (!listMode) return null
  const rows = (matters ?? []).filter(matter => matter.status === status)
  const closedCount = matters?.filter(matter => matter.status === 'closed').length
  return <section className="mobile-stack matters" aria-label={uiText("臨時事項")} aria-busy={!matters && !error}>
    <PageHeader className="matters-head">
      <div className="matters-segment" role="group" aria-label={uiText("臨時事項狀態")} data-part="list-modes">
        <Pressable aria-pressed={status === 'active'} onClick={() => setStatus('active')}>
          {uiText("進行中")} {matters && <span>{matters.length - (closedCount ?? 0)}</span>}
        </Pressable>
        <Pressable aria-pressed={status === 'closed'} onClick={() => setStatus('closed')}>
          {uiText("已結束")} {closedCount != null && <span>{closedCount}</span>}
        </Pressable>
      </div>
    </PageHeader>
    {!matters && error && <p className="mobile-error" role="alert">{uiText("讀不到臨時事項：")}{error}</p>}
    {!matters && !error && <LoadingSkeleton label={uiText("臨時事項")}/>}
    {matters && <>
      {shownError && <p className="mobile-error" role="alert">{uiText("最新狀態讀取失敗，顯示的是上次結果：")}{shownError}</p>}
      {rows.length === 0
        ? <EmptyState className="empty">{status === 'active' ? uiText('目前沒有在追蹤的事情。對話裡遇到要等外部回覆的事，agent 會自動開一個。') : uiText('還沒有結束的臨時事項。')}</EmptyState>
        : <List className="matters-list">{rows.map(matter => {
          const Icon = matter.status === 'closed' ? CircleCheck : Clock
          return <ListItem key={matter.projectId}><Pressable type="button" className="matters-row" data-unread={unread(matter) || undefined} onClick={() => view.emit('select', matter.projectId)}>
            <span className="matters-row-icon" aria-hidden="true"><Icon size={16}/></span>
            <span className="matters-row-text"><strong>{matter.title}</strong>{matter.lastLogLine && <span>{matter.lastLogLine.replace(/^-\s*/, '')}</span>}</span>
            <span className="matters-row-when">{unread(matter) && <UnreadDot/>}{rowWhen(matter)}</span>
          </Pressable></ListItem>
        })}</List>}
    </>}
  </section>
}

const KIND: Record<MatterTimelineKind, { icon: LucideIcon; label: string }> = {
  start: { icon: Flag, get label() { return uiText('開始追蹤') } },
  check: { icon: Search, get label() { return uiText('檢查') } },
  notified: { icon: BellRing, get label() { return uiText('通知你') } },
  fallback: { icon: RotateCcw, get label() { return uiText('自動補排檢查') } },
  'close-asked': { icon: MessageCircleQuestion, get label() { return uiText('詢問結案') } },
  closed: { icon: CircleCheck, get label() { return uiText('結案') } },
  reopened: { icon: RotateCw, get label() { return uiText('重新追蹤') } }
}

/**
 * One matter's timeline. Opening it marks the matter seen once its detail first
 * loads; entries that were unread on arrival keep their dot for this visit.
 */
function MatterView({ active, view, projectId, revision, onBack, onSeen }: {
  active: boolean; view: ViewBridge; projectId: string; revision?: number; onBack: () => void; onSeen?: () => void
}) {
  useUiLocale()
  const read = useCallback(() => view.call('matter.get', { projectId }) as Promise<MatterDetail>, [view, projectId])
  const { value: matter, error } = useViewResource(read, active, revision, { scope: view, key: `matter.get:${projectId}` })
  const ready = useRef<string | null>(null)
  useEffect(() => {
    if (!active || !matter || ready.current === projectId) return
    ready.current = projectId
    view.emit('detailReady', projectId)
  }, [active, matter, view, projectId])
  const arrivedUnread = useRef<Set<string> | null>(null)
  const marking = useRef(false)
  useEffect(() => {
    if (!matter || arrivedUnread.current) return
    arrivedUnread.current = new Set(matter.timeline.filter(entry => entry.unread).map(entryKey))
  }, [matter])
  useEffect(() => {
    if (!active || !matter || marking.current || !matter.timeline.some(entry => entry.unread) && !matter.unread) return
    marking.current = true
    // A failed mark retries on the next read; a confirmed one lets the list drop its dot.
    void view.call('matter.markSeen', { projectId }).then(() => onSeen?.(), () => { marking.current = false })
  }, [active, matter, view, projectId, onSeen])
  const shownError = useSustainedText(matter ? error : null)
  const openChat = (id: string) => view.emit('openChat', id)
  const chat = matter?.conversationId ?? null
  return <section className="mobile-stack matters matter-view" aria-label={matter ? msg`${matter.title} 時間軸` : uiText('臨時事項時間軸')} aria-busy={!matter && !error}>
    <PageHeader className="matter-view-head">
      <Button variant="icon" type="button" aria-label={uiText("返回臨時事項")} title={uiText("返回臨時事項")} onClick={onBack}><ArrowLeft size={20}/></Button>
      <h2>{matter?.title ?? uiText('臨時事項')}</h2>
      {chat && <Button variant="icon" type="button" aria-label={uiText("開啟監看對話")} title={uiText("開啟監看對話")} onClick={() => openChat(chat)}><MessageCircle size={20}/></Button>}
    </PageHeader>
    {!matter && error && <p className="mobile-error" role="alert">{uiText("讀不到這件事：")}{error}</p>}
    {!matter && !error && <LoadingSkeleton label={uiText("臨時事項時間軸")}/>}
    {matter && <>
      {shownError && <p className="mobile-error" role="alert">{uiText("最新狀態讀取失敗，顯示的是上次結果：")}{shownError}</p>}
      <MatterStatus matter={matter} openChat={openChat}/>
      <dl className="matter-facts">
        {matter.doneCondition && <div><dt>{uiText("結束條件")}</dt><dd>{matter.doneCondition}</dd></div>}
        {Object.entries(matter.identifiers).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <h3 className="section-label">{uiText("時間軸")}</h3>
      <List ordered className="matter-timeline">{matter.timeline.map((entry, index) => <TimelineEntry key={`${entry.at}:${index}`} entry={entry} unread={entry.unread === true || arrivedUnread.current?.has(entryKey(entry)) === true}/>)}</List>
    </>}
  </section>
}

function MatterStatus({ matter, openChat }: { matter: MatterDetail; openChat: (id: string) => void }) {
  useUiLocale()
  const chat = matter.conversationId
  if (matter.status === 'closed') return <p className="matter-status"><CircleCheck size={16} aria-hidden="true"/>{matter.closedAt ? msg`${matterTime(matter.closedAt)} 結案` : uiText('已結案')}</p>
  return <>
    {matter.nextCheckAt && <p className="matter-status"><Clock size={16} aria-hidden="true"/>{uiText("下次檢查")} {matterTime(matter.nextCheckAt)}{matter.nextReason && <span className="matter-reason">{matter.nextReason}</span>}</p>}
    {chat && matter.attention === 'close' && <Button variant="primary" type="button" className="matter-action" onClick={() => openChat(chat)}>{uiText("回覆結案確認")}</Button>}
  </>
}

const entryKey = (entry: MatterTimelineEntry) => `${entry.at}:${entry.kind}`

function TimelineEntry({ entry, unread }: { entry: MatterTimelineEntry; unread: boolean }) {
  const kind = KIND[entry.kind]
  const Icon = kind.icon
  return <ListItem className="matter-entry" data-kind={entry.kind}>
    <span className="matter-entry-icon" aria-hidden="true"><Icon size={14}/></span>
    <div className="matter-entry-body">
      <p className="matter-entry-head"><time dateTime={new Date(entry.at).toISOString()}>{matterTime(entry.at)}</time><span>{kind.label}</span>{unread && <UnreadDot/>}</p>
      {entry.notice && <p className="matter-entry-notice">{entry.notice.title}</p>}
      <List>{entry.lines.map((line, index) => <ListItem key={index}>{line}</ListItem>)}</List>
    </div>
  </ListItem>
}
