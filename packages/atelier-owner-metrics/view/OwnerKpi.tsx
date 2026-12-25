import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button, Pressable } from '../../../view-ui/Controls'
import { Drawer } from '../../../view-ui/Overlay'
import { EmptyState, List, ListItem, PageHeader } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, ChevronRight, X } from 'lucide-react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import type { OwnerScoreboard } from '@atelier-shared/contracts/atelier-owner'
import type { OwnerSummary } from '@atelier-shared/contracts/owners'
import display from './kpi-display.json'
import type { WorkspaceClient } from './transport'
import { OwnerAvatar } from './OwnerAuthor'
import { useConfirmedRead, useOwnerProfile } from './useOwners'
import { formatKpi, KPI_DAYS, metricKpiSeries, scoreboardKpiSeries, type KpiSeries } from './owner-kpi-series'

export { formatKpi }

// Browser handles can be arbitrary Unicode. Preserve the shared code point hash.
export function ownerTint(handle: string): string {
  if (Object.hasOwn(display.reserved, handle)) return display.reserved[handle as keyof typeof display.reserved]
  let hash = 0
  for (const char of handle) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return display.tints[hash % display.tints.length]
}

const SCOREBOARD_POLL_MS = 60_000
const HEIGHT = 112, LEFT = 40, RIGHT = 10, TOP = 8, BOTTOM = 22
const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`

/** One owner's KPIs over the last 30 days, each on its own chart: a loop owner's active metrics, or the
 * Atelier Owner's KPI (7-day rolling values). Right-hand panel
 * beside the chat (wide) or its own view with back (narrow). */
export function OwnerKpi({ client, owner, variant, onClose }: {
  client: WorkspaceClient; owner: OwnerSummary
  variant: 'panel' | 'page'
  onClose: () => void
}) {
  useUiLocale()
  const atelier = owner.kind === 'atelier'
  const { profile, error: profileError } = useOwnerProfile(client, atelier ? null : owner.id)
  const board = useConfirmedRead<OwnerScoreboard>(client, atelier ? `owner-scoreboard:${KPI_DAYS}` : null,
    signal => client.call('owner.scoreboard', { days: KPI_DAYS }, undefined, signal), () => SCOREBOARD_POLL_MS)
  const series = atelier ? board.value && scoreboardKpiSeries(board.value) : profile && metricKpiSeries(profile.metrics)
  const error = atelier ? board.error : profileError
  const close = variant === 'panel'
    ? <Button variant="icon" type="button" aria-label={uiText("關閉 KPI 趨勢")} onClick={onClose}><X size={18}/></Button>
    : <Button variant="icon" type="button" aria-label={uiText("返回對話")} onClick={onClose}><ArrowLeft size={20}/></Button>
  return <Drawer as="aside" className="owner-kpi" data-variant={variant} data-tint={ownerTint(owner.handle)} aria-label={msg`${owner.name} KPI 趨勢`}>
    <PageHeader className="owner-kpi-head">
      {variant === 'page' && close}
      <OwnerAvatar owner={owner} size={40}/>
      <div className="owner-chat-title"><h2>{uiText("KPI 趨勢")}</h2><small>{owner.name} {uiText("· 近")} {KPI_DAYS} {uiText("天")}</small></div>
      {variant === 'panel' && close}
    </PageHeader>
    {error && series && <p className="owner-chat-stale" role="status">{uiText("暫時無法更新：")}{error}{uiText("。以下是上次讀到的內容。")}</p>}
    <div className="owner-kpi-body" aria-busy={!series}>
      {!series && (error ? <p role="alert" className="mobile-error">{error}</p> : <LoadingSkeleton label={uiText("KPI 趨勢")}/>)}
      {series && !series.length && <EmptyState className="empty owner-chat-empty">{owner.name} {uiText("還沒有指標。")}</EmptyState>}
      {series && series.length > 0 && <List className="owner-kpi-list" aria-label="KPI">{series.map((item, index) => <KpiCard key={item.id} series={item} initiallyOpen={index === 0}/>)}</List>}
      {atelier && board.value?.kpi && <AtelierNotes board={board.value}/>}
    </div>
  </Drawer>
}

function KpiCard({ series, initiallyOpen }: { series: KpiSeries; initiallyOpen: boolean }) {
  useUiLocale()
  const [open, setOpen] = useState(initiallyOpen)
  const known = series.points.filter(point => point.value !== null).length
  const { latest } = series
  const today = series.points.at(-1)?.date
  const Direction = series.direction === 'up' ? ArrowUp : ArrowDown
  const Chevron = open ? ChevronDown : ChevronRight
  return <ListItem className="owner-kpi-card" aria-label={series.label}>
    <h3><Pressable className="owner-kpi-summary" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Chevron size={14} aria-hidden="true"/>
      <span>{series.label}</span>
      {latest ? <strong>{formatKpi(latest.value)}{series.unit && <small>{series.unit}</small>}{latest.date !== today && <small>{shortDate(latest.date)}</small>}</strong> : <strong data-state="empty">{uiText("尚無資料")}</strong>}
    </Pressable></h3>
    <div className="owner-kpi-meta">
      <span><Direction size={13} aria-hidden="true"/>{series.direction === 'up' ? uiText('越高越好') : uiText('越低越好')}</span>
      {series.weeks && <span>{uiText("近 7 天滾動")}</span>}
      {series.target !== null && <span>{uiText("目標")} {formatKpi(series.target)}</span>}
      {!series.weeks && <span>{known ? msg`${KPI_DAYS} 天內 ${known} 天有資料` : msg`${KPI_DAYS} 天內沒有資料`}</span>}
    </div>
    {series.error && <p className="owner-kpi-note" data-state="failed" role="alert">{uiText("最近一次量測失敗：")}{series.error}</p>}
    {open && <>
      {known > 0 && <KpiChart series={series}/>}
      {series.weeks && <dl className="owner-kpi-weeks">{series.weeks.map(week =>
        <div key={week.label}><dt>{week.label}</dt><dd>{week.value === null ? '—' : formatKpi(week.value)}</dd></div>
      )}</dl>}
      {series.leadTimeBuckets && <dl className="owner-kpi-buckets">{series.leadTimeBuckets.map(bucket =>
        <div key={bucket.label}><dt>{bucket.label}</dt><dd>{bucket.value}</dd></div>
      )}</dl>}
      {series.breakdown?.map(line => <p key={line} className="owner-kpi-breakdown">{line}</p>)}
    </>}
  </ListItem>
}

/** Below the Atelier Owner's KPI: work still being scored or failing to be. */
function AtelierNotes({ board }: { board: OwnerScoreboard }) {
  useUiLocale()
  const pending = board.kpi!.coverage.pending + board.kpi!.coverage.waiting, failed = board.kpi!.coverage.failed
  return <>
    {pending > 0 && <p className="owner-kpi-note" role="status">{pending} {uiText("件完成的工作還在評點，數字之後會更新。")}</p>}
    {failed > 0 && <p className="owner-kpi-note" data-state="failed" role="status">{failed} {uiText("件完成的工作評點失敗，每天重試一次；在那之前不計點數。")}</p>}
  </>
}

/** Calendar x axis (missing days leave gaps, never interpolated), three y ticks, target as a dashed line. */
function KpiChart({ series }: { series: KpiSeries }) {
  const svg = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(268)
  useEffect(() => {
    const element = svg.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => { const measured = entries[0]?.contentRect.width; if (measured > 0) setWidth(measured) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const values = series.points.flatMap(point => point.value === null ? [] : [point.value])
  const ticks = kpiTicks(series.scale ? [...series.scale] : series.target === null ? values : [...values, series.target], Boolean(series.scale))
  const low = ticks[0], high = ticks.at(-1)!
  const x = (index: number) => LEFT + index * (width - LEFT - RIGHT) / Math.max(1, series.points.length - 1)
  const y = (value: number) => TOP + (high - value) * (HEIGHT - TOP - BOTTOM) / (high - low)
  const segments: Array<Array<{ index: number; value: number }>> = [[]]
  series.points.forEach((point, index) => { if (point.value === null) segments.push([]); else segments.at(-1)!.push({ index, value: point.value }) })
  const last = series.points.length - 1, middle = Math.floor(last / 2)
  return <svg ref={svg} className="owner-kpi-svg" viewBox={`0 0 ${width} ${HEIGHT}`} style={{ height: HEIGHT }} aria-hidden="true" focusable="false">
    {series.weekBands && weekBands(series.points.map(point => point.date)).map(([from, to]) => <rect key={from} className="owner-kpi-week"
      x={Math.max(LEFT, x(from - 0.5))} width={Math.min(width - RIGHT, x(to + 0.5)) - Math.max(LEFT, x(from - 0.5))} y={TOP} height={HEIGHT - TOP - BOTTOM}/>)}
    {ticks.map(tick => <g key={tick}><line className="owner-kpi-grid" x1={LEFT} x2={width - RIGHT} y1={y(tick)} y2={y(tick)}/><text x={LEFT - 6} y={y(tick) + 4} textAnchor="end">{formatKpi(tick)}</text></g>)}
    {series.target !== null && <line className="owner-kpi-target" x1={LEFT} x2={width - RIGHT} y1={y(series.target)} y2={y(series.target)}/>}
    {[0, middle, last].map(index => <text key={index} className="owner-kpi-date" x={x(index)} y={HEIGHT - 4} textAnchor={index === 0 ? 'start' : index === last ? 'end' : 'middle'}>{shortDate(series.points[index].date)}</text>)}
    {segments.filter(segment => segment.length).map((segment, index) => <g key={index}>
      {segment.length > 1 && <polyline className="owner-kpi-line" points={segment.map(point => `${x(point.index)},${y(point.value)}`).join(' ')}/>}
      {segment.filter(point => segment.length === 1 || point.index === last).map(point => <circle key={point.index} className="owner-kpi-point" cx={x(point.index)} cy={y(point.value)} r={point.index === last ? 3.5 : 2.5}/>)}
    </g>)}
  </svg>
}

/** Index ranges of every other Monday-start week, counted back from the newest week so the current one is plain. */
export function weekBands(dates: string[]): Array<[number, number]> {
  const bands: Array<[number, number]> = []
  let week = 0, start = dates.length - 1
  for (let index = dates.length - 1; index >= 0; index--) {
    const monday = new Date(`${dates[index]}T00:00:00Z`).getUTCDay() === 1
    if (monday || index === 0) { if (week % 2 === 1) bands.push([index, start]); week++; start = index - 1 }
  }
  return bands.reverse()
}

/** Round y ticks (1/2/2.5/5 × 10ⁿ steps, two to four intervals) covering the values, lowest first.
 * A fixed scale keeps its ends; a flat series still gets a visible band. */
export function kpiTicks(values: number[], fixed = false): number[] {
  let low = Math.min(...values), high = Math.max(...values)
  if (fixed) return [low, (low + high) / 2, high]
  if (high === low) { if (low >= 0) low = 0; else high = 0; if (high === low) high = 1 }
  const raw = (high - low) / 2, magnitude = 10 ** Math.floor(Math.log10(raw)), norm = raw / magnitude
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * magnitude
  const start = Math.floor(low / step), end = Math.ceil(high / step)
  // Snap away float noise (0.1 + 0.2) so labels read as typed.
  return Array.from({ length: Math.max(1, end - start) + 1 }, (_, index) => Number(((start + index) * step).toPrecision(12)))
}
