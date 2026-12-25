import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../view-ui/Controls'
import type { ReactNode } from 'react'
import { ArrowRight, Calendar } from 'lucide-react'
import type { DayBlock, DayPlan, ReplanChange, ReplanProposal } from '../../src/shared/contracts/timebox'
import type { WorkspaceClient } from '../client/transport'
import { useInputDraft } from '../client/useInputDraft'
import { blockTitle, clock, clockRange, minuteOfDay } from '../client/timebox-format'
import type { ReplanFlow, TimeboxCommands } from '../client/useTimebox'
import { CommandError, ScreenHeader, StaleMark } from './TimeboxParts'
import { REPORT_DRAFT } from './TimeboxReport'
import './timebox.css'

type Props = {
  client: WorkspaceClient
  proposal: ReplanProposal
  /** The plan the proposal was built on: parts and staleness come from its blocks. */
  plan: DayPlan | null
  at: number
  commands: TimeboxCommands
  flow: ReplanFlow
  headerEnd?: ReactNode
}

const quiet = (kind: DayBlock['kind']) => kind === 'meeting' || kind === 'break'

/** Screen 4: what moves and what stays; 套用 writes it (and the calendar), 不要改 drops it. */
export function TimeboxReplan({ client, proposal, plan, at, commands, flow, headerEnd }: Props) {
  useUiLocale()
  const { clear } = useInputDraft(client, REPORT_DRAFT)
  const lookup = new Map((plan?.blocks ?? []).map(block => [block.id, block]))
  // Proposal titles already carry the part suffix (短片試拍 · 1/2).
  const title = (fallback: string, kind: DayBlock['kind']) => blockTitle({ kind, title: fallback, part: null, fragmentIds: [] })
  // Only a plan whose blocks were written to the calendar promises a sync.
  const synced = Boolean(plan?.blocks.some(block => !block.fixed && block.calendarEventId))
  const applying = commands.busy === 'timebox.applyReplan'
  const apply = async () => {
    if (commands.busy) return
    const report = proposal.report
    if (await flow.apply()) clear(report)
  }
  return <section className="tb-screen tb-replan" aria-label={uiText("重排今天剩下的時間")}>
    <ScreenHeader title={uiText("重排今天剩下的時間")} backLabel={uiText("回到回報")} onBack={() => void flow.discard('report')} end={headerEnd}/>
    <div className="tb-card tb-reported">
      <span className="tb-quiet">{uiText("你在")} {clock(minuteOfDay(proposal.reportedAt))} {uiText("回報")}</span>
      <strong>{proposal.report}</strong>
    </div>
    <p className="tb-summary">{proposal.summary}</p>
    {proposal.changes.length > 0 && <div className="tb-list">
      <span className="tb-section-label tb-list-label">{uiText("會變的")}</span>
      {proposal.changes.map(change => <ChangeRow key={change.blockId} change={change} title={title(change.title, change.kind)} block={lookup.get(change.blockId)} at={at}/>)}
    </div>}
    {proposal.unchanged.length > 0 && <div className="tb-list">
      <span className="tb-section-label tb-list-label">{uiText("不動")}</span>
      {proposal.unchanged.map(item => <div key={item.blockId} className="tb-row tb-fixed-row">
        <span className="tb-fixed-icon">{item.kind === 'meeting' ? <Calendar size={14} role="img" aria-label={uiText("會議")}/> : null}</span>
        <span className="tb-fixed-title" data-quiet={quiet(item.kind) || undefined}>{title(item.title, item.kind)}</span>
        <span className="tb-rest-time">{clockRange(item.start, item.end)}</span>
      </div>)}
    </div>}
    <div className="tb-footer">
      <CommandError error={commands.error}/>
      <Pressable type="button" className="tb-button" data-primary data-block aria-disabled={Boolean(commands.busy) || undefined} onClick={() => void apply()}>{applying ? uiText('正在套用…') : uiText('套用')}</Pressable>
      <Pressable type="button" className="tb-button" data-quiet data-block aria-disabled={Boolean(commands.busy) || undefined} onClick={() => { if (!commands.busy) void flow.discard('main') }}>{uiText("不要改")}</Pressable>
      <p className="tb-hint">{synced ? uiText('套用後同步到 Google 行事曆') : uiText('套用後才會改今天的時間')}</p>
    </div>
  </section>
}

function ChangeRow({ change, title, block, at }: { change: ReplanChange; title: string; block?: DayBlock; at: number }) {
  useUiLocale()
  const { before, after } = change
  const added = change.added ?? before.start === before.end
  const extended = after && after.start === before.start && after.end > before.end && change.kind === 'focus' ? after.end - before.end : null
  // An extension reads beside the title; other notes explain the move underneath.
  const note = change.note && !(extended !== null && change.note === `延長 ${extended} 分`) ? change.note : null
  return <div className="tb-row tb-change-row">
    <div className="tb-row-main">
      <span className="tb-row-title" data-size="small" data-quiet={quiet(change.kind) || undefined}>{title}</span>
      <span className="tb-change-times">
        {added ? <span className="tb-added">{uiText("新加入")}</span> : <><s>{clockRange(before.start, before.end)}</s><ArrowRight size={14} aria-label={uiText("改成")}/></>}
        {after ? <strong>{clockRange(after.start, after.end)}</strong> : <strong data-tone="moved">{uiText("移到明天")}</strong>}
      </span>
      {note && <span className="tb-row-note">{note}</span>}
    </div>
    {extended !== null ? <span className="tb-extended">{uiText("延長")} {extended} {uiText("分")}</span>
      : change.kind === 'fragment' ? <StaleMark since={block?.oldestWaitingSince ?? null} now={at} chipsOnly/> : null}
  </div>
}
