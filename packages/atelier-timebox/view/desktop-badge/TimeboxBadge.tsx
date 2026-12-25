import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../view-ui/Controls'
import { forwardRef, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, Check, Timer } from 'lucide-react'
import type { DayBlock, FragmentItem, TimeboxNow } from '../../src/shared/contracts/timebox'
import type { WorkspaceClient } from '../client/transport'
import { useInputDraft } from '../client/useInputDraft'
import { blockName, blockTitle, clock, fragmentCountLabel, minuteOfDay, staleness } from '../client/timebox-format'
import type { TimeboxCommands } from '../client/useTimebox'
import { REPORT_DRAFT } from '../screens/TimeboxReport'
import { TextField } from '../../../../view-ui/TextField'

/** What the badge shows beyond the host's state: the user's own openings. */
export type BadgeMode = 'auto' | 'actions' | 'extend' | 'report'
export const EXTEND_CHOICES = [10, 20, 30, 60]

type Props = {
  client: WorkspaceClient
  now: TimeboxNow
  /** Host clock, epoch ms. */
  at: number
  mode: BadgeMode
  onMode: (mode: BadgeMode) => void
  commands: TimeboxCommands
  onComplete: (block: DayBlock) => void
  onExtend: (block: DayBlock, minutes: number) => void
  onReport: (text: string) => Promise<boolean>
  onStartNext: () => void
  onPullFragment: (fragment: FragmentItem) => void
  /** The pill opens today's calendar (toggles it in free time). */
  onOpenCalendar: () => void
  calendarOpen: boolean
}

const nextLabel = (block: DayBlock) => block.kind === 'fragment' ? fragmentCountLabel(block.fragmentIds.length) : blockTitle(block)

