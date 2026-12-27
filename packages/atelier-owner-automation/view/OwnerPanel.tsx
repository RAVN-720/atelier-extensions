import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../view-ui/Controls'
import { EmptyState, List, ListItem, PageHeader } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { Bot, MessageSquare, CircleCheck, CircleHelp, CircleMinus, Clock, TrendingDown } from 'lucide-react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { pollInForeground } from '../../../view-ui/reads'
import type { OwnerBet, OwnerBetTarget, OwnerRate, OwnerStatus } from '@atelier-shared/contracts/atelier-owner'
import panel from './panel.json'

export interface OwnerAPI {
  status(): Promise<OwnerStatus>
  openChat(): Promise<{ conversationId: string }>
}

/** Shape guard for owner.status: a stub transport or an unrelated reply must
 * hide the owner section rather than break the page. */
function isOwnerStatus(value: unknown): value is OwnerStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Partial<OwnerStatus>
  return !!v.settings && typeof v.settings === 'object' && typeof v.settings.enabled === 'boolean' && Array.isArray(v.bets)
}

const icons = { CircleCheck, CircleHelp, CircleMinus, Clock, TrendingDown }
const label = (table: Record<string, string>, key: string) => Object.hasOwn(table, key) ? uiText(table[key]) : key
// Times show in the viewer's own zone: the view runs on the host's desktop or a paired phone.
export const ownerDateTime = (at: number) => new Date(at).toLocaleString(getLocale(), { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
export const ownerDate = (at: number) => new Date(at).toLocaleDateString(getLocale(), { month: '2-digit', day: '2-digit' })

// The Rust catalog supplies units and precision. Keep host rounding and locale switches live.
export function formatOwnerRate(counter: OwnerBetTarget, rate: OwnerRate): string {
  const { plan } = Object.hasOwn(panel.targets, counter) ? panel.targets[counter] : panel.targets.asks
  const { kpi } = plan
  const counts = kpi ? msg`${rate.numerator} 點／${rate.denominator} 張` : `${rate.numerator}/${rate.denominator}`
  if (rate.rate === null) return msg`無資料（${counts}）`
  const inDays = plan.hours && !(rate.rate < panel.threshold)
  const value = Math.round((inDays ? rate.rate / panel.day : rate.rate) * plan.times) / plan.scale
  const unit = plan.hours ? uiText(inDays ? '{0} 天' : '{0} 小時').replace('{0}', String(value)) : String(value)
  const shown = uiText(plan.pattern).replace('{0}', unit)
  return shown + '（' + counts + '）'
}

// Retain every active bet and just the newest closed rows, preserving source order on ties.
export function visibleBets(bets: readonly OwnerBet[]) {
  const active: OwnerBet[] = [], ended: OwnerBet[] = []
  for (const bet of bets) {
    if (panel.status[bet.status]?.active) { active.push(bet); continue }
    const at = bet.closedAt ?? bet.openedAt
    let i = 0
    while (i < ended.length && (ended[i].closedAt ?? ended[i].openedAt) >= at) i++
    if (i >= panel.recent) continue
    if (ended.length === panel.recent) ended.pop()
    ended.splice(i, 0, bet)
  }
  active.sort((a, b) => b.openedAt - a.openedAt)
  return active.concat(ended)
}


const message = (e: unknown) => e instanceof Error ? e.message : String(e)

/** The Atelier Owner's state on its profile. An older daemon (no owner.*) or a
 * malformed reply hides the section; a later failure keeps the last status. */
export function OwnerPanel({ owner, disabled, revision, onOpenChat }: { owner: OwnerAPI; disabled: boolean; revision: number; onOpenChat?: (conversationId: string) => void }) {
  useUiLocale()
  const [status, setStatus] = useState<OwnerStatus | null>(null)
  const [settled, setSettled] = useState(false)
  const [opening, setOpening] = useState(false), [openError, setOpenError] = useState('')
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    let disposed = false
    void readConfirmed<OwnerStatus>('owner.status').then(value => {
      if (!disposed && isOwnerStatus(value)) setStatus(old => old ?? value)
    })
    return () => { disposed = true }
  }, [owner])
  useEffect(() => pollInForeground({ read: async signal => {
    try {
      const value = await trackRead(owner.status(), 'owner.status')
      if (!signal.aborted) {
        if (isOwnerStatus(value)) { setStatus(value); saveConfirmed('owner.status', value) }
        setSettled(true)
      }
    } catch (e) {
      if (!signal.aborted && e && typeof e === 'object' && 'definitive' in e && e.definitive) setSettled(true)
    }
    return 15000
  } }), [owner, revision])
  async function openChat() {
    if (opening || disabled) return
    setOpening(true); setOpenError('')
    try { const { conversationId } = await owner.openChat(); if (mounted.current) onOpenChat?.(conversationId) }
    catch (e) { if (mounted.current) setOpenError(msg`未能開啟 Owner 對話：${message(e)}`) }
    finally { if (mounted.current) setOpening(false) }
  }
  if (!status) return settled ? null : <section className="owner-panel" aria-label="Owner"><LoadingSkeleton label={uiText("Owner 狀態")}/></section>
  const { settings, lastWake } = status
  const canChat = !!onOpenChat && (settings.enabled || Boolean(status.conversationId))
  return <section className="owner-panel" aria-label="Owner">
    <PageHeader className="owner-panel-head">
      <h3><Bot size={20} aria-hidden="true"/>Owner</h3>
      {canChat && <Button disabled={disabled || opening} onClick={() => void openChat()}><MessageSquare size={18} aria-hidden="true"/>{uiText("Owner 對話")}</Button>}
      <p className="page-subtitle">{uiText("目標：KPI 持續提升")}</p>
    </PageHeader>
    {openError && <p role="alert">{openError}</p>}
    {settings.enabled ? <List className="owner-facts" aria-label={uiText("Owner 狀態")}>
      <ListItem><span>{uiText("今日喚醒")}</span><strong>{status.wakesToday}/{settings.maxDailyWakes}</strong></ListItem>
      <ListItem><span>{uiText("上次喚醒")}</span><strong>{lastWake ? `${ownerDateTime(lastWake.at)} · ${label(panel.reasons, lastWake.reason)}${lastWake.outcome === 'sent' ? '' : ` · ${label(panel.outcomes, lastWake.outcome)}`}` : uiText('尚未喚醒')}</strong></ListItem>
      <ListItem><span>{uiText("未處理訊號")}</span><strong>{status.openSignals}</strong></ListItem>
      {status.ownerAsks > 0 && <ListItem><span>{uiText("Owner 工作的提問")}</span><strong>{status.ownerAsks}</strong></ListItem>}
    </List> : <p className="owner-note">{uiText("Owner 未啟用，不會自動喚醒。")}</p>}
    {settings.enabled && lastWake?.outcome === 'failed' && lastWake.error && <p role="alert">{uiText("上次喚醒失敗：")}{lastWake.error}</p>}
    {(settings.enabled || status.bets.length > 0) && <>
      <h4 className="owner-bets-label">{uiText("改善項目")}</h4>
      {status.bets.length === 0 ? <EmptyState className="owner-note">{uiText("目前沒有改善項目。")}</EmptyState> : <>
        <List className="owner-bets">{visibleBets(status.bets).map(bet => <OwnerBetRow key={bet.id} bet={bet}/>)}</List>
      </>}
    </>}
    {status.counterCommit && <p className="owner-commit">{uiText("量測版本")} <code>{status.counterCommit.slice(0, 7)}</code></p>}
  </section>
}

