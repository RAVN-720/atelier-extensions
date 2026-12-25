import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../view-ui/Controls'
import { EmptyState, List, ListItem, PageHeader } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { Bot, MessageSquare } from 'lucide-react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { pollInForeground } from '../../../view-ui/reads'
import { useSustainedText } from '../../../view-ui/useSustained'
import { isOwnerStatus, type OwnerAPI } from './atelier-owner-transport'
import type { OwnerBet, OwnerStatus } from '@atelier-shared/contracts/atelier-owner'
import { formatOwnerRate, label, ownerBetStatusLabels, ownerBetTargetLabels, ownerDate, ownerDateTime, ownerVerdicts, ownerWakeOutcomeLabels, ownerWakeReasonLabels } from './owner-meta'

const message = (e: unknown) => e instanceof Error ? e.message : String(e)
const ACTIVE: ReadonlySet<OwnerBet['status']> = new Set(['open', 'landed'])
const RECENT_ENDED = 3

/** The Atelier Owner's state on its profile. An older daemon (no owner.*) or a
 * malformed reply hides the section; a later failure keeps the last status. */
export function OwnerPanel({ owner, disabled, revision, onOpenChat }: { owner: OwnerAPI; disabled: boolean; revision: number; onOpenChat?: (conversationId: string) => void }) {
  useUiLocale()
  const [status, setStatus] = useState<OwnerStatus | null>(null)
  const [settled, setSettled] = useState(false), [error, setError] = useState('')
  const [opening, setOpening] = useState(false), [openError, setOpenError] = useState('')
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => pollInForeground({ read: async signal => {
    try {
      const value = await owner.status()
      if (!signal.aborted) {
        if (isOwnerStatus(value)) { setStatus(value); setError('') } else setError(uiText('主機回傳的 Owner 狀態格式無法辨識'))
        setSettled(true)
      }
    } catch (e) { if (!signal.aborted) { setError(message(e)); setSettled(true) } }
    return 15000
  } }), [owner, revision])
  // Stale only once a confirmed status exists and the failure persists.
  const staleError = useSustainedText(status ? error : '', 4000)
  async function openChat() {
    if (opening || disabled) return
    setOpening(true); setOpenError('')
    try { const { conversationId } = await owner.openChat(); if (mounted.current) onOpenChat?.(conversationId) }
    catch (e) { if (mounted.current) setOpenError(msg`未能開啟 Owner 對話：${message(e)}`) }
    finally { if (mounted.current) setOpening(false) }
  }
  if (!status) return settled ? null : <section className="owner-panel" aria-label="Owner"><LoadingSkeleton label={uiText("Owner 狀態")}/></section>
  const { settings, lastWake } = status
  const active = status.bets.filter(b => ACTIVE.has(b.status)).sort((a, b) => b.openedAt - a.openedAt)
  const ended = status.bets.filter(b => !ACTIVE.has(b.status)).sort((a, b) => (b.closedAt ?? b.openedAt) - (a.closedAt ?? a.openedAt))
  const canChat = !!onOpenChat && (settings.enabled || Boolean(status.conversationId))
  return <section className="owner-panel" aria-label="Owner">
    <PageHeader className="owner-panel-head">
      <h3><Bot size={20} aria-hidden="true"/>Owner</h3>
      {canChat && <Button disabled={disabled || opening} onClick={() => void openChat()}><MessageSquare size={18} aria-hidden="true"/>{uiText("Owner 對話")}</Button>}
      <p className="page-subtitle">{uiText("目標：KPI 持續提升")}</p>
    </PageHeader>
    {openError && <p role="alert">{openError}</p>}
    {staleError && <p role="status" className="owner-note">{uiText("Owner 狀態暫時無法讀取：")}{staleError}{uiText("。以下是上次讀到的內容。")}</p>}
    {settings.enabled ? <List className="owner-facts" aria-label={uiText("Owner 狀態")}>
      <ListItem><span>{uiText("今日喚醒")}</span><strong>{status.wakesToday}/{settings.maxDailyWakes}</strong></ListItem>
      <ListItem><span>{uiText("上次喚醒")}</span><strong>{lastWake ? `${ownerDateTime(lastWake.at)} · ${label(ownerWakeReasonLabels, lastWake.reason)}${lastWake.outcome === 'sent' ? '' : ` · ${label(ownerWakeOutcomeLabels, lastWake.outcome)}`}` : uiText('尚未喚醒')}</strong></ListItem>
      <ListItem><span>{uiText("未處理訊號")}</span><strong>{status.openSignals}</strong></ListItem>
      {status.ownerAsks > 0 && <ListItem><span>{uiText("Owner 工作的提問")}</span><strong>{status.ownerAsks}</strong></ListItem>}
    </List> : <p className="owner-note">{uiText("Owner 未啟用，不會自動喚醒。")}</p>}
    {settings.enabled && lastWake?.outcome === 'failed' && lastWake.error && <p role="alert">{uiText("上次喚醒失敗：")}{lastWake.error}</p>}
    {(settings.enabled || status.bets.length > 0) && <>
      <h4 className="owner-bets-label">{uiText("改善項目")}</h4>
      {status.bets.length === 0 ? <EmptyState className="owner-note">{uiText("目前沒有改善項目。")}</EmptyState> : <>
        <List className="owner-bets">{[...active, ...ended.slice(0, RECENT_ENDED)].map(bet => <OwnerBetRow key={bet.id} bet={bet}/>)}</List>
      </>}
    </>}
    {status.counterCommit && <p className="owner-commit">{uiText("量測版本")} <code>{status.counterCommit.slice(0, 7)}</code></p>}
  </section>
}

function OwnerBetRow({ bet }: { bet: OwnerBet }) {
  useUiLocale()
  const measurement = bet.measurement
  const verdict = measurement ? ownerVerdicts[measurement.verdict] : undefined
  const counter = label(ownerBetTargetLabels, bet.counter)
  return <ListItem className="owner-bet" aria-label={msg`改善項目：${bet.title}`}>
    <div className="owner-bet-head">
      <span className="owner-bet-title">{bet.title}</span>
      {verdict && <span className="owner-verdict" data-tone={verdict.tone}><verdict.Icon size={14} aria-hidden="true"/>{verdict.label}</span>}
    </div>
    <p className="owner-bet-meta">{counter} · {label(ownerBetStatusLabels, bet.status)}{bet.checkAt ? msg` · 驗收日 ${ownerDate(bet.checkAt)}` : ''}</p>
    {measurement && <p className="owner-bet-rates"><span>{uiText("上線前")} {measurement.before.days} {uiText("天")} {formatOwnerRate(measurement.counter, measurement.before)}</span> <span>{uiText("→ 上線後")} {measurement.after.days} {uiText("天")} {formatOwnerRate(measurement.counter, measurement.after)}</span></p>}
  </ListItem>
}
