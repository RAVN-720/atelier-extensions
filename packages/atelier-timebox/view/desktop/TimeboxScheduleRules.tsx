import { Pressable, Checkbox } from '../../../../view-ui/Controls'
import { EmptyState, List, ListItem } from '../../../../view-ui/Layout'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import type { ScheduleRule, ScheduleRuleEffect, ScheduleRules, Weekday } from '../../src/shared/contracts/timebox'
import { checkScheduleRule, RULE_TEXT_MAX, ruleSummary } from '../../src/shared/timebox-schedule-rules'
import { weekdayName } from '../../src/shared/timebox-time'
import type { WorkspaceClient } from '../client/transport'
import { useScheduleRules, type ScheduleRulesRead } from '../client/useTimebox'
import { ScreenHeader } from '../screens/TimeboxParts'
import { LoadingSkeleton } from '../controls/LoadingSkeleton'
import { TextArea } from '../controls/TextArea'

type Props = { client: WorkspaceClient; onBack: () => void; headerEnd?: ReactNode }

const WEEK: Weekday[] = [1, 2, 3, 4, 5, 6, 0]

/** The rules the user (or an agent) writes for planning, each as a sentence; a rule that names projects and days is followed, the rest are kept as notes. */
export function TimeboxScheduleRules({ client, onBack, headerEnd }: Props) {
  const read = useScheduleRules(client)
  const { rules, error } = read
  return <section className="tb-screen tbh-rules" aria-label="排程規則">
    <ScreenHeader title="排程規則" backLabel="回到行事曆" onBack={onBack} end={headerEnd}/>
    {!rules ? error ? <p className="tb-error" role="alert">讀不到排程規則：{error}</p> : <LoadingSkeleton label="排程規則"/>
      : <>
        {error && <p className="tb-note" role="status">最新的規則讀取失敗，顯示的是上次結果。</p>}
        <RuleList read={read} rules={rules}/>
      </>}
  </section>
}

