import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { EmptyState, List, ListItem } from '../../../view-ui/Layout'
import type {OwnerMetric} from '@atelier-shared/contracts/owners'
import {MetricSparkline,metricToday} from './MetricSparkline'
const number = (value:number)=>Number.isInteger(value)?String(value):value.toFixed(1)
export function ProfileMetrics({metrics,retired=[]}:{metrics:OwnerMetric[];retired?:OwnerMetric[]}){
  useUiLocale()
  return <><section><h3 className="section-label">{uiText("指標")}</h3>{metrics.length?<List className="owner-metrics" aria-label={uiText("指標")}>{metrics.map(metric=><MetricRow key={metric.id} metric={metric}/>)}</List>:<EmptyState className="owner-profile-note">{uiText("還沒有指標。")}</EmptyState>}</section>{retired.length>0&&<section><h3 className="section-label">{uiText("過去的指標")}</h3><p className="owner-profile-note">{uiText("已停止採樣，只供查閱歷史。")}</p><List className="owner-metrics" aria-label={uiText("過去的指標")}>{retired.map(metric=><MetricRow key={metric.id} metric={metric}/>)}</List></section>}</>}
function MetricRow({ metric }: { metric: OwnerMetric }) {
  useUiLocale()
  const today = metricToday(metric)
  const retired = metric.status === 'retired'
  const dateLabel = retired ? metric.samples.at(-1)?.date ?? uiText('最近') : uiText('今日')
  return <ListItem data-append-key={metric.id} className="owner-metric" aria-label={metric.label}>
    <span className="owner-metric-label">{metric.label}</span>
    <MetricSparkline metric={metric}/>
    <span className="owner-metric-values">
      {today.value !== null ? <strong>{dateLabel} {number(today.value)}</strong> : <strong data-state="failed" title={today.error}>{dateLabel} {today.error ? uiText('量測失敗') : uiText('尚無資料')}</strong>}
      {!retired && metric.target !== null && <small>{uiText("目標")} {number(metric.target)}</small>}
    </span>
    {metric.kind === 'probe' && metric.script && <pre className="owner-probe-script" aria-label={msg`${metric.label}的腳本`}><code>{metric.script}</code></pre>}
  </ListItem>
}