/** The overlay's timebox badge: one surface that is a pill at rest and a card when it asks something. */
export function TimeboxBadge(props: Props) {
  useUiLocale()
  const { now, mode, onMode, commands } = props
  const block = now.block
  const card = useRef<HTMLElement>(null)
  // Entering a card the user opened moves focus into it; Escape returns to the pill.
  useEffect(() => {
    if (mode === 'auto') return
    card.current?.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true })
  }, [mode])
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || mode === 'auto' || event.nativeEvent.isComposing) return
    event.preventDefault(); event.stopPropagation(); onMode('auto')
  }
  const focusBlock = block && block.kind === 'focus' ? block : null

  if (mode === 'report') return <ReportCard ref={card} {...props} onKeyDown={escape}/>
  if (mode === 'extend' && focusBlock) return <Card ref={card} tone="accent" label={uiText("還要多久")} onKeyDown={escape} wide>
    <span className="tbh-eyebrow">{blockTitle(focusBlock)} {uiText("· 還要多久？")}</span>
    <div className="tbh-actions">{EXTEND_CHOICES.map(minutes => <Pressable key={minutes} type="button" className="tbh-action" aria-disabled={Boolean(commands.busy) || undefined} onClick={() => { if (!commands.busy) props.onExtend(focusBlock, minutes) }}>{minutes} {uiText("分")}</Pressable>)}
      <Pressable type="button" className="tbh-action" data-quiet onClick={() => onMode('auto')}>{uiText("取消")}</Pressable></div>
    <Busy commands={commands} path="timebox.extend" text={uiText("正在重排今天剩下的時間…")}/>
  </Card>

  if (focusBlock && (now.state === 'timeUp' || now.state === 'overrun' || mode === 'actions')) {
    const over = now.state === 'overrun'
    const label = now.state === 'timeUp' ? msg`${blockTitle(focusBlock)} · 時間到` : null
    return <Card ref={card} tone={over ? 'butter' : now.state === 'timeUp' ? 'accent' : 'quiet'} label={label ?? `${blockTitle(focusBlock)}，${leftText(now)}`} onKeyDown={escape}>
      {label ? <strong className="tbh-card-title">{label}</strong> : <div className="tbh-line"><strong>{blockTitle(focusBlock)}</strong><i aria-hidden="true"/><b data-tone={over ? 'butter' : undefined}>{leftText(now)}</b>{now.heldFragmentCount > 0 && <em aria-label={msg`${now.heldFragmentCount} 件零碎工作在等`}>{now.heldFragmentCount}</em>}</div>}
      <div className="tbh-actions">
        <Pressable type="button" className="tbh-action" data-primary aria-disabled={Boolean(commands.busy) || undefined} onClick={() => { if (!commands.busy) props.onComplete(focusBlock) }}>{uiText("完成")}</Pressable>
        <Pressable type="button" className="tbh-action" onClick={() => onMode('extend')}>{uiText("還要多久")}</Pressable>
        {!over && <Pressable type="button" className="tbh-action" data-quiet onClick={() => onMode('report')}>{uiText("回報")}</Pressable>}
      </div>
      <Busy commands={commands} path="timebox.complete" text={uiText("正在記下完成…")}/>
    </Card>
  }

  if (focusBlock && now.state === 'headsUp') return <Pressable type="button" className="tbh-card" data-work-hit data-tone="accent" aria-expanded={false}
    aria-label={msg`${blockTitle(focusBlock)}，剩 ${now.minutesLeft ?? 0} 分${now.next ? msg`，接著 ${clock(now.next.start)} ${nextLabel(now.next)}` : ''}`} onClick={() => onMode('actions')}>
    <span className="tbh-line"><Timer size={16} aria-hidden="true" className="tbh-icon"/><strong>{blockTitle(focusBlock)}</strong><i aria-hidden="true"/><b data-tone="accent">{leftText(now)}</b></span>
    {now.next && <span className="tbh-indent">{uiText("接著")} {clock(now.next.start)} {nextLabel(now.next)}</span>}
  </Pressable>

  if (now.state === 'earlyDone' && block) return <EarlyCard ref={card} {...props} block={block} onKeyDown={escape}/>

  if (focusBlock) {
    const elapsed = Math.min(1, Math.max(0, (minuteOfDay(props.at) - focusBlock.start) / Math.max(1, focusBlock.end - focusBlock.start)))
    const held = now.heldFragmentCount
    // Like every other pill it opens today's calendar; the block's own actions open beside it.
    return <Pressable type="button" className="tbh-pill" data-work-hit data-state="focus" aria-expanded={props.calendarOpen}
      aria-label={msg`專注中：${blockTitle(focusBlock)}，${leftText(now)}${held > 0 ? msg`，${held} 件零碎工作在等` : ''}，打開今天的行事曆`} onClick={() => { onMode('actions'); if (!props.calendarOpen) props.onOpenCalendar() }}>
      <Timer size={16} aria-hidden="true" className="tbh-icon"/><strong>{blockTitle(focusBlock)}</strong><i aria-hidden="true"/><b>{leftText(now)}</b>
      {held > 0 && <em aria-hidden="true">{held}</em>}
      <span className="tbh-pill-progress" aria-hidden="true" style={{ width: `${Math.round(elapsed * 100)}%` }}/>
    </Pressable>
  }

  if (now.state === 'none') return <Pressable type="button" className="tbh-pill" data-work-hit data-state="none" aria-label={uiText("今天還沒排時間，打開今天的規劃")} aria-expanded={props.calendarOpen} onClick={props.onOpenCalendar}>
    <Timer size={16} aria-hidden="true"/><span>{uiText("今天還沒排時間")}</span>
  </Pressable>

  const next = now.next
  const current = block && block.status === 'current' && block.kind !== 'free' ? block : null
  return <Pressable type="button" className="tbh-pill" data-work-hit data-state="free" aria-expanded={props.calendarOpen}
    aria-label={current ? msg`現在是${blockTitle(current)}，到 ${clock(current.end)}${next ? msg`，接著 ${clock(next.start)} ${nextLabel(next)}` : ''}` : msg`現在是空檔${next ? `，${clock(next.start)} ${next.kind === 'fragment' ? msg`零碎工作 ${next.fragmentIds.length} 件` : nextLabel(next)}` : ''}`}
    onClick={props.onOpenCalendar}>
    <Timer size={16} aria-hidden="true"/><span>{current ? blockTitle(current) : uiText('空檔')}</span>
    {next && <><i aria-hidden="true"/><span>{clock(next.start)} {nextLabel(next)}</span></>}
  </Pressable>
}

function leftText(now: TimeboxNow): string {
  if (now.state === 'overrun') return msg`超時 +${now.overrunMinutes ?? 0} 分`
  if (now.state === 'timeUp') return uiText('時間到')
  return msg`剩 ${now.minutesLeft ?? 0} 分`
}

