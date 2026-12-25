import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { CircleCheck, CircleHelp, CircleMinus, Clock, TrendingDown, type LucideIcon } from 'lucide-react'
import type { OwnerBetStatus, OwnerBetTarget, OwnerBetVerdict, OwnerCounterId, OwnerKpiId, OwnerRate, OwnerWake, OwnerWakeReason } from '@atelier-shared/contracts/atelier-owner'
type BadgeTone = 'accent' | 'muted' | 'warning' | 'danger' | 'success'

export const ownerCounterLabels: Record<OwnerCounterId, string> = {
  get avoidable_asks() { return uiText('可避免的提問') },
  get asks() { return uiText('提問次數') },
  get stage_failures() { return uiText('stage 失敗率') },
  get stage_retries() { return uiText('重試次數') },
  get task_reworks() { return uiText('返工輪數') }
}

export const ownerKpiLabels: Record<OwnerKpiId, string> = {
  get lead_time() { return uiText('交付前置時間') },
  get points_per_attention_hour() { return uiText('每小時注意力完成點數') },
  get self_initiated_share() { return uiText('自發工作占比') },
  get project_progress() { return uiText('專案進度') }
}

/** What a bet measures: a KPI, or a counter for bets opened before the KPI. */
export const ownerBetTargetLabels: Record<OwnerBetTarget, string> = { ...ownerCounterLabels, ...ownerKpiLabels }

export const ownerBetStatusLabels: Record<OwnerBetStatus, string> = {
  get open() { return uiText('進行中') },
  get landed() { return uiText('已上線・等待驗收') },
  get closed() { return uiText('已結案') },
  get reverted() { return uiText('已還原') },
  get abandoned() { return uiText('已放棄') }
}

/** Verdicts carry icon + text; tone follows DESIGN.md (sage done, danger failed). */
export const ownerVerdicts: Record<OwnerBetVerdict, { label: string; Icon: LucideIcon; tone: BadgeTone }> = {
  pending: { get label() { return uiText('待驗收') }, Icon: Clock, tone: 'muted' },
  effective: { get label() { return uiText('有效') }, Icon: CircleCheck, tone: 'success' },
  ineffective: { get label() { return uiText('無效') }, Icon: CircleMinus, tone: 'muted' },
  regressed: { get label() { return uiText('退步') }, Icon: TrendingDown, tone: 'danger' },
  inconclusive: { get label() { return uiText('無法判定') }, Icon: CircleHelp, tone: 'muted' }
}

export const ownerWakeReasonLabels: Record<OwnerWakeReason, string> = {
  get manual() { return uiText('手動') },
  get signals() { return uiText('新訊號') },
  get bet_due() { return uiText('驗收到期') },
  get task_update() { return uiText('任務更新') },
  get task_recovery() { return uiText('接手停滯任務') },
  get circuit() { return uiText('側錄熔斷') },
  get coverage_stale() { return uiText('側錄資料過期') }
}

export const ownerWakeOutcomeLabels: Record<Exclude<OwnerWake['outcome'], 'sent'>, string> = {
  get skipped_busy() { return uiText('略過：上一輪尚未結束') },
  get skipped_limit() { return uiText('略過：已達每日上限') },
  get failed() { return uiText('喚醒失敗') }
}

// Unknown ids from a newer daemon fall back to the raw id instead of breaking.
export const label = <K extends string>(labels: Record<K, string>, key: string): string => (labels as Record<string, string>)[key] ?? key

// Times show in the viewer's own zone: the view runs on the host's desktop or a paired phone.
export const ownerDateTime = (at: number) => new Date(at).toLocaleString(getLocale(), { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
export const ownerDate = (at: number) => new Date(at).toLocaleDateString(getLocale(), { month: '2-digit', day: '2-digit' })

/** A rate with its unit and raw counts. Ask rates arrive per 10 stage runs
 * (the scoreboard's scale); stage failures read as a percentage. A KPI rate
 * counts credited points over credited tasks. */
export function formatOwnerRate(counter: OwnerBetTarget, rate: OwnerRate): string {
  const kpi = counter in ownerKpiLabels
  const counts = kpi ? msg`${rate.numerator} 點／${rate.denominator} 張` : `${rate.numerator}/${rate.denominator}`
  if (rate.rate === null) return msg`無資料（${counts}）`
  const value = String(Math.round(rate.rate * 100) / 100)
  const shown = counter === 'lead_time' ? msg`中位數 ${formatHours(rate.rate)}`
    : counter === 'points_per_attention_hour' ? msg`每小時 ${value} 點`
      : counter === 'self_initiated_share' ? `${Math.round(rate.rate * 100)}%`
        : counter === 'project_progress' ? msg`加權 ${Math.round(rate.rate * 10) / 10} 點`
          : counter === 'stage_failures' ? `${Math.round(rate.rate * 1000) / 10}%`
    : counter === 'stage_retries' ? msg`每次 stage ${value} 次`
      : counter === 'task_reworks' ? msg`每張任務 ${value} 輪`
        : msg`每 10 次 stage ${value} 次`
  return `${shown}（${counts}）`
}

/** Hours under two days read in hours, longer in days. */
export const formatHours = (hours: number) => hours < 48 ? msg`${Math.round(hours * 10) / 10} 小時` : msg`${Math.round(hours / 24 * 10) / 10} 天`
