import { forwardRef, type CSSProperties, type ReactNode } from 'react'
import { Calendar, Check } from 'lucide-react'
import type { DayBlock, DayPlan, TimeboxNow } from '../../src/shared/contracts/timebox'
import { blockTitle, calendarHour, calendarRange, calendarTime, clock, clockRange, duration, fragmentCountLabel } from '../client/timebox-format'
import { dayAxis, placeBlocks, type AxisRange, type PlacedBlock } from '../client/timebox-live'
import { BlockProgress, StaleMark } from './TimeboxParts'
import { RoutineBlockContent } from './TimeboxRoutines'
import './timebox.css'

/** Pixels per minute: one hour is 60px, as on the canvas. */
const PX = 1

export type AxisVariant = 'clock' | 'calendar'

/** Opt-in marks the overlay's editing calendar draws on a block. Everything is optional; without
 * `decorate` the axis renders exactly as before. */
export interface AxisDecoration {
  /** `data-mark` on the block, for the host's styles (added, rest, moved, resizing, dim, hidden…). */
  mark?: string
  /** Replaces the title text (「休息 15 分」). */
  title?: string
  /** Replaces the time text; '' hides it. */
  time?: string
  /** End of the title line: ⊕, ↶ 原 3:10, +1, the repeat icon. */
  badge?: ReactNode
  /** After the time: priority and deadline icons. */
  meta?: ReactNode
  /** A line under the time (why it was placed there). */
  note?: string | null
  /** Smallest drawn height in px (default 20). */
  minHeight?: number
  /** Inside the block after its content: a hit button, edge handles. */
  extra?: ReactNode
  /** Overlapping blocks side by side: this block's column and the group's column count (`data-cols`, for the host's styles). */
  columns?: { index: number; count: number }
}

type Props = {
  plan: DayPlan
  /** The clock on this day's axis (today only), fractional minutes; null hides the now line. */
  minute: number | null
  /** Host clock, epoch ms, for staleness. */
  at: number
  now?: TimeboxNow
  /** clock: the phone timeline (09:00 labels). calendar: the overlay day panel (Google Calendar day view). */
  variant: AxisVariant
  /** Opt-in: per-block marks and controls (overlay day panel). */
  decorate?: (block: DayBlock) => AxisDecoration | undefined
  /** Opt-in: layers drawn inside the axis above the blocks (a ghost, a live time label, a popover). */
  children?: ReactNode
  /** Opt-in: 'day' spans 0:00–24:00 (overlay day panel). Default: the working day and its blocks. */
  range?: AxisRange
  /** Accessible name of the axis (default 今天的行程). */
  label?: string
  /** Opt-in: a `routine` block becomes a button that opens its checklist. */
  onOpenRoutine?: (block: DayBlock) => void
}

/**
 * Meetings, focus boxes and fragment blocks on one hour axis with a now line.
 * Palette: current = accent tint with accent ring, upcoming focus = surface,
 * fragments = sky tint, meetings and breaks = canvas-deep, done = sage tint.
 */
export const DayAxis = forwardRef<HTMLDivElement, Props>(function DayAxis({ plan, minute, at, now, variant, decorate, children, range = 'plan', label = '今天的行程', onOpenRoutine }, ref) {
  const axis = dayAxis(plan, variant === 'calendar', range)
  const hours: number[] = []
  for (let hour = axis.start / 60; hour * 60 <= axis.end; hour++) hours.push(hour)
  const placed = placeBlocks(plan, minute)
  const showNow = minute !== null && minute >= axis.start && minute <= axis.end
  const nowTop = showNow ? Math.round((minute! - axis.start) * PX) : 0
  const height = (axis.end - axis.start) * PX
  return <div ref={ref} className="tb-axis" data-variant={variant} data-range={range === 'day' ? 'day' : undefined} style={{ '--tb-axis-height': `${height}px` } as CSSProperties} role="list" aria-label={label}>
    {hours.map(hour => {
      const top = (hour * 60 - axis.start) * PX
      // The now label takes the gutter where it would collide with an hour label; a whole day's closing midnight has none.
      const hidden = (showNow && Math.abs(top - nowTop) < 14) || (range === 'day' && hour >= 24)
      return <div key={hour} className="tb-hour" style={{ top }} aria-hidden="true">
        {!hidden && <span>{variant === 'calendar' ? calendarHour(hour) : clock(hour * 60)}</span>}<i/>
      </div>
    })}
    {placed.map(entry => <AxisBlock key={entry.block.id} entry={entry} axisStart={axis.start} minute={minute} at={at} now={now} variant={variant} decoration={decorate?.(entry.block)} onOpenRoutine={onOpenRoutine}/>)}
    {showNow && <div className="tb-now" style={{ top: nowTop }} aria-hidden="true"><span>{clock(minute!)}</span><i/><b/></div>}
    {children}
  </div>
})

const meetingLike = (block: DayBlock) => block.kind === 'meeting' || block.kind === 'break'

