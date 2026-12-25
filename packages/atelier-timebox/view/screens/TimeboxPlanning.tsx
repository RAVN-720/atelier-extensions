import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Checkbox } from '../../../../view-ui/Controls'
import { PropertyBar, PropertySelect } from '../../../../view-ui/Properties'
import { EmptyState, PageHeader } from '../../../../view-ui/Layout'
import { useState, type ReactNode } from 'react'
import { Clock3, Plus } from 'lucide-react'
import type { FragmentItem, PlanningDraft } from '../../src/shared/contracts/timebox'
import { LoadingSkeleton } from '../../../../view-ui/LoadingSkeleton'
import { SelectField } from '../../../../view-ui/SelectField'
import { TextField } from '../../../../view-ui/TextField'
import type { WorkspaceTransport } from '../client/transport'
import { clockRange, dateLabel, duration, focusReason, staleness } from '../client/timebox-format'
import { planningCapacity, planningItems, type PlanningEdits } from '../client/timebox-live'
import { clearPlanningEdits, usePlanningDraft, usePlanningEdits, type TimeboxCommands } from '../client/useTimebox'
import { CommandError, StaleMark } from './TimeboxParts'
import './timebox.css'

const ESTIMATES = [15, 30, 45, 60, 75, 90, 120, 150, 180, 240]
const estimateOptions = (current: number) => [...new Set([...ESTIMATES, current])].sort((a, b) => a - b).map(value => ({ value: String(value), label: msg`${value} 分` }))
const newId = () => `free:${typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`

type Props = {
  client: WorkspaceTransport
  date: string
  commands: TimeboxCommands
  /** Host clock, epoch ms, for staleness. */
  at: number
  headerEnd?: ReactNode
  /** Keeps the estimate menus inside the overlay panel's clickable area. */
  portalContainer?: HTMLElement
}

/** Screen 1: the user ticks focus jobs and edits estimates; Atelier lists the due fragments; 「排進今天」 places them. */
export function TimeboxPlanning({ client, date, commands, at, headerEnd, portalContainer }: Props) {
  useUiLocale()
  const { draft, error } = usePlanningDraft(client, date)
  const [edits, setEdits] = usePlanningEdits(client, date)
  if (!draft) {
    return <section className="tb-screen tb-planning" aria-label={uiText("今天要做什麼")}>
      <PlanningHead date={date} subtitle={null} end={headerEnd}/>
      {error ? <p className="tb-error" role="alert">{uiText("讀不到今天的規劃：")}{error}</p> : <LoadingSkeleton label={uiText("今天的規劃")}/>}
    </section>
  }
  return <PlanningBody client={client} draft={draft} edits={edits} setEdits={setEdits} commands={commands} at={at} headerEnd={headerEnd} portalContainer={portalContainer} stale={error}/>
}

function PlanningHead({ date, subtitle, end }: { date: string; subtitle: string | null; end?: ReactNode }) {
  useUiLocale()
  return <PageHeader className="tb-head">
    <div className="tb-title-row"><h1>{uiText("今天要做什麼")}</h1><span className="tb-date">{dateLabel(date)}</span>{end}</div>
    {subtitle && <p className="tb-sub">{subtitle}</p>}
  </PageHeader>
}

