import viewCatalog from '../messages.compiled.json'
import { compiledMessages } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import type { OwnerKpiId, OwnerKpiWindow, OwnerScoreboard } from '@atelier-shared/contracts/atelier-owner'
import type { OwnerMetric } from '@atelier-shared/contracts/owners'
import { OWNER_KPI_BETTER } from './metric-labels'
import { ownerKpiLabels } from './metric-labels'
import { localDate, shiftDate } from './local-date'

/** Days on the KPI trend view; owners.get returns the same 30 samples per metric. */
export const KPI_DAYS = 30


/** `days` calendar dates ending at `end`, oldest first. */
export function dateRange(end: string, days: number): string[] {
  return Array.from({ length: days }, (_, index) => shiftDate(end, index - (days - 1)))
}

/** One KPI on a fixed calendar axis (local days, oldest first). A missing or failed day is null and breaks the line. */
export interface KpiSeries {
  id: string; label: string; direction: 'up' | 'down'; target: number | null
  /** Fixed scale; otherwise the axis fits the values. */
  scale?: [number, number]
  points: Array<{ date: string; value: number | null }>
  /** Newest reading on the axis, and why it is missing when the newest sample failed. */
  latest: { date: string; value: number } | null
  error?: string
  /** Unit after the value ('%' also marks the axis). */
  unit?: string
  /** Shade alternate Monday-start weeks behind the line. */
  weekBands?: boolean
  /** Weekly values beside the rolling one: this (partial) week, then last week. */
  weeks?: Array<{ label: string; value: number | null }>
  leadTimeBuckets?: Array<{ label: string; value: string }>
  /** Short lines under the chart (work split, top projects). */
  breakdown?: string[]
}

const latestOf = (points: KpiSeries['points']) => {
  for (let index = points.length - 1; index >= 0; index--) { const { date, value } = points[index]; if (value !== null) return { date, value } }
  return null
}

/** A loop owner's active metrics on the last `days` local days ending today. */
export function metricKpiSeries(metrics: OwnerMetric[], now = Date.now(), days = KPI_DAYS, timeZone?: string): KpiSeries[] {
  const dates = dateRange(localDate(now, timeZone), days)
  return metrics.filter(metric => metric.status === 'active').map(metric => {
    const byDate = new Map(metric.samples.map(sample => [sample.date, sample]))
    const points = dates.map(date => { const value = byDate.get(date)?.value; return { date, value: typeof value === 'number' && Number.isFinite(value) ? value : null } })
    const last = metric.samples.at(-1)
    return { id: metric.id, label: metric.label, direction: metric.direction, target: metric.target, points, latest: latestOf(points),
      ...(last && last.value === null ? { error: last.error ?? uiText('量測失敗') } : {}) }
  })
}

/** The Atelier Owner's KPI: each point is the 7-day rolling value ending that day (oldest first), with
 * this week's and last week's values and a breakdown. Empty until the daemon serves the KPI. */
export function scoreboardKpiSeries(board: OwnerScoreboard): KpiSeries[] {
  const kpi = board.kpi
  if (!kpi) return []
  const days = [...kpi.days].reverse(), [thisWeek, lastWeek] = kpi.weeks
  const series = (id: OwnerKpiId, unit: string, value: (w: OwnerKpiWindow) => number | null, breakdown: string[]): KpiSeries => {
    const points = days.map(day => ({ date: day.date, value: finite(value(day)) }))
    return { id, label: ownerKpiLabels[id], direction: OWNER_KPI_BETTER[id] === 'lower' ? 'down' : 'up', target: null, unit, weekBands: true,
      weeks: [{ label: uiText('本週'), value: thisWeek ? finite(value(thisWeek)) : null }, { label: uiText('上週'), value: lastWeek ? finite(value(lastWeek)) : null }],
      breakdown, points, latest: latestOf(points) }
  }
  // Lead time reads in days once any window's median reaches two days.
  const inDays = kpi.days.some(day => (day.leadTimeHours ?? 0) >= 48)
  const lead = (hours: number | null) => hours === null ? null : inDays ? hours / 24 : hours
  const r = kpi.rolling7, n = (value: number | null) => value === null ? '—' : formatKpi(value)
  const buckets = ([['small', uiText('1–3 點')], ['medium', uiText('5–8 點')], ['large', uiText('13+ 點')]] as const)
    .map(([key, label]) => {
      const hours = r.leadTimeBuckets[key].medianHours
      return { label, value: hours === null ? '—' : `${n(lead(hours))} ${inDays ? uiText('天') : uiText('小時')}` }
    })
  const projects = r.projects.slice(0, 3).map(p => `${p.projectId ? p.name : uiText('無專案')} ${n(p.weighted)}`)
  return [
    { ...series('lead_time', inDays ? uiText('天') : uiText('小時'), w => lead(w.leadTimeHours), []), leadTimeBuckets: buckets },
    series('points_per_attention_hour', uiText('點'), w => w.pointsPerAttentionHour, [msg`${r.points} 點 · 使用者注意力 ${n(r.attentionHours)} 小時`]),
    series('self_initiated_share', '%', w => w.selfShare === null ? null : w.selfShare * 100, [msg`自發 ${r.selfPoints} 點 · 共 ${r.points} 點`]),
    series('project_progress', uiText('點'), w => w.progress, [projects.length ? projects.join(' · ') : uiText('近 7 天沒有交付'), ...(kpi.priorities.projectIds.length ? [] : [uiText('尚未設定專案順序，各專案同權重')])])
  ]
}

const finite = (value: number | null) => typeof value === 'number' && Number.isFinite(value) ? value : null
/** Three significant digits; hundreds and up as whole numbers. */
export const formatKpi = (value: number) => Math.abs(value) >= 100 ? String(Math.round(value)) : String(Number(value.toPrecision(3)))