function AxisBlock({ entry, axisStart, minute, at, now, variant, decoration: deco, onOpenRoutine }: { entry: PlacedBlock; axisStart: number; minute: number | null; at: number; now?: TimeboxNow; variant: AxisVariant; decoration?: AxisDecoration; onOpenRoutine?: (block: DayBlock) => void }) {
  const { block, start, end, freed } = entry
  const top = (start - axisStart) * PX + 1
  // A routine block is one row with its pips; a short routine still gets room for them.
  const height = Math.max(deco?.minHeight ?? (block.kind === 'routine' ? 24 : 20), (end - start) * PX - 2)
  const calendar = variant === 'calendar'
  const range = calendar ? (end - start <= 30 && block.kind === 'fragment' && block.status === 'done' ? calendarTime(start) : calendarRange(start, end)) : clockRange(start, end)
  const status = freed ? 'freed' : block.status
  const current = block.status === 'current'
  const tall = height >= (calendar ? 44 : 56)
  const style = { top, height } as CSSProperties
  const title = deco?.title ?? (block.kind === 'fragment' && calendar && block.status !== 'done' ? fragmentCountLabel(block.fragmentIds.length) : blockTitle(block))
  const done = block.status === 'done'
  const early = done && (block.earlyMinutes ?? 0) > 0 ? block.earlyMinutes! : null
  // Two lines (title over times) on the calendar when there is room; the phone keeps one row except for a long finished box.
  const column = tall && block.kind !== 'free' && (calendar || (done && block.kind === 'focus' && early === null))
  const columns = deco?.columns
  if (columns) Object.assign(style, { '--tb-col': columns.index, '--tb-cols': columns.count })
  const common = { className: 'tb-block', 'data-kind': block.kind, 'data-status': status, 'data-tall': column || undefined, 'data-mark': deco?.mark,
    'data-cols': columns ? columns.count : undefined, style, role: 'listitem' as const }
  const badge = deco?.badge ? <span className="tb-block-badge">{deco.badge}</span> : null
  const note = deco?.note ? <span className="tb-block-note">{deco.note}</span> : null

  if (block.kind === 'routine') {
    return <div {...common} data-tall={undefined}>
      <RoutineBlockContent block={block} onOpen={onOpenRoutine}/>
      {deco?.extra}
    </div>
  }

  if (current && (block.kind === 'focus' || block.kind === 'fragment')) {
    const live = now?.block?.id === block.id ? now : undefined
    const left = live?.minutesLeft ?? (minute === null ? null : Math.max(0, Math.ceil(block.end - minute)))
    const overrun = live?.state === 'overrun' ? live.overrunMinutes : null
    const held = block.kind === 'focus' ? live?.heldFragmentCount ?? 0 : 0
    const detail = calendar
      ? `${calendarRange(block.start, block.end)} · ${block.kind === 'focus' ? '專注中' : '零碎'}`
      : [clockRange(block.start, block.end), block.kind === 'focus' ? '專注' : '零碎', ...(held > 0 ? [`${held} 件零碎在等`] : [])].join(' · ')
    return <div {...common} data-tall>
      <div className="tb-block-top"><strong>{title}</strong><span className="tb-left" data-overrun={overrun !== null || undefined}>{overrun !== null ? `超時 +${overrun} 分` : left === null ? '' : left === 0 ? '時間到' : `剩 ${left} 分`}</span></div>
      <span className="tb-block-detail">{detail}</span>
      {minute !== null && <BlockProgress start={block.start} end={block.end} minute={minute}/>}
      {deco?.extra}
    </div>
  }

  if (block.kind === 'free') {
    return <div {...common}>
      <span className="tb-block-title">{freed ? `空出 ${duration(end - start)} · 由你決定` : `空檔 ${duration(end - start)}`}</span>
      <span className="tb-block-time">{range}</span>
    </div>
  }

  const icon = done ? <Check size={calendar ? 12 : 14} strokeWidth={2.4} role="img" aria-label="完成"/>
    : block.kind === 'meeting' ? <Calendar size={calendar ? 12 : 14} role="img" aria-label="會議"/> : null
  const nextAfterEarly = now?.state === 'earlyDone' && now.next?.id === block.id
  // Phone rows lead with the start time for short items, as the canvas does.
  const time = deco?.time ?? (!calendar && !tall && (block.kind === 'fragment' || (block.kind === 'meeting' && end - start <= 30)) ? clock(start)
    : nextAfterEarly ? `${range} · 沒有提前` : range)

  if (column && !calendar) {
    return <div {...common}>
      <span className="tb-block-title">{icon}{title}</span>
      <span className="tb-block-detail">{range} · {block.extendedMinutes ? `延長 ${block.extendedMinutes} 分後完成` : '完成'}</span>
    </div>
  }
  if (column) {
    return <div {...common}>
      <span className="tb-block-title">{icon}{title}</span>
      {badge}
      <span className="tb-block-detail">{time}{deco?.meta}</span>
      {note}
      {deco?.extra}
    </div>
  }
  return <div {...common}>
    {icon}
    <span className="tb-block-title" data-quiet={meetingLike(block) || undefined}>{title}</span>
    {early !== null && <span className="tb-early">提早 {early} 分</span>}
    {badge}
    {block.kind === 'fragment' && !done && <StaleMark since={block.oldestWaitingSince} now={at} chipsOnly/>}
    {time && <span className="tb-block-time">{time}</span>}
    {note}
    {deco?.extra}
  </div>
}
