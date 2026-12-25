import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { List, ListItem } from '../../../../../../../../view-ui/Layout'
import { ArrowRight, TrendingDown, TrendingUp } from 'lucide-react'
import type { BlockOf } from '../../../../shared/page-blocks'
import { HIDDEN } from './blocks-env'
import { Field } from './fields'

const formatValue = (value: string | number) => typeof value === 'number' ? value.toLocaleString(getLocale(), { maximumFractionDigits: 2 }) : value
const numeric = (value: string | number) => typeof value === 'number' ? value : Number(String(value).replace(/[,%\s]/g, ''))

export function MetricsBlock({ block }: { block: BlockOf<'metrics'> }) {
  return <List className="bk-metrics">{block.items.slice(0, 6).map((item, index) => <ListItem key={index}>
    <Field at={`items.${index}.label`} mode="line" className="bk-metric-label" value={item.label}/>
    <span className="bk-metric-value">{formatValue(item.value)}{item.unit && <small> {item.unit}</small>}</span>
    {item.note && <Field at={`items.${index}.note`} mode="line" className="bk-metric-note" value={item.note}/>}
  </ListItem>)}</List>
}

/** Before → after. Direction is an arrow; better or worse is the pill's colour and its word, never colour alone. */
export function DeltaBlock({ block }: { block: BlockOf<'delta'> }) {
  useUiLocale()
  const before = numeric(block.before.value), after = numeric(block.after.value)
  const comparable = Number.isFinite(before) && Number.isFinite(after)
  const direction = comparable && after !== before ? (after > before ? 'up' : 'down') : null
  const change = block.change ?? (comparable && before !== 0 ? `${after > before ? '+' : ''}${Math.round(((after - before) / Math.abs(before)) * 100)}%` : '')
  const Trend = direction === 'up' ? TrendingUp : TrendingDown
  const verdict = block.good === undefined ? null : block.good ? uiText('較好') : uiText('較差')
  return <div className="bk-delta" aria-label={block.label}>
    <div className="bk-delta-side"><Field at="before.label" mode="line" value={block.before.label}/><b data-was="true">{formatValue(block.before.value)}</b></div>
    <ArrowRight className="bk-delta-arrow" size={28} aria-hidden="true"/>
    <div className="bk-delta-side"><Field at="after.label" mode="line" value={block.after.label}/><b>{formatValue(block.after.value)}</b></div>
    <span className="bk-delta-change" data-good={block.good === undefined ? undefined : String(block.good)}>
      {direction && <Trend size={16} aria-hidden="true"/>}
      {direction && <span className={HIDDEN}>{direction === 'up' ? uiText('上升') : uiText('下降')}</span>}
      <span><Field at="label" mode="line" value={block.label}/>{change && ' '}{change && (block.change ? <Field at="change" mode="line" value={block.change}/> : change)}</span>
      {verdict && <small>{verdict}</small>}
    </span>
  </div>
}

export function BarsBlock({ block }: { block: BlockOf<'bars'> }) {
  const items = block.items.slice(0, 30), max = block.max ?? Math.max(0, ...items.map(item => item.value))
  return <figure className="bk-chart bk-bars">
    {block.title && <figcaption><Field at="title" mode="line" value={block.title}/></figcaption>}
    <List>{items.map((item, index) => {
      const share = max > 0 ? Math.max(0, Math.min(1, item.value / max)) : 0
      return <ListItem key={index}>
        <Field at={`items.${index}.label`} mode="line" className="bk-bar-label" value={item.label}/>
        <svg className="bk-bar" role="img" aria-label={`${item.label} ${formatValue(item.value)}${block.unit ?? ''}`} width="100%" height="18" preserveAspectRatio="none">
          <rect className="bk-track" width="100%" height="18" rx="4"/>
          {share > 0 && <rect className="bk-fill" width={`${share * 100}%`} height="18" rx="4"/>}
        </svg>
        <span className="bk-bar-value">{formatValue(item.value)}{block.unit && <small>{block.unit}</small>}</span>
      </ListItem>
    })}</List>
  </figure>
}

