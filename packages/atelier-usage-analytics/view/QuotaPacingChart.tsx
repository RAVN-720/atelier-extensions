import { useLocale } from '../../../view-ui/catalog'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { QuotaPacingHour } from '@atelier-shared/contracts/system'

/** One hourly series of the pacing view; every chart in the view shares the same hours. */
export interface PacingSeries {
  id: 'burn' | 'tasks' | 'points' | 'tokens'
  label: string
  value: (hour: QuotaPacingHour) => number | null
  format: (value: number) => string
}

const TOP = 14, BOTTOM = 22, LEFT = 4, RIGHT = 4
const localHour = (at: number) => new Date(at).getHours()
// Axis labels are short digits at the 12px axis size: about 7px a character, 10px apart at least.
const CHAR_WIDTH = 7, LABEL_GAP = 10

/** A round axis top: 1, 2, 5 or 10 times a power of ten, at least the largest value. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  return ([1, 2, 5, 10].find(step => step * power >= value) ?? 10) * power
}

/**
 * The axis labels that fit side by side: left to right, a label is drawn only
 * when it clears the last one drawn, so a narrow chart (a phone) thins them
 * instead of running them together. Edge labels hug the chart's sides.
 */
export function fitTicks(candidates: Array<{ x: number; label: string }>, width: number): Array<{ x: number; label: string; anchor: 'start' | 'middle' | 'end' }> {
  const kept: Array<{ x: number; label: string; anchor: 'start' | 'middle' | 'end' }> = []
  let clear = -Infinity
  for (const { x, label } of candidates) {
    const size = label.length * CHAR_WIDTH
    const anchor = x - size / 2 < 0 ? 'start' : x + size / 2 > width ? 'end' : 'middle'
    const left = anchor === 'start' ? x : anchor === 'end' ? x - size : x - size / 2
    if (left < clear) continue
    kept.push({ x, label, anchor })
    clear = left + size + LABEL_GAP
  }
  return kept
}

/** Runs of consecutive hours with a value, so a missing hour breaks the line instead of bridging it. */
function segments(values: Array<number | null>): Array<Array<{ index: number; value: number }>> {
  const runs: Array<Array<{ index: number; value: number }>> = []
  values.forEach((value, index) => {
    if (value === null) return
    const last = runs.at(-1)
    if (last && last.at(-1)!.index === index - 1) last.push({ index, value })
    else runs.push([{ index, value }])
  })
  return runs
}

/**
 * One hourly line on its own axis. Hover is shared: the parent keeps the
 * hovered hour so every chart in the view draws the same crosshair. A tap
 * keeps its hour after the finger lifts (touch fires a leave on lift).
 */
export function QuotaPacingChart({ series, hours, reference, alarmSince, hovered, onHover, axis, compact = false }: {
  series: PacingSeries
  hours: QuotaPacingHour[]
  /** A dashed reference line on the same axis (the sustainable rate). */
  reference?: (hour: QuotaPacingHour) => number | null
  alarmSince?: number | null
  hovered: number | null
  onHover: (index: number | null) => void
  /** Draws the hour labels under this chart. */
  axis: boolean
  compact?: boolean
}) {
  const locale = useLocale()
  const hourLabel = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format
  const dayLabel = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }).format
  const svg = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(360)
  useEffect(() => {
    const element = svg.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      const measured = entries[0]?.contentRect.width
      if (measured > 0) setWidth(measured)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const values = hours.map(series.value)
  const references = reference ? hours.map(reference) : []
  const max = niceMax(Math.max(0, ...values.map(value => value ?? 0), ...references.map(value => value ?? 0)))
  const plotBottom = compact ? 70 : 132
  const height = plotBottom + (axis ? BOTTOM : 6)
  const step = (width - LEFT - RIGHT) / Math.max(1, hours.length - 1)
  const x = (index: number) => LEFT + index * step
  const y = (value: number) => TOP + (1 - value / max) * (plotBottom - TOP)
  const line = (points: Array<{ index: number; value: number }>) => points.map(point => `${x(point.index).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ')
  const alarmIndex = alarmSince == null ? -1 : hours.findIndex(hour => hour.at + 3_600_000 > alarmSince)
  const daily = hours.length > 24
  // Ticks every 6 hours over a day; at local midnight over a week.
  const ticks = fitTicks(hours.flatMap((hour, index) => (daily ? localHour(hour.at) === 0 : localHour(hour.at) % 6 === 0)
    ? [{ x: x(index), label: daily ? dayLabel(hour.at) : hourLabel(hour.at) }] : []), width)
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const scale = width / Math.max(1, box.width)
    onHover(Math.max(0, Math.min(hours.length - 1, Math.round(((event.clientX - box.left) * scale - LEFT) / step))))
  }
  return <svg ref={svg} className="quota-pacing-svg" data-series={series.id} viewBox={`0 0 ${width} ${height}`} style={{ height }} aria-hidden="true" focusable="false"
    onPointerMove={move} onPointerDown={move} onPointerLeave={event => { if (event.pointerType !== 'touch') onHover(null) }}>
    {alarmIndex >= 0 && <rect className="quota-pacing-alarm-band" x={x(alarmIndex) - step / 2} y={TOP} width={Math.max(step, x(hours.length - 1) - x(alarmIndex) + step / 2)} height={plotBottom - TOP}/>}
    {[0, 0.5, 1].map(ratio => <line key={ratio} className="quota-pacing-grid" x1={LEFT} x2={width - RIGHT} y1={y(max * ratio)} y2={y(max * ratio)}/>)}
    {/* The axis top sits on the left above its gridline, away from the panel's value on the right. */}
    <text className="quota-pacing-max" x={LEFT} y={TOP - 4}>{series.format(max)}</text>
    {segments(references).map((points, index) => <polyline key={index} className="quota-pacing-reference" points={line(points)}/>)}
    {segments(values).map((points, index) => points.length === 1
      ? <circle key={index} className="quota-pacing-dot" cx={x(points[0].index)} cy={y(points[0].value)} r={2.5}/>
      : <polyline key={index} className="quota-pacing-line" points={line(points)}/>)}
    {hovered !== null && <line className="quota-pacing-crosshair" x1={x(hovered)} x2={x(hovered)} y1={TOP} y2={plotBottom}/>}
    {hovered !== null && values[hovered] !== null && <circle className="quota-pacing-hover-dot" cx={x(hovered)} cy={y(values[hovered]!)} r={4}/>}
    {axis && ticks.map(tick => <text key={tick.x} className="quota-pacing-tick" x={tick.x} y={height - 6} textAnchor={tick.anchor}>{tick.label}</text>)}
  </svg>
}
