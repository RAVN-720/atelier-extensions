import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../view-ui/Controls'
import { EmptyState } from '../../../../view-ui/Layout'
import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp } from 'lucide-react'
import type { DayBlock, DayPlan, TimeboxNow } from '../../src/shared/contracts/timebox'
import { TextArea } from '../../../../view-ui/TextArea'
import type { WorkspaceClient } from '../client/transport'
import { useInputDraft } from '../client/useInputDraft'
import { blockTitle, clock, clockRange, fragmentCountLabel, minuteOfDay } from '../client/timebox-format'
import type { ReplanFlow, TimeboxCommands } from '../client/useTimebox'
import { BlockProgress, CommandError, ScreenHeader } from './TimeboxParts'
import './timebox.css'

export const REPORT_DRAFT = 'timebox:report'
export const REPORT_PLACEHOLDER = '例如：晚 20 分、插一件事 1 小時、這件今天做不完'

type Props = {
  client: WorkspaceClient
  plan: DayPlan
  now?: TimeboxNow
  at: number
  commands: TimeboxCommands
  flow: ReplanFlow
  onBack: () => void
  headerEnd?: ReactNode
}

const restLabel = (block: DayBlock) => block.kind === 'fragment' ? fragmentCountLabel(block.fragmentIds.length) : block.kind === 'free' ? uiText('空檔') : blockTitle(block)

/** Screen 3: the current block, the rest of today and a one-sentence composer. */
export function TimeboxReport({ client, plan, now, at, commands, flow, onBack, headerEnd }: Props) {
  useUiLocale()
  const minute = minuteOfDay(at)
  const current = now?.block && now.block.status === 'current' ? now.block : null
  const rest = plan.blocks.filter(block => block.id !== current?.id && block.status === 'upcoming' && block.end > minute).sort((a, b) => a.start - b.start)
  return <section className="tb-screen tb-report" aria-label={uiText("回報")}>
    <ScreenHeader title={uiText("回報")} backLabel={uiText("回到今天")} onBack={onBack} end={headerEnd}/>
    <div className="tb-card tb-current">
      <span className="tb-quiet">{uiText("現在")} {clock(minute)}</span>
      {current ? <>
        <div className="tb-current-top"><strong>{current.kind === 'fragment' ? fragmentCountLabel(current.fragmentIds.length) : blockTitle(current)}</strong>
          {(current.kind === 'focus' || current.kind === 'fragment') && <span className="tb-left">{leftLabel(now!)}</span>}</div>
        <span className="tb-quiet">{clockRange(current.start, current.end)}</span>
        {(current.kind === 'focus' || current.kind === 'fragment') && <BlockProgress start={current.start} end={current.end} minute={minute} track="surface"/>}
      </> : <strong>{now?.next ? msg`空檔，接著 ${clock(now.next.start)} ${restLabel(now.next)}` : uiText('現在沒有排定的事')}</strong>}
    </div>
    <div className="tb-list">
      <span className="tb-section-label tb-list-label">{uiText("今天剩下")}</span>
      {rest.length === 0 && <EmptyState className="tb-empty">{uiText("今天沒有排定的事了。")}</EmptyState>}
      {rest.map(block => <div key={block.id} className="tb-row tb-rest-row">
        <span className="tb-rest-time">{clockRange(block.start, block.end)}</span>
        <span data-quiet={block.kind === 'meeting' || block.kind === 'break' || block.kind === 'free' || undefined}>{restLabel(block)}</span>
      </div>)}
    </div>
    <ReportComposer client={client} commands={commands} flow={flow}/>
  </section>
}

function leftLabel(now: TimeboxNow): string {
  if (now.state === 'overrun') return msg`超時 +${now.overrunMinutes ?? 0} 分`
  if (now.state === 'timeUp' || now.minutesLeft === 0) return uiText('時間到')
  return now.minutesLeft === null ? '' : msg`剩 ${now.minutesLeft} 分`
}

/** One line, sent with Enter or the arrow; the proposal opens next and changes nothing until applied. */
export function ReportComposer({ client, commands, flow }: { client: WorkspaceClient; commands: TimeboxCommands; flow: ReplanFlow }) {
  useUiLocale()
  const { text, setText } = useInputDraft(client, REPORT_DRAFT)
  const sending = useRef(false)
  const submit = async () => {
    const sentence = text.trim()
    if (!sentence || commands.busy || sending.current) return
    sending.current = true
    try { await flow.report(sentence) } finally { sending.current = false }
  }
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit() }
  }
  return <form className="tb-composer-block" onSubmit={event => { event.preventDefault(); void submit() }}>
    <span className="tb-composer-label" aria-hidden="true">{uiText("發生什麼事？")}</span>
    <div className="tb-composer">
      <TextArea aria-label={uiText("發生什麼事？")} variant="quiet" rows={2} value={text} onChange={setText} onKeyDown={keyDown} placeholder={uiText(REPORT_PLACEHOLDER)}/>
      <Pressable type="submit" className="tb-send" aria-label={uiText("送出回報")} title={uiText("送出回報")} aria-disabled={!text.trim() || Boolean(commands.busy) || undefined}><ArrowUp size={20} strokeWidth={2.2} aria-hidden="true"/></Pressable>
    </div>
    <CommandError error={commands.busy === 'timebox.report' ? '' : commands.error}/>
    <p className="tb-hint" data-align="start">{commands.busy === 'timebox.report' ? uiText('正在重排今天剩下的時間…') : uiText('送出後會先給你看重排結果，按「套用」才會改行事曆。')}</p>
  </form>
}
