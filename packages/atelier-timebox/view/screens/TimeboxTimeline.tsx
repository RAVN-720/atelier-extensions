import { Pressable } from '../../../../view-ui/Controls'
import { PageHeader } from '../../../../view-ui/Layout'
import type { ReactNode } from 'react'
import type { DayBlock, DayPlan, TimeboxNow } from '../../src/shared/contracts/timebox'
import { blockName, dateLabel, duration, minuteOfDay } from '../client/timebox-format'
import { planSummary } from '../client/timebox-live'
import { DayAxis } from './DayAxis'
import './timebox.css'

type Props = {
  plan: DayPlan
  now?: TimeboxNow
  /** Host clock, epoch ms. */
  at: number
  /** The plan is today's: draws the now line. */
  today: boolean
  onReport: () => void
  headerEnd?: ReactNode
  /** A `routine` block opens its checklist. */
  onOpenRoutine?: (block: DayBlock) => void
  /** Cards pinned above the axis (a routine in progress). */
  pinned?: ReactNode
}

/** Screens 2 and 6: today on one axis, the moved-to-tomorrow list and the report entry.
 * After an early finish the freed gap shows on the axis and nothing else moves. */
export function TimeboxTimeline({ plan, now, at, today, onReport, headerEnd, onOpenRoutine, pinned }: Props) {
  const minute = today ? minuteOfDay(at) : null
  const early = now?.state === 'earlyDone' && now.block && now.block.finishedAt ? now.block : null
  const freed = early && now?.freeUntil != null ? Math.round(now.freeUntil - minuteOfDay(early.finishedAt!)) : null
  const subtitle = early && early.earlyMinutes
    ? `${blockName(early)} 提早 ${early.earlyMinutes} 分完成${freed && freed > 0 ? `，空出 ${duration(freed)}` : ''}`
    : planSummary(plan)
  return <section className="tb-screen tb-timeline" aria-label={today ? '今天的時間軸' : `${dateLabel(plan.date)} 的時間軸`}>
    <PageHeader className="tb-head">
      <div className="tb-title-row"><h1>{today ? '今天' : dateLabel(plan.date)}</h1><span className="tb-date">{dateLabel(plan.date)}</span>{headerEnd}</div>
      <p className="tb-sub">{subtitle}</p>
    </PageHeader>
    {pinned}
    <DayAxis plan={plan} minute={minute} at={at} now={today ? now : undefined} variant="clock" onOpenRoutine={onOpenRoutine}/>
    {plan.movedToTomorrow.length > 0 && <div className="tb-moved">
      <span className="tb-section-label">移到明天</span>
      {plan.movedToTomorrow.map(item => <div key={item.id} className="tb-moved-row"><strong>{item.title}</strong><span>{item.estimateMinutes} 分 · {item.reason}</span></div>)}
    </div>}
    {today && <div className="tb-footer"><Pressable type="button" className="tb-button" data-primary data-block onClick={onReport}>回報延誤或插件事</Pressable></div>}
  </section>
}