function RuleList({ read, rules }: { read: ScheduleRulesRead; rules: ScheduleRules }) {
  /** The rule being edited, `'new'` for a new one. */
  const [editing, setEditing] = useState<string | null>(null)
  const names = new Map(rules.projects.map(project => [project.id, project.name]))
  return <>
    <p className="tb-quiet">排計畫時照這些規則做；已經排好的日子不會跟著改，下次排或改的時候才照新規則。</p>
    {rules.rules.length === 0 && editing !== 'new' && <EmptyState className="tb-empty">還沒有規則。</EmptyState>}
    {rules.rules.length > 0 && <List className="tb-list tbh-rule-list" aria-label="規則">
      {rules.rules.map(rule => <ListItem key={rule.id} className="tb-row tbh-rule-row">
        {editing === rule.id
          ? <RuleForm read={read} rules={rules} rule={rule} onDone={() => setEditing(null)}/>
          : <RuleRow read={read} rule={rule} summary={ruleSummary(rule.effect, names)} onEdit={() => setEditing(rule.id)}/>}
      </ListItem>)}
    </List>}
    {editing === 'new' ? <RuleForm read={read} rules={rules} onDone={() => setEditing(null)}/>
      : <Pressable type="button" className="tb-button tbh-rule-add" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true"/>新增規則</Pressable>}
  </>
}

function RuleRow({ read, rule, summary, onEdit }: { read: ScheduleRulesRead; rule: ScheduleRule; summary: string; onEdit: () => void }) {
  const [asking, setAsking] = useState(false)
  const [failure, setFailure] = useState('')
  const working = useRef(false)
  const remove = async () => {
    if (working.current) return
    working.current = true; setFailure('')
    try {
      const outcome = await read.remove(rule.id)
      if (!outcome.ok) { setFailure(outcome.error); setAsking(false) }
    } finally { working.current = false }
  }
  return <div className="tbh-rule">
    <div className="tb-row-main">
      <span className="tbh-rule-text">{rule.text}</span>
      <span className="tbh-rule-meta">
        <span className="tbh-rule-tag" data-enforced={rule.effect ? true : undefined}>{rule.effect ? '照做中' : '只記錄'}</span>
        <span>{rule.effect ? summary : '排程還不會照做'}</span>
        {rule.author === 'agent' && <span className="tb-row-note">agent 寫的</span>}
      </span>
      {failure && <p className="tb-error" role="alert">沒有刪掉：{failure}</p>}
    </div>
    <div className="tbh-rule-actions">
      {asking ? <>
        <Pressable type="button" className="tb-text-button" data-tone="danger" onClick={() => void remove()}>確定刪除</Pressable>
        <Pressable type="button" className="tb-text-button" onClick={() => setAsking(false)}>不要刪</Pressable>
      </> : <>
        <Pressable type="button" className="tb-text-button" aria-label={`編輯「${rule.text}」`} onClick={onEdit}>編輯</Pressable>
        <Pressable type="button" className="tb-text-button" aria-label={`刪除「${rule.text}」`} onClick={() => setAsking(true)}>刪除</Pressable>
      </>}
    </div>
  </div>
}

/** A rule as a sentence; picking projects and days makes planning follow it, no project keeps it as a note. */
function RuleForm({ read, rules, rule, onDone }: { read: ScheduleRulesRead; rules: ScheduleRules; rule?: ScheduleRule; onDone: () => void }) {
  const base = useId()
  const [text, setText] = useState(rule?.text ?? '')
  const [projectIds, setProjectIds] = useState<string[]>(rule?.effect?.projectIds ?? [])
  const [weekdays, setWeekdays] = useState<Weekday[]>(rule?.effect?.weekdays ?? [1, 2, 3, 4, 5])
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  const working = useRef(false)
  const effect: ScheduleRuleEffect | null = projectIds.length ? { kind: 'projectDays', projectIds, weekdays } : null
  const names = new Map(rules.projects.map(project => [project.id, project.name]))
  // A project the rule names but the list no longer has stays checked, so saving does not drop it silently.
  const projects = [...rules.projects, ...projectIds.filter(id => !names.has(id)).map(id => ({ id, name: '已刪除的專案' }))]
  const toggle = <T,>(list: T[], value: T, on: boolean) => on ? [...list, value] : list.filter(entry => entry !== value)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (working.current) return
    let clean: { text: string; effect: ScheduleRuleEffect | null }
    try { clean = checkScheduleRule({ text, effect }, new Set(projects.map(project => project.id))) }
    catch (problem) { setFailure(problem instanceof Error ? problem.message : String(problem)); return }
    working.current = true; setSaving(true); setFailure('')
    try {
      const outcome = await read.save({ ...(rule ? { id: rule.id } : {}), ...clean })
      if (outcome.ok) onDone()
      else setFailure(outcome.error)
    } finally { working.current = false; setSaving(false) }
  }

  return <form className="tbh-rule-form" aria-label={rule ? '編輯規則' : '新增規則'} onSubmit={event => void submit(event)}>
    <TextArea label="規則" placeholder="例如：平日才做 Shop，週末做自己的專案" rows={2} value={text} onChange={setText} autoFocus
      description={text.length > RULE_TEXT_MAX ? `最多 ${RULE_TEXT_MAX} 字` : undefined}/>
    <fieldset className="tbh-rule-field">
      <legend className="tb-section-label">管哪些專案（不選就只記錄）</legend>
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
      <legend className="tb-section-label">只排在這幾天</legend>
      <div className="tbh-weekdays">
        {WEEK.map(day => <Pressable key={day} type="button" className="tbh-weekday" aria-pressed={weekdays.includes(day)} aria-label={`週${weekdayName(day)}`}
          onClick={() => setWeekdays(list => toggle(list, day, !list.includes(day)))}>{weekdayName(day)}</Pressable>)}
      </div>
    </fieldset>}
    <p className="tb-quiet" role="status">{ruleSummary(effect, names)}</p>
    {failure && <p className="tb-error" role="alert">{failure}</p>}
    <div className="tbh-rule-form-actions">
      <Pressable type="submit" className="tb-button" data-primary aria-disabled={saving || undefined}>{saving ? '正在儲存…' : '儲存'}</Pressable>
      <Pressable type="button" className="tb-button" data-quiet onClick={onDone}>取消</Pressable>
    </div>
  </form>
}
