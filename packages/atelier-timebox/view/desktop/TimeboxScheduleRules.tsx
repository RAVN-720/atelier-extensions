import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Checkbox } from '../../../../view-ui/Controls'
import { InlineName, PopoverSegment, PropertyBar, ReadSegment } from '../../../../view-ui/Properties'
import { EmptyState, List, ListItem } from '../../../../view-ui/Layout'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { CalendarDays, Check, NotebookPen, Plus } from 'lucide-react'
import type { ScheduleRule, ScheduleRuleEffect, ScheduleRules, Weekday } from '../../src/shared/contracts/timebox'
import { checkScheduleRule, RULE_TEXT_MAX, ruleSummary } from '../../src/shared/timebox-schedule-rules'
import { weekdayName } from '../../src/shared/timebox-time'
import type { WorkspaceClient } from '../client/transport'
import { useScheduleRules, type ScheduleRulesRead } from '../client/useTimebox'
import { ScreenHeader } from '../screens/TimeboxParts'
import { LoadingSkeleton } from '../../../../view-ui/LoadingSkeleton'
import { TextArea } from '../../../../view-ui/TextArea'

type Props = { client: WorkspaceClient; onBack: () => void; headerEnd?: ReactNode; portal?: HTMLElement | null }

const WEEK: Weekday[] = [1, 2, 3, 4, 5, 6, 0]

/** The rules the user (or an agent) writes for planning, each as a sentence; a rule that names projects and days is followed, the rest are kept as notes. */
export function TimeboxScheduleRules({ client, onBack, headerEnd, portal }: Props) {
  useUiLocale()
  const read = useScheduleRules(client)
  const { rules, error } = read
  return <section className="tb-screen tbh-rules" aria-label={uiText("排程規則")}>
    <ScreenHeader title={uiText("排程規則")} backLabel={uiText("回到行事曆")} onBack={onBack} end={headerEnd}/>
    {!rules ? error ? <p className="tb-error" role="alert">{uiText("讀不到排程規則：")}{error}</p> : <LoadingSkeleton label={uiText("排程規則")}/>
      : <>
        {error && <p className="tb-note" role="status">{uiText("最新的規則讀取失敗，顯示的是上次結果。")}</p>}
        <RuleList read={read} rules={rules} portal={portal}/>
      </>}
  </section>
}

type RuleListProps = { read: ScheduleRulesRead; rules: ScheduleRules; portal?: HTMLElement | null }