export function ShareBlock({ block }: { block: BlockOf<'share'> }) {
  const share = block.total > 0 ? Math.max(0, Math.min(1, block.value / block.total)) : 0
  return <figure className="bk-chart bk-share">
    <figcaption><Field at="label" mode="line" value={block.label}/><span className="bk-share-value">{formatValue(block.value)} / {formatValue(block.total)}{block.unit && ` ${block.unit}`}<small>{Math.round(share * 1000) / 10}%</small></span></figcaption>
    <svg role="img" aria-label={`${block.label} ${Math.round(share * 1000) / 10}%`} width="100%" height="10" preserveAspectRatio="none">
      <rect className="bk-track" width="100%" height="10" rx="5"/>
      {share > 0 && <rect className="bk-fill" width={`${Math.max(share * 100, 1)}%`} height="10" rx="5"/>}
    </svg>
  </figure>
}

/** Tick values that read well: 0, 5, 10… rather than 0, 4.33, 8.67. */
function niceTicks(min: number, max: number, count = 4) {
  if (min === max) { max = min + 1 }
  const raw = (max - min) / count, power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(f => f * power).find(s => s >= raw) ?? raw
  const low = Math.floor(min / step) * step, high = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let value = low; value <= high + step / 2; value += step) ticks.push(Math.round(value * 1e6) / 1e6)
  return { low, high, ticks }
}

const W = 640, H = 200
export function LineBlock({ block }: { block: BlockOf<'line'> }) {
  useUiLocale()
  const series = block.series.slice(0, 4), points = Math.min(120, block.x.length, Math.max(0, ...series.map(entry => entry.values.length)))
  const values = series.flatMap(entry => entry.values.slice(0, points)).filter(Number.isFinite)
  const { low, high, ticks } = niceTicks(Math.min(0, ...values), Math.max(...values, 0))
  const xAt = (index: number) => points > 1 ? (index / (points - 1)) * W : W / 2
  const yAt = (value: number) => H - ((value - low) / (high - low || 1)) * H
  const labels = block.x.slice(0, points), every = Math.max(1, Math.ceil(labels.length / 8))
  return <figure className="bk-chart bk-line">
    {block.title && <figcaption><Field at="title" mode="line" value={block.title}/></figcaption>}
    {series.length > 1 && <List className="bk-legend">{series.map((entry, index) => <ListItem key={index} data-series={index + 1}><Field at={`series.${index}.name`} mode="line" value={entry.name}/></ListItem>)}</List>}
    <div className="bk-line-plot">
      <div className="bk-line-y" aria-hidden="true">{[...ticks].reverse().map(tick => <span key={tick}>{formatValue(tick)}</span>)}</div>
      <svg role="img" aria-label={msg`${block.title ?? uiText('折線圖')}：${series.map(entry => entry.name).join('、')}，${labels[0] ?? ''} 到 ${labels[labels.length - 1] ?? ''}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {ticks.map(tick => <line key={tick} className="bk-grid" x1="0" x2={W} y1={yAt(tick)} y2={yAt(tick)} vectorEffect="non-scaling-stroke"/>)}
        {series.map((entry, index) => <polyline key={index} className="bk-series" data-series={index + 1} vectorEffect="non-scaling-stroke"
          points={entry.values.slice(0, points).map((value, at) => Number.isFinite(value) ? `${xAt(at)},${yAt(value)}` : '').filter(Boolean).join(' ')}/>)}
      </svg>
      <div className="bk-line-x" aria-hidden="true">{labels.map((label, index) => <span key={index} style={{ left: `${points > 1 ? (index / (points - 1)) * 100 : 50}%` }} hidden={index % every !== 0 && index !== labels.length - 1}>{label}</span>)}</div>
    </div>
  </figure>
}