type CardProps = { tone: 'accent' | 'butter' | 'sage' | 'quiet'; label: string; children: ReactNode; onKeyDown?: (event: KeyboardEvent) => void; wide?: boolean }
const Card = forwardRef<HTMLElement, CardProps>(function Card({ tone, label, children, onKeyDown, wide }, ref) {
  return <section ref={ref} className="tbh-card" data-work-hit data-tone={tone} data-wide={wide || undefined} role="group" aria-label={label} onKeyDown={onKeyDown}>{children}</section>
})

function Busy({ commands, path, text }: { commands: TimeboxCommands; path: string; text: string }) {
  if (commands.busy === path) return <span className="tbh-status" role="status">{text}</span>
  return commands.error ? <span className="tbh-error" role="alert">{commands.error}</span> : null
}

type Part = Props & { block: DayBlock; onKeyDown: (event: KeyboardEvent) => void }
const EarlyCard = forwardRef<HTMLElement, Part>(function EarlyCard({ now, at, block, commands, onStartNext, onPullFragment, onKeyDown }, ref) {
  useUiLocale()
  const next = now.next && now.next.kind === 'focus' ? now.next : null
  const sameJob = next && next.focusItemId && next.focusItemId === block.focusItemId && next.part
  const stale = now.staleFragment
  return <section ref={ref} className="tbh-card" data-work-hit data-tone="sage" role="group" aria-label={msg`${blockTitle(block)} 提早完成`} onKeyDown={onKeyDown}>
    <div className="tbh-line"><Check size={16} strokeWidth={2.4} role="img" aria-label={uiText("完成")} className="tbh-sage"/><strong>{blockName(block)} {uiText("· 提早")} {block.earlyMinutes ?? 0} {uiText("分完成")}</strong></div>
    {now.freeUntil !== null && <span className="tbh-indent">{uiText("空檔到")} {clock(now.freeUntil)}{uiText("。不選就是休息。")}</span>}
    {(next || stale) && <div className="tbh-actions tbh-indent">
      {next && <Pressable type="button" className="tbh-action" aria-disabled={Boolean(commands.busy) || undefined} onClick={() => { if (!commands.busy) onStartNext() }}>{sameJob ? msg`提前開始 ${next.part!.index}/${next.part!.count}` : uiText('提前開始下一盒')}</Pressable>}
      {stale && <Pressable type="button" className="tbh-action" aria-label={msg`清一件零碎：${stale.title}，${staleness(stale.waitingSince, at).label}`} aria-disabled={Boolean(commands.busy) || undefined} onClick={() => { if (!commands.busy) onPullFragment(stale) }}>{uiText("清一件零碎")}<HudStale since={stale.waitingSince} at={at} chipsOnly/></Pressable>}
    </div>}
    <Busy commands={commands} path={commands.busy ?? ''} text={uiText("正在送出…")}/>
  </section>
})

const ReportCard = forwardRef<HTMLElement, Props & { onKeyDown: (event: KeyboardEvent) => void }>(function ReportCard({ client, commands, onReport, onMode, onKeyDown }, ref) {
  useUiLocale()
  const { text, setText } = useInputDraft(client, REPORT_DRAFT)
  const send = async () => {
    const sentence = text.trim()
    if (!sentence || commands.busy) return
    await onReport(sentence)
  }
  return <section ref={ref} className="tbh-card tbh-report" data-work-hit data-tone="quiet" role="group" aria-label={uiText("回報")} onKeyDown={onKeyDown}>
    <form className="tbh-report-row" onSubmit={event => { event.preventDefault(); void send() }}>
      <TextField className="tbh-report-field" label={uiText("發生什麼事？")} size="compact" value={text} placeholder={uiText("例如：晚 20 分、插一件事 1 小時")} onChange={setText}/>
      <Pressable type="submit" className="tbh-action tbh-send" data-primary aria-label={uiText("送出回報")} title={uiText("送出回報")} aria-disabled={!text.trim() || Boolean(commands.busy) || undefined}><ArrowUp size={18} strokeWidth={2.2} aria-hidden="true"/></Pressable>
    </form>
    <div className="tbh-report-foot"><Busy commands={commands} path="timebox.report" text={uiText("正在重排今天剩下的時間…")}/><Pressable type="button" className="tbh-link" onClick={() => onMode('auto')}>{uiText("取消")}</Pressable></div>
  </section>
})

function HudStale({ since, at, chipsOnly = false }: { since: number; at: number; chipsOnly?: boolean }) {
  const mark = staleness(since, at)
  if (chipsOnly && mark.tone === 'plain') return null
  return <span className="tbh-stale" data-tone={mark.tone}>{mark.label}</span>
}