function PlanningBody({ client, draft, edits, setEdits, commands, at, headerEnd, portalContainer, stale }: {
  client: WorkspaceTransport; draft: PlanningDraft; edits: PlanningEdits; setEdits: (change: (edits: PlanningEdits) => PlanningEdits) => void
  commands: TimeboxCommands; at: number; headerEnd?: ReactNode; portalContainer?: HTMLElement; stale: string
}) {
  useUiLocale()
  const items = planningItems(draft, edits)
  const capacity = planningCapacity(draft, edits)
  const out = new Set(capacity.wontFit.map(item => item.id))
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [estimate, setEstimate] = useState('60')
  const committing = commands.busy === 'timebox.commitPlan'
  const total = Math.max(capacity.selectedMinutes, draft.freeMinutes, 1)
  const share = (minutes: number) => `${(minutes / total * 100).toFixed(1)}%`
  const setFocus = (id: string, change: { selected?: boolean; estimateMinutes?: number }) => setEdits(current => {
    const added = current.added.find(item => item.id === id)
    if (added) {
      if (change.selected === false) return { ...current, added: current.added.filter(item => item.id !== id) }
      return { ...current, added: current.added.map(item => item.id === id ? { ...item, estimateMinutes: change.estimateMinutes ?? item.estimateMinutes } : item) }
    }
    const base = items.find(item => item.id === id)!
    return { ...current, focus: { ...current.focus, [id]: { selected: change.selected ?? base.selected, estimateMinutes: change.estimateMinutes ?? base.estimateMinutes } } }
  })
  const add = () => {
    const name = title.trim()
    if (!name) return
    setEdits(current => ({ ...current, added: [...current.added, { id: newId(), title: name, estimateMinutes: Number(estimate) }] }))
    setTitle(''); setAdding(false)
  }
  const commit = async () => {
    const plan = await commands.run('timebox.commitPlan', {
      date: draft.date,
      focus: draft.focus.map(item => { const shown = items.find(entry => entry.id === item.id)!; return { id: item.id, selected: shown.selected, estimateMinutes: shown.estimateMinutes } }),
      ...(edits.added.length ? { addFocus: edits.added.map(item => ({ title: item.title, estimateMinutes: item.estimateMinutes })) } : {})
    })
    if (plan) clearPlanningEdits(client, draft.date)
  }
  const groups: Array<{ due: FragmentItem['due']; label: string }> = [{ due: 'morning', label: uiText('上午前') }, { due: 'today', label: uiText('今天內') }]
  const segments = [
    { key: 'fragment', minutes: capacity.fragmentMinutes, label: msg`零碎 ${duration(capacity.fragmentMinutes)}` },
    { key: 'focus', minutes: capacity.focusMinutes, label: msg`專注 ${duration(capacity.focusMinutes)}` },
    { key: 'overflow', minutes: capacity.overflowMinutes, label: msg`排不進 ${duration(capacity.overflowMinutes)}` }
  ].filter(segment => segment.minutes > 0)

  return <section className="tb-screen tb-planning" aria-label={uiText("今天要做什麼")}>
    <PlanningHead date={draft.date} subtitle={msg`工作時段 ${clockRange(draft.workStart, draft.workEnd)}，已扣除會議與休息`} end={headerEnd}/>
    {stale && <p className="tb-note" role="status">{uiText("最新規劃讀取失敗，顯示的是上次結果。")}</p>}
    {draft.calendarWarning ? <p className="tb-note" role="status">{draft.calendarWarning}</p>
      : draft.calendarSource === 'internal' && <p className="tb-note">{uiText("還沒連上 Google 行事曆，會議先用 Atelier 裡記的。")}</p>}

    <div className="tb-card tb-capacity">
      <div className="tb-capacity-head"><strong>{uiText("已選")} {duration(capacity.selectedMinutes)}</strong><span>{uiText("可用")} {duration(draft.freeMinutes)}</span></div>
      <div className="tb-capacity-bar" role="img" aria-label={segments.map(segment => segment.label).join('，') || uiText('還沒選任何工作')}>
        {segments.map(segment => <i key={segment.key} data-segment={segment.key} style={{ width: share(segment.minutes) }}/>)}
      </div>
      <div className="tb-legend">{segments.map(segment => <span key={segment.key}><i data-segment={segment.key} aria-hidden="true"/>{segment.label}</span>)}</div>
      {capacity.wontFit.map(item => <p key={item.id} className="tb-warning">「{item.title}」{item.reason}{uiText("，會移到明天。")}</p>)}
    </div>

    <div className="tb-list">
      <div className="tb-list-head"><span className="tb-section-label">{uiText("專注工作 · 要你整段在場")}</span>
        {!adding && <Pressable type="button" className="tb-text-button" onClick={() => setAdding(true)}>{uiText("新增一件")}</Pressable>}</div>
      {items.length === 0 && !adding && <EmptyState className="tb-empty">{uiText("沒有建議的專注工作。今天要整段做的事可以自己加。")}</EmptyState>}
      {items.map(item => {
        const id = `tb-focus-${item.id}`
        return <div key={item.id} className="tb-row tb-focus-row">
          <Checkbox id={id} checked={item.selected} onChange={event => setFocus(item.id, { selected: event.target.checked })}/>
          <label htmlFor={id} className="tb-row-main">
            <span className="tb-row-title">{item.title}</span>
            <span className="tb-row-meta">{focusReason(item)}{item.selected && out.has(item.id) && <span className="tb-stale" data-tone="light">{uiText("排不進")}</span>}</span>
            {item.estimateNote && <span className="tb-row-note">{item.estimateNote}</span>}
          </label>
          <PropertyBar name={uiText("預估時間")}>
            <PropertySelect Icon={Clock3} name={msg`${item.title} 的預估時間`} portalContainer={portalContainer}
              value={String(item.estimateMinutes)} options={estimateOptions(item.estimateMinutes)} onChange={value => setFocus(item.id, { estimateMinutes: Number(value) })}/>
          </PropertyBar>
        </div>
      })}
      {adding && <form className="tb-row tb-add-row" onSubmit={event => { event.preventDefault(); add() }}>
        <TextField className="tb-add-title" aria-label={uiText("要整段做的事")} placeholder={uiText("要整段做的事")} value={title} onChange={setTitle} autoFocus/>
        <SelectField className="tb-estimate" size="compact" aria-label={uiText("預估時間")} portalContainer={portalContainer} value={estimate} options={estimateOptions(Number(estimate))} onChange={setEstimate}/>
        <div className="tb-add-actions">
          <Pressable type="submit" className="tb-button" data-primary disabled={!title.trim()}><Plus size={16} aria-hidden="true"/>{uiText("加入")}</Pressable>
          <Pressable type="button" className="tb-button" data-quiet onClick={() => { setAdding(false); setTitle('') }}>{uiText("取消")}</Pressable>
        </div>
      </form>}
    </div>

    <div className="tb-list">
      <span className="tb-section-label tb-list-label">{uiText("零碎工作 · AI 做完等你看")}</span>
      {draft.fragments.length === 0 && <EmptyState className="tb-empty">{uiText("沒有等你處理的零碎工作。")}</EmptyState>}
      {groups.map(group => {
        const fragments = draft.fragments.filter(item => item.due === group.due)
        if (!fragments.length) return null
        return <div key={group.due} className="tb-group" role="group" aria-label={group.label}>
          <div className="tb-group-head"><span>{group.label}</span><span>{duration(fragments.reduce((sum, item) => sum + item.estimateMinutes, 0))}</span></div>
          {fragments.map(item => <div key={item.id} className="tb-row tb-fragment-row">
            <div className="tb-row-main">
              <span className="tb-row-title" data-size="small">{item.title}</span>
              <FragmentMeta item={item} at={at}/>
            </div>
            <span className="tb-row-minutes">{item.estimateMinutes} {uiText("分")}</span>
          </div>)}
        </div>
      })}
    </div>

    {draft.ruleHeld && draft.ruleHeld.length > 0 && <div className="tb-list" role="group" aria-label={uiText("這天不排")}>
      <span className="tb-section-label tb-list-label">{uiText("這天不排 · 排程規則")}</span>
      {draft.ruleHeld.map(item => <div key={item.id} className="tb-row">
        <div className="tb-row-main">
          <span className="tb-row-title" data-size="small">{item.title}</span>
          <span className="tb-row-meta">{item.reason}</span>
        </div>
      </div>)}
    </div>}

    <div className="tb-footer">
      <CommandError error={commands.error}/>
      <Pressable type="button" className="tb-button" data-primary data-block aria-disabled={Boolean(commands.busy) || undefined} onClick={() => { if (!commands.busy) void commit() }}>{committing ? uiText('正在排進今天…') : uiText('排進今天')}</Pressable>
      <p className="tb-hint">{uiText("零碎工作先排在期限前，專注工作排進剩下的空檔")}</p>
    </div>
  </section>
}

/** 「Shop · 等你 2 天」: plain staleness joins the project as text; chips sit beside it. */
function FragmentMeta({ item, at }: { item: FragmentItem; at: number }) {
  const mark = staleness(item.waitingSince, at)
  if (mark.tone === 'plain') return <span className="tb-row-meta">{[item.projectName, mark.label].filter(Boolean).join(' · ')}</span>
  return <span className="tb-row-meta">{item.projectName}<StaleMark since={item.waitingSince} now={at}/></span>
}