function OwnerBetRow({ bet }: { bet: OwnerBet }) {
  useUiLocale()
  const measurement = bet.measurement
  const verdict = measurement ? panel.verdicts[measurement.verdict] : undefined
  const Icon = verdict && icons[verdict.icon as keyof typeof icons]
  const counter = Object.hasOwn(panel.targets, bet.counter) ? uiText(panel.targets[bet.counter].label) : bet.counter
  return <ListItem data-append-key={bet.id} className="owner-bet" aria-label={msg`改善項目：${bet.title}`}>
    <div className="owner-bet-head">
      <span className="owner-bet-title">{bet.title}</span>
      {verdict && Icon && <span className="owner-verdict" data-tone={verdict.tone}><Icon size={14} aria-hidden="true"/>{uiText(verdict.label)}</span>}
    </div>
    <p className="owner-bet-meta">{counter} · {Object.hasOwn(panel.status, bet.status) ? uiText(panel.status[bet.status].label) : bet.status}{bet.checkAt ? msg` · 驗收日 ${ownerDate(bet.checkAt)}` : ''}</p>
    {measurement && <p className="owner-bet-rates"><span>{uiText("上線前")} {measurement.before.days} {uiText("天")} {formatOwnerRate(measurement.counter, measurement.before)}</span> <span>{uiText("→ 上線後")} {measurement.after.days} {uiText("天")} {formatOwnerRate(measurement.counter, measurement.after)}</span></p>}
  </ListItem>
}
