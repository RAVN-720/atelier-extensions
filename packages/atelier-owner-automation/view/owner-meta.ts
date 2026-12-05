import { CircleCheck, CircleHelp, CircleMinus, Clock, TrendingDown, type LucideIcon } from 'lucide-react'
import type { OwnerBetStatus, OwnerBetTarget, OwnerBetVerdict, OwnerCounterId, OwnerKpiId, OwnerRate, OwnerWake, OwnerWakeReason } from '@atelier-shared/contracts/atelier-owner'
type BadgeTone = 'accent' | 'muted' | 'warning' | 'danger' | 'success'

export const ownerCounterLabels: Record<OwnerCounterId, string> = {
  avoidable_asks: '可避免的提問',
  asks: '提問次數',
  stage_failures: 'stage 失敗率',
  stage_retries: '重試次數',
  task_reworks: '返工輪數'
}

export const ownerKpiLabels: Record<OwnerKpiId, string> = {
  lead_time: '交付前置時間',
  points_per_attention_hour: '每小時注意力完成點數',
  self_initiated_share: '自發工作占比',
  project_progress: '專案進度'
}

/** What a bet measures: a KPI, or a counter for bets opened before the KPI. */
export const ownerBetTargetLabels: Record<OwnerBetTarget, string> = { ...ownerCounterLabels, ...ownerKpiLabels }

export const ownerBetStatusLabels: Record<OwnerBetStatus, string> = {
  open: '進行中',
  landed: '已上線・等待驗收',
  closed: '已結案',
  reverted: '已還原',
  abandoned: '已放棄'
}

/** Verdicts carry icon + text; tone follows DESIGN.md (sage done, danger failed). */
export const ownerVerdicts: Record<OwnerBetVerdict, { label: string; Icon: LucideIcon; tone: BadgeTone }> = {
  pending: { label: '待驗收', Icon: Clock, tone: 'muted' },
  effective: { label: '有效', Icon: CircleCheck, tone: 'success' },
  ineffective: { label: '無效', Icon: CircleMinus, tone: 'muted' },
  regressed: { label: '退步', Icon: TrendingDown, tone: 'danger' },
  inconclusive: { label: '無法判定', Icon: CircleHelp, tone: 'muted' }
}

export const ownerWakeReasonLabels: Record<OwnerWakeReason, string> = {
  manual: '手動',
  signals: '新訊號',
  bet_due: '驗收到期',
  task_update: '任務更新',
  task_recovery: '接手停滯任務',
  circuit: '側錄熔斷',
  coverage_stale: '側錄資料過期'
}

export const ownerWakeOutcomeLabels: Record<Exclude<OwnerWake['outcome'], 'sent'>, string> = {
  skipped_busy: '略過：上一輪尚未結束',
  skipped_limit: '略過：已達每日上限',
  failed: '喚醒失敗'
}

// Unknown ids from a newer daemon fall back to the raw id instead of breaking.
export const label = <K extends string>(labels: Record<K, string>, key: string): string => (labels as Record<string, string>)[key] ?? key

// Times show in the viewer's own zone: the view runs on the host's desktop or a paired phone.
export const ownerDateTime = (at: number) => new Date(at).toLocaleString('zh-TW', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
export const ownerDate = (at: number) => new Date(at).toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' })

/** A rate with its unit and raw counts. Ask rates arrive per 10 stage runs
 * (the scoreboard's scale); stage failures read as a percentage. A KPI rate
 * counts credited points over credited tasks. */
export function formatOwnerRate(counter: OwnerBetTarget, rate: OwnerRate): string {
  const kpi = counter in ownerKpiLabels
  const counts = kpi ? `${rate.numerator} 點／${rate.denominator} 張` : `${rate.numerator}/${rate.denominator}`
  if (rate.rate === null) return `無資料（${counts}）`
  const value = String(Math.round(rate.rate * 100) / 100)
  const shown = counter === 'lead_time' ? `中位數 ${formatHours(rate.rate)}`
    : counter === 'points_per_attention_hour' ? `每小時 ${value} 點`
      : counter === 'self_initiated_share' ? `${Math.round(rate.rate * 100)}%`
        : counter === 'project_progress' ? `加權 ${Math.round(rate.rate * 10) / 10} 點`
          : counter === 'stage_failures' ? `${Math.round(rate.rate * 1000) / 10}%`
    : counter === 'stage_retries' ? `每次 stage ${value} 次`
      : counter === 'task_reworks' ? `每張任務 ${value} 輪`
        : `每 10 次 stage ${value} 次`
  return `${shown}（${counts}）`
}

/** Hours under two days read in hours, longer in days. */
export const formatHours = (hours: number) => hours < 48 ? `${Math.round(hours * 10) / 10} 小時` : `${Math.round(hours / 24 * 10) / 10} 天`
