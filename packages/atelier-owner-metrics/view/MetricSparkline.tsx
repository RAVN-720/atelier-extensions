import viewCatalog from '../messages.compiled.json'
import { compiledMessages } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import type { OwnerMetric } from '@atelier-shared/contracts/owners'

const WIDTH = 120, HEIGHT = 32, PAD = 3

/** Fourteen-day line for one owner metric, with the target as a dashed line. Gaps (failed samples) break the line. */
export function MetricSparkline({ metric }: { metric: OwnerMetric }) {
  const values = metric.samples.map(sample => sample.value)
  const known = values.filter((value): value is number => value !== null)
  if (!known.length) return null
  const all = metric.target === null ? known : [...known, metric.target]
  const low = Math.min(...all), high = Math.max(...all), span = high - low || 1
  const x = (index: number) => PAD + index * (WIDTH - PAD * 2) / Math.max(1, values.length - 1)
  const y = (value: number) => HEIGHT - PAD - (value - low) * (HEIGHT - PAD * 2) / span
  const segments: string[][] = [[]]
  values.forEach((value, index) => { if (value === null) segments.push([]); else segments.at(-1)!.push(`${x(index)},${y(value)}`) })
  const lastIndex = values.length - 1 - [...values].reverse().findIndex(value => value !== null)
  return <svg className="owner-sparkline" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true" focusable="false" data-direction={metric.direction}>
    {metric.target !== null && <line className="owner-sparkline-target" x1={PAD} x2={WIDTH - PAD} y1={y(metric.target)} y2={y(metric.target)}/>}
    {segments.filter(points => points.length).map((points, index) => points.length > 1
      ? <polyline key={index} className="owner-sparkline-line" points={points.join(' ')}/>
      : <circle key={index} className="owner-sparkline-point" cx={points[0].split(',')[0]} cy={points[0].split(',')[1]} r={1.5}/>)}
    <circle className="owner-sparkline-today" cx={x(lastIndex)} cy={y(values[lastIndex]!)} r={2.5}/>
  </svg>
}

/** Today's reading: the last sample, or why it is missing. */
export function metricToday(metric: OwnerMetric): { value: number | null; error?: string } {
  const last = metric.samples.at(-1)
  return last ? { value: last.value, error: last.value === null ? last.error ?? uiText('量測失敗') : undefined } : { value: null }
}
