import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { EmptyState, List, ListItem } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { AgentInteractionRequest, AgentInteractionSummary } from '@atelier-shared/contracts/interactions'
import type { UserDeduction } from '@atelier-shared/contracts/owners'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import type { WorkspaceClient } from './transport'
import { useUserDay } from './useUserDay'

const time = (at: number) => new Date(at).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false })

export function UserDayCard({ client, onOpenTask, onOpenChat, onAsk }: {
  client: WorkspaceClient
  onOpenTask?: (taskId: string) => void
  onOpenChat?: (conversationId: string) => void
  onAsk?: (ask: AgentInteractionSummary) => void
}) {
  useUiLocale()
  const { value: today, error } = useUserDay(client)
  const { value: yesterday, error: yesterdayError } = useUserDay(client, true, -1)
  const [openError, setOpenError] = useState('')
  const latest = useRef(0), mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; latest.current++ } }, [client])
  const canOpen = (ref: UserDeduction['ref']) => Boolean(ref && ((ref.taskId && onOpenTask) || (ref.conversationId && onOpenChat) || (ref.interactionId && onAsk)))
  async function open(ref: NonNullable<UserDeduction['ref']>) {
    const intent = ++latest.current
    setOpenError('')
    // A mood deduction points at the reply, including messages in a task's chat.
    if (ref.messageId && ref.conversationId && onOpenChat) { onOpenChat(ref.conversationId); return }
    // Work/chat detail preserves answered forms as history and exposes pending forms.
    if (ref.taskId && onOpenTask) { onOpenTask(ref.taskId); return }
    if (ref.conversationId && onOpenChat) { onOpenChat(ref.conversationId); return }
    if (ref.interactionId && onAsk) {
      try {
        const form = await client.call<AgentInteractionRequest>('interaction.get', { id: ref.interactionId, authority: 'daemon' })
        if (mounted.current && intent === latest.current) onAsk(form)
      } catch (error) { if (mounted.current && intent === latest.current) setOpenError(error instanceof Error ? error.message : uiText('無法開啟表單')) }
    }
  }
  return <section className="user-day-card" aria-label={uiText("你的使用體驗分數")}>
    <h3 className="section-label">{uiText("你的使用體驗")}</h3>
    <div className="user-day-scores">
      <div><span>{uiText("今天到目前")}</span>{today ? <strong>{today.score}<small>{uiText("分")}</small></strong> : <LoadingSkeleton label={uiText("今天的分數")}/>}</div>
      <div><span>{uiText("昨天")}</span>{yesterday ? <strong>{yesterday.score}<small>{uiText("分")}</small></strong> : <LoadingSkeleton label={uiText("昨天的分數")}/>}</div>
    </div>
    {today && <>
      <p className="user-day-parts">{uiText("使用")} {today.sessions} {uiText("次 · 投入")} {today.actions} {uiText("· 處理")} {today.responseHours === null ? uiText('尚無資料') : msg`${today.responseHours} 小時`} {uiText("· 心情")} {today.mood ?? uiText('尚無資料')}</p>
      {today.moodPending > 0 && <p className="owner-profile-note">{today.moodPending} {uiText("則訊息還在判斷心情")}</p>}
      {today.deductions.length ? <List className="user-deductions" aria-label={uiText("今天的扣分原因")}>{today.deductions.map((row, index) => {
        const body = <><span className="user-deduction-detail"><span>{row.label}</span><small>{row.at !== null && <time dateTime={new Date(row.at).toISOString()}>{time(row.at)}</time>}{!today.final && (row.kind === 'frequency' || row.kind === 'effort') && <span>{uiText("尚未結算")}</span>}</small></span><strong>−{row.points}</strong></>
        return <ListItem key={`${row.kind}:${row.at}:${index}`}>{canOpen(row.ref)
          ? <Pressable type="button" className="user-deduction" onClick={() => void open(row.ref!)}>{body}<ChevronRight size={16} aria-hidden="true"/></Pressable>
          : <div className="user-deduction">{body}</div>}</ListItem>
      })}</List> : <EmptyState className="owner-profile-note">{uiText("今天還沒有扣分")}</EmptyState>}
    </>}
    {(error || yesterdayError) && <p className="owner-profile-note" role="status">{uiText("暫時無法更新分數：")}{error || yesterdayError}</p>}
    {openError && <p className="mobile-error" role="alert">{openError}</p>}
  </section>
}
