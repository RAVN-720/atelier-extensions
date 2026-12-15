import { EmptyState, List, ListItem } from '../../../view-ui/Layout'
import type {OwnerMetric} from '@atelier-shared/contracts/owners'
import {MetricSparkline,metricToday} from './MetricSparkline'
const number = (value:number)=>Number.isInteger(value)?String(value):value.toFixed(1)
export function ProfileMetrics({metrics,retired=[]}:{metrics:OwnerMetric[];retired?:OwnerMetric[]}){return <><section><h3 className="section-label">指標</h3>{metrics.length?<List className="owner-metrics" aria-label="指標">{metrics.map(metric=><MetricRow key={metric.id} metric={metric}/>)}</List>:<EmptyState className="owner-profile-note">還沒有指標。</EmptyState>}</section>{retired.length>0&&<section><h3 className="section-label">過去的指標</h3><p className="owner-profile-note">已停止採樣，只供查閱歷史。</p><List className="owner-metrics" aria-label="過去的指標">{retired.map(metric=><MetricRow key={metric.id} metric={metric}/>)}</List></section>}</>}
function MetricRow({ metric }: { metric: OwnerMetric }) {
  const today = metricToday(metric)
  const retired = metric.status === 'retired'
  const dateLabel = retired ? metric.samples.at(-1)?.date ?? '最近' : '今日'
  return <ListItem className="owner-metric" aria-label={metric.label}>
    <span className="owner-metric-label">{metric.label}</span>
    <MetricSparkline metric={metric}/>
    <span className="owner-metric-values">
      {today.value !== null ? <strong>{dateLabel} {number(today.value)}</strong> : <strong data-state="failed" title={today.error}>{dateLabel} {today.error ? '量測失敗' : '尚無資料'}</strong>}
      {!retired && metric.target !== null && <small>目標 {number(metric.target)}</small>}
    </span>
    {metric.kind === 'probe' && metric.script && <pre className="owner-probe-script" aria-label={`${metric.label}的腳本`}><code>{metric.script}</code></pre>}
  </ListItem>
}
