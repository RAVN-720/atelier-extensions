import { Pressable } from '../../../../view-ui/Controls'
import { useState } from 'react'
import { messages, useLocale } from '../../../../view-ui/i18n'
import type { DeliveryDay } from '../../src/efficiency/calibration'
import { tokens } from './format'
import './delivery-trend.css'

const { t, msg } = messages({
  '每交付一點用掉的 token': 'Tokens per delivered point',
  '每根柱子以近 7 天的用量除以實際交付點數，滿 5 件才顯示。交付點數依成果評分，與上方估點分開計算。': 'Each date covers 7 days of task usage and net delivered points. Delivery points are assessed separately from intake scores. At least 5 credited deliveries are required.',
  '{0} 件 · {1} 點': '{0} deliveries · {1} pts',
  '樣本不足': 'Insufficient data'
})

export function DeliveryTrend({ trend }: { trend?: DeliveryDay[] }) {
  const locale = useLocale()
  const [selected, select] = useState<number>()
  if (!trend?.length) return null
  const current = trend.find(row => row.at === selected) ?? trend[trend.length - 1]
  const max = Math.max(...trend.map(row => row.perPoint ?? 0), 1)
  const date = new Intl.DateTimeFormat(locale, {month:'numeric', day:'numeric'})
  const label = (row:DeliveryDay) => date.format(row.at)
  const value = (row:DeliveryDay) => row.perPoint == null ? t('樣本不足') : tokens(row.perPoint)
  return <div data-part="delivery-trend" className="delivery-trend">
    <div className="delivery-readout">
      <strong>{t('每交付一點用掉的 token')}</strong>
      <span>{label(current)} · {msg`${current.tasks} 件 · ${current.points} 點`}</span>
      <strong>{value(current)}</strong>
    </div>
    <div className="delivery-bars" role="group" aria-label={t('每交付一點用掉的 token')} onPointerLeave={() => select(undefined)}>
      {trend.map(row => <Pressable key={row.at} type="button" aria-pressed={row === current}
        aria-label={label(row) + ' · ' + value(row)} onFocus={() => select(row.at)}
        onPointerEnter={() => select(row.at)} onClick={() => select(row.at)}>
        <span style={{height: row.perPoint == null ? 0 : Math.max(2,100*row.perPoint/max) + '%'}} />
      </Pressable>)}
    </div>
    <div className="delivery-dates"><span>{label(trend[0])}</span><span>{label(trend[trend.length-1])}</span></div>
    <p className="page-subtitle">{t('每根柱子以近 7 天的用量除以實際交付點數，滿 5 件才顯示。交付點數依成果評分，與上方估點分開計算。')}</p>
  </div>
}