function RuleList({ read, rules, portal }: RuleListProps) {
  useUiLocale()
  const [creating, setCreating] = useState(false)
  return <>
    <p className="tb-quiet">{uiText("排計畫時照這些規則做；已經排好的日子不會跟著改，下次排或改的時候才照新規則。")}</p>
    {rules.rules.length === 0 && !creating && <EmptyState className="tb-empty">{uiText("還沒有規則。")}</EmptyState>}
    {rules.rules.length > 0 && <List className="tb-list tbh-rule-list" aria-label={uiText("規則")}>
      {rules.rules.map(rule => <ListItem key={rule.id} className="tb-row tbh-rule-row">
        <RuleRow read={read} rules={rules} rule={rule} portal={portal}/>
      </ListItem>)}
    </List>}
    {creating ? <RuleForm read={read} rules={rules} onDone={() => setCreating(false)}/>
      : <Pressable type="button" className="tb-button tbh-rule-add" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true"/>{uiText("新增規則")}</Pressable>}
  </>
}

function RuleRow({ read, rules, rule, portal }: RuleListProps & { rule: ScheduleRule }) {
  useUiLocale()
  const [failure, setFailure] = useState('')
  const working = useRef(false)
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const names = new Map(rules.projects.map(project => [project.id, project.name]))
  const rename = async (text: string) => {
    if (working.current) return
    working.current = true
    setSaving(true)
    setFailure('')
    try {
      const outcome = await read.save({ id: rule.id, text, effect: rule.effect })
      if (!outcome.ok) setFailure(uiText('沒有儲存：') + outcome.error)
    } finally { working.current = false; setSaving(false) }
  }
  const remove = async () => {
    if (working.current) return
    working.current = true; setFailure('')
    try {
      const outcome = await read.remove(rule.id)
      if (!outcome.ok) { setFailure(uiText('沒有刪掉：') + outcome.error); setAsking(false) }
    } finally { working.current = false }
  }
  return <div className="tbh-rule">
    <div className="tb-row-main">
      <InlineName name={uiText("排程規則名稱")} value={rule.text} maxLength={RULE_TEXT_MAX} disabled={saving || asking} onCommit={text => void rename(text)}/>
      <PropertyBar name={uiText("規則屬性")}>
        <ReadSegment name={uiText("狀態")} Icon={rule.effect ? Check : NotebookPen} value={rule.effect ? uiText('照做中') : uiText('只記錄')}/>
        <PopoverSegment name={uiText("專案與日期")} Icon={CalendarDays} disabled={saving || asking} portal={portal}
          value={rule.effect ? ruleSummary(rule.effect, names) : uiText('排程還不會照做')}>
          {close => <RuleForm read={read} rules={rules} rule={rule} onDone={close}/>}
        </PopoverSegment>
      </PropertyBar>
      {rule.author === 'agent' && <span className="tb-row-note">{uiText("agent 寫的")}</span>}
      {failure && <p className="tb-error" role="alert">{failure}</p>}
    </div>
    <div className="tbh-rule-actions">
      {asking ? <>
        <Pressable type="button" className="tb-text-button" data-tone="danger" onClick={() => void remove()}>{uiText("確定刪除")}</Pressable>
        <Pressable type="button" className="tb-text-button" onClick={() => setAsking(false)}>{uiText("不要刪")}</Pressable>
      </> : <>
        <Pressable type="button" className="tb-text-button" aria-disabled={saving || undefined} aria-label={msg`刪除「${rule.text}」`} onClick={() => setAsking(true)}>{uiText("刪除")}</Pressable>
      </>}
    </div>
  </div>
}

/** A rule as a sentence; picking projects and days makes planning follow it, no project keeps it as a note. */
function RuleForm({ read, rules, rule, onDone }: { read: ScheduleRulesRead; rules: ScheduleRules; rule?: ScheduleRule; onDone: () => void }) {
  useUiLocale()
  const base = useId()
  const [text, setText] = useState('')
  const [projectIds, setProjectIds] = useState<string[]>(rule?.effect?.projectIds ?? [])
  const [weekdays, setWeekdays] = useState<Weekday[]>(rule?.effect?.weekdays ?? [1, 2, 3, 4, 5])
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  const working = useRef(false)
  const effect: ScheduleRuleEffect | null = projectIds.length ? { kind: 'projectDays', projectIds, weekdays } : null
  const names = new Map(rules.projects.map(project => [project.id, project.name]))
  // A project the rule names but the list no longer has stays checked, so saving does not drop it silently.
  const projects = [...rules.projects, ...projectIds.filter(id => !names.has(id)).map(id => ({ id, name: uiText('已刪除的專案') }))]
  const toggle = <T,>(list: T[], value: T, on: boolean) => on ? [...list, value] : list.filter(entry => entry !== value)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (working.current) return
    let clean: { text: string; effect: ScheduleRuleEffect | null }
    try { clean = checkScheduleRule({ text: rule?.text ?? text, effect }, new Set(projects.map(project => project.id))) }
    catch (problem) { setFailure(problem instanceof Error ? problem.message : String(problem)); return }
    working.current = true; setSaving(true); setFailure('')
    try {
      const outcome = await read.save({ ...(rule ? { id: rule.id } : {}), ...clean })
      if (outcome.ok) onDone()
      else setFailure(outcome.error)
    } finally { working.current = false; setSaving(false) }
  }

  return <form className="tbh-rule-form" aria-label={rule ? uiText('規則範圍') : uiText('新增規則')} onSubmit={event => void submit(event)}>
    {!rule && <TextArea label={uiText("規則")} placeholder={uiText("例如：平日才做 Shop，週末做自己的專案")} rows={2} value={text} onChange={setText} autoFocus
      description={text.length > RULE_TEXT_MAX ? msg`最多 ${RULE_TEXT_MAX} 字` : undefined}/>}
    <fieldset className="tbh-rule-field">
      <legend className="tb-section-label">{uiText("管哪些專案（不選就只記錄）")}</legend>
      <div className="tbh-rule-choices">
        {projects.map(project => {
          const id = `${base}-p-${project.id}`
          return <span key={project.id} className="tbh-rule-choice">
            <Checkbox id={id} checked={projectIds.includes(project.id)} onChange={event => setProjectIds(list => toggle(list, project.id, event.target.checked))}/>
            <label htmlFor={id}>{project.name}</label>
          </span>
        })}
      </div>
    </fieldset>
    {effect && <fieldset className="tbh-rule-field">
      <legend className="tb-section-label">{uiText("只排在這幾天")}</legend>
      <div className="tbh-weekdays">
        {WEEK.map(day => <Pressable key={day} type="button" className="tbh-weekday" aria-pressed={weekdays.includes(day)} aria-label={msg`週${weekdayName(day)}`}
          onClick={() => setWeekdays(list => toggle(list, day, !list.includes(day)))}>{weekdayName(day)}</Pressable>)}
      </div>
    </fieldset>}
    <p className="tb-quiet" role="status">{ruleSummary(effect, names)}</p>
    {failure && <p className="tb-error" role="alert">{failure}</p>}
    <div className="tbh-rule-form-actions">
      <Pressable type="submit" className="tb-button" data-primary aria-disabled={saving || undefined}>{saving ? uiText('正在儲存…') : uiText('儲存')}</Pressable>
      <Pressable type="button" className="tb-button" data-quiet onClick={onDone}>{uiText("取消")}</Pressable>
    </div>
  </form>
}
