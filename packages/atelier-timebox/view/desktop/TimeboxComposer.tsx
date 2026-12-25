import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Radio } from '../../../../view-ui/Controls'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { AlarmClock, ArrowUp, CalendarDays, Clock, Pin, Repeat, Sparkles } from 'lucide-react'
import type { ItemComplexity, ItemDeadline, ItemPriority, NewItem, RepeatRule, Weekday } from '../../src/shared/contracts/timebox'
import {
  COMPLEXITY_HINT, COMPLEXITY_LABEL, DURATION_CHOICES, PRIORITY_LABEL, TIME_STEP, WEEKDAYS, customRepeatDraft, deadlineLabel, deadlineSentence,
  defaultRepeatEnd, finishCustomRepeat, minutesLabel, repeatLabel, repeatPresetKey, repeatPresets, shortTime, snapNearest, snapUp, weekdayChar,
  type ItemField
} from '../client/timebox-edit'
import { calendarTime, clock, dayName } from '../client/timebox-format'
import type { ItemDraft } from '../client/useTimeboxEdit'
import { DatePickerField } from '../../../../view-ui/DatePickerField'
import { SelectField } from '../../../../view-ui/SelectField'
import { TextField } from '../../../../view-ui/TextField'
import { TimeField } from '../../../../view-ui/TimeField'
import { ChoiceMenu, ComplexityBars, PriorityFlag, complexityName, type ChoiceItem } from './TimeboxMenu'

type MenuName = 'duration' | 'priority' | 'deadline' | 'complexity' | 'time' | 'repeat'
const MENUS: readonly MenuName[] = ['duration', 'priority', 'deadline', 'complexity', 'time', 'repeat']
const NEEDS_TIME = '過去的日子要選時間。'

type Props = {
  draft: ItemDraft
  /** The day shown in the panel: where the item lands, and the repeat presets. */
  date: string
  /** `date` is today. Otherwise the composer names the day and deadlines read 當天 / 隔天. */
  today?: boolean
  /** `date` is before today: a set time is required (自動排 is not offered). */
  past?: boolean
  /** The first time offered for 指定時間 and the deadline: the clock now on today, the work start on other days. Minutes of day. */
  minute: number
  onSubmit: (item: NewItem) => Promise<{ ok: true } | { ok: false; error: string }>
  onClose: () => void
  onLayoutChange?: () => void
  /** Where the custom form's pickers open (inside the panel's hit rect). */
  portalContainer?: HTMLElement
  /** Bumped when a calendar click pins the time: the sentence takes the focus again. */
  focusToken?: number
}

const toMinute = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number)
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : null
}
const fieldValue = (minute: number) => clock(minute)

/** Screen 8: one sentence and one row of icon buttons. Values the user has not touched come from the guess (or the defaults)
 * and show in accent; values they set show in ink. Each button opens a small menu. On a day other than today it names
 * the day; on a past day the item needs a set time. */
export function TimeboxComposer({ draft, date, today = true, past = false, minute, onSubmit, onClose, onLayoutChange, portalContainer, focusToken = 0 }: Props) {
  useUiLocale()
  const input = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState<MenuName | null>(null)
  const [custom, setCustom] = useState<RepeatRule | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const triggers = useMemo(() => Object.fromEntries(MENUS.map(name => [name, { current: null }])) as Record<MenuName, RefObject<HTMLButtonElement | null>>, [])
  const { fields } = draft

  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }) }, [focusToken])
  useLayoutEffect(() => { onLayoutChange?.() }, [menu, custom !== null, error, onLayoutChange]) // eslint-disable-line react-hooks/exhaustive-deps

  const tone = (name: ItemField) => draft.isEdited(name) ? 'set' : 'guess'
  const closeMenu = (refocus: boolean, name: MenuName | null = menu) => {
    setMenu(null)
    if (refocus && name) triggers[name].current?.focus({ preventScroll: true })
  }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (sending) return
    const text = draft.text.trim()
    if (!text) { setError(uiText('先寫要做什麼')); input.current?.focus(); return }
    setSending(true); setError(''); setMenu(null)
    const item = await draft.finish(text)
    if (past && item.fixedStart === null) {
      setSending(false); setError(uiText(NEEDS_TIME))
      triggers.time.current?.focus({ preventScroll: true })
      return
    }
    const result = await onSubmit(item)
    setSending(false)
    if (!result.ok) setError(result.error)
  }

  const keyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key === 'Escape') { event.preventDefault(); onClose() }
  }

  // A set time snaps to 5 minutes once its menu closes (typing stays free while it is open).
  useEffect(() => {
    if (menu === 'time' || fields.fixedStart === null || fields.fixedStart % TIME_STEP === 0 || !draft.isEdited('fixedStart')) return
    draft.set('fixedStart', snapNearest(fields.fixedStart, TIME_STEP))
  }, [menu, fields.fixedStart]) // eslint-disable-line react-hooks/exhaustive-deps

  const nextSlot = Math.max(snapUp(minute, 15), 0)
  const dayWord = today ? uiText('今天') : uiText('當天')
  const named = today ? null : dayName(date)
  const send = named ? msg`排進 ${named}` : uiText('排進今天')
  const needsTime = past && fields.fixedStart === null
  const deadlineDefault = fields.deadline.kind === 'time' ? fields.deadline.minute : Math.max(17 * 60, snapUp(minute + 60, 30))
  const presets = repeatPresets(date)
  const presetKey = repeatPresetKey(fields.repeat, date)

  const menus: Record<MenuName, ChoiceItem[]> = {
    duration: DURATION_CHOICES.map(value => ({ key: String(value), label: minutesLabel(value), checked: fields.estimateMinutes === value, onSelect: () => draft.set('estimateMinutes', value) })),
    priority: (['high', 'normal', 'low'] as ItemPriority[]).map(value => ({
      key: value, label: PRIORITY_LABEL[value], icon: <PriorityFlag priority={value}/>, checked: fields.priority === value, onSelect: () => draft.set('priority', value)
    })),
    deadline: [
      { key: 'time', label: dayWord, name: `${dayWord} ${deadlineLabel({ kind: 'time', minute: deadlineDefault })}`, checked: fields.deadline.kind === 'time',
        onSelect: () => draft.set('deadline', { kind: 'time', minute: deadlineDefault }),
        field: <TimeField aria-label={uiText("截止時間")} size="compact" className="tbh-menu-time" value={fieldValue(deadlineDefault)}
          onChange={value => { const next = toMinute(value); if (next !== null) draft.set('deadline', { kind: 'time', minute: next }) }}/> },
      ...([['today', msg`${dayWord}內`], ['tomorrow', today ? uiText('明天') : uiText('隔天')], ['none', uiText('沒有')]] as const).map(([kind, label]) => ({
        key: kind, label, checked: fields.deadline.kind === kind, onSelect: () => draft.set('deadline', { kind } as ItemDeadline)
      }))
    ],
    complexity: (['high', 'medium', 'low'] as ItemComplexity[]).map(value => ({
      key: value, label: COMPLEXITY_LABEL[value], hint: COMPLEXITY_HINT[value], icon: <ComplexityBars level={value}/>, checked: fields.complexity === value,
      onSelect: () => draft.set('complexity', value)
    })),
    time: [
      { key: 'auto', label: uiText('自動排'), icon: <Sparkles size={16} aria-hidden="true"/>, checked: !past && fields.fixedStart === null, onSelect: () => draft.set('fixedStart', null),
        disabled: past, hint: past ? uiText('過去的日子要選時間') : null },
      { key: 'set', label: uiText('指定時間'), name: msg`指定時間 ${calendarTime(fields.fixedStart ?? nextSlot)}`, icon: <Pin size={16} aria-hidden="true"/>, checked: fields.fixedStart !== null,
        onSelect: () => draft.set('fixedStart', fields.fixedStart ?? nextSlot),
        field: <TimeField aria-label={uiText("開始時間")} size="compact" className="tbh-menu-time" value={fieldValue(fields.fixedStart ?? nextSlot)}
          onChange={value => { const next = toMinute(value); if (next !== null) draft.set('fixedStart', next) }}/> }
    ],
    repeat: [
      ...presets.map(preset => ({ key: preset.key, label: preset.label, checked: presetKey === preset.key, onSelect: () => draft.set('repeat', preset.rule) })),
      { key: 'custom', label: uiText('自訂…'), checked: presetKey === 'custom', keepOpen: true, onSelect: () => { setMenu(null); setCustom(customRepeatDraft(fields.repeat, date)) } }
    ]
  }

  const attr = (name: MenuName, field: ItemField, label: string, valueText: string, content: ReactNode, muted = false, needed = false) =>
    <span className="tbh-attr-wrap">
      <Pressable ref={triggers[name]} type="button" className="tbh-attr" data-tone={needed ? 'needed' : muted ? 'muted' : tone(field)}
        aria-label={`${label} ${valueText}`} title={label} aria-haspopup="menu" aria-expanded={menu === name}
        onClick={() => { setCustom(null); setMenu(current => current === name ? null : name) }}>{content}</Pressable>
      {menu === name && <ChoiceMenu label={label} items={menus[name]} trigger={triggers[name]} onClose={refocus => closeMenu(refocus, name)}
        align={name === 'repeat' || name === 'time' ? 'end' : 'start'}/>}
    </span>

  const repeatSet = fields.repeat !== null
  return <form className="tbh-composer" aria-label={uiText("新增一件事")} onSubmit={event => void submit(event)} onKeyDown={keyDown}>
    {named && <p className="tbh-composer-day"><CalendarDays size={14} aria-hidden="true"/>{named}{past && <span>{uiText("· 已經過了，要選時間")}</span>}</p>}
    <div className="tbh-composer-row">
      <TextField ref={input} aria-label={uiText("要做什麼")} placeholder={uiText("要做什麼？")} value={draft.text} className="tbh-composer-field"
        onChange={value => { draft.setText(value); if (error) setError('') }}/>
      <Pressable type="submit" className="tbh-composer-send" aria-label={send} title={`${send}（Enter）`} aria-disabled={sending || undefined}><ArrowUp size={18} strokeWidth={2.2} aria-hidden="true"/></Pressable>
    </div>
    <div className="tbh-attrs" role="group" aria-label={uiText("時長、優先、截止、複雜度、時間、重複")}>
      {attr('duration', 'estimateMinutes', uiText('時長'), minutesLabel(fields.estimateMinutes), <><Clock size={16} aria-hidden="true"/>{minutesLabel(fields.estimateMinutes)}</>)}
      {attr('priority', 'priority', uiText('優先'), PRIORITY_LABEL[fields.priority], <><PriorityFlag priority={fields.priority}/>{PRIORITY_LABEL[fields.priority]}</>)}
      {attr('deadline', 'deadline', uiText('截止'), deadlineSentence(fields.deadline, today), <><AlarmClock size={16} aria-hidden="true"/>{deadlineLabel(fields.deadline, today)}</>)}
      {attr('complexity', 'complexity', uiText('複雜度'), COMPLEXITY_LABEL[fields.complexity], <ComplexityBars level={fields.complexity}/>)}
      {attr('time', 'fixedStart', uiText('時間'), needsTime ? uiText('還沒選') : fields.fixedStart === null ? uiText('自動排') : msg`指定 ${calendarTime(fields.fixedStart)}`,
        needsTime ? <><Pin size={16} aria-hidden="true"/>{uiText("選時間")}</> : fields.fixedStart === null ? <><Sparkles size={16} aria-hidden="true"/>{uiText("自動排")}</> : <><Pin size={16} aria-hidden="true"/>{shortTime(fields.fixedStart)}</>,
        false, needsTime)}
      {attr('repeat', 'repeat', uiText('重複'), repeatLabel(fields.repeat), <><Repeat size={16} aria-hidden="true"/>{repeatSet && repeatLabel(fields.repeat)}</>, !repeatSet && !custom)}
    </div>
    {custom && <CustomRepeat value={custom} date={date} portalContainer={portalContainer} onChange={setCustom}
      onCancel={() => { setCustom(null); triggers.repeat.current?.focus() }}
      onDone={rule => { draft.set('repeat', rule); setCustom(null); triggers.repeat.current?.focus() }}/>}
    {error && <p className="tbh-composer-error" role="alert">{error}</p>}
  </form>
}

type Unit = RepeatRule['freq']
const UNITS: Array<{ value: Unit; label: string }> = [{ value: 'daily', get label() { return uiText('天') } }, { value: 'weekly', get label() { return uiText('週') } }, { value: 'monthly', get label() { return uiText('月') } }]
const WEEKDAY_NAMES = ['週日', '週一', '週二', '週三', '週四', '週五', '週六']

/** 自訂: every N days/weeks/months, weekdays, ends never / on a date / after N; 返回 and 完成 (board 11). */
function CustomRepeat({ value, date, portalContainer, onChange, onCancel, onDone }: {
  value: RepeatRule; date: string; portalContainer?: HTMLElement
  onChange: (rule: RepeatRule) => void; onCancel: () => void; onDone: (rule: RepeatRule) => void
}) {
  useUiLocale()
  const [every, setEvery] = useState(String(value.interval))
  const [count, setCount] = useState(String(value.ends.kind === 'after' ? value.ends.count : 10))
  const [until, setUntil] = useState(value.ends.kind === 'on' ? value.ends.date : defaultRepeatEnd(date))
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { root.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true }) }, [])
  const ends = value.ends.kind
  const days = value.weekdays ?? []
  const toggle = (day: Weekday) => onChange({ ...value, weekdays: days.includes(day) ? days.filter(entry => entry !== day) : [...days, day] })
  const setEnds = (kind: RepeatRule['ends']['kind']) => onChange({ ...value, ends: kind === 'never' ? { kind } : kind === 'on' ? { kind, date: until } : { kind, count: Number(count) } })
  const done = () => {
    const draft: RepeatRule = { ...value, interval: Number(every), ends: ends === 'never' ? { kind: 'never' } : ends === 'on' ? { kind: 'on', date: until } : { kind: 'after', count: Number(count) } }
    const result = finishCustomRepeat(draft, date)
    if ('error' in result) { setError(result.error); return }
    onDone(result.rule)
  }
  return <div ref={root} className="tbh-custom" role="group" aria-label={uiText("自訂重複")}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); onCancel() }
      else if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT' && !event.nativeEvent.isComposing) { event.preventDefault(); done() }
    }}>
    <div className="tbh-custom-row">
      <span className="tbh-custom-label">{uiText("每")}</span>
      <TextField aria-label={uiText("間隔")} size="compact" inputMode="numeric" className="tbh-custom-number" value={every} onChange={next => { setEvery(next.replace(/\D/g, '')); setError('') }}/>
      <SelectField aria-label={uiText("單位")} size="compact" className="tbh-custom-unit" portalContainer={portalContainer} value={value.freq} options={UNITS}
        onChange={next => onChange({ ...value, freq: next as Unit })}/>
    </div>
    {value.freq === 'weekly' && <div className="tbh-custom-row">
      <span className="tbh-custom-label">{uiText("週幾")}</span>
      <div className="tbh-weekdays">
        {WEEKDAYS.map(day => <Pressable key={day} type="button" className="tbh-weekday" aria-pressed={days.includes(day)} aria-label={uiText(WEEKDAY_NAMES[day])}
          onClick={() => { toggle(day); setError('') }}>{weekdayChar(day)}</Pressable>)}
      </div>
    </div>}
    <div className="tbh-custom-row" data-align="start">
      <span className="tbh-custom-label">{uiText("結束")}</span>
      <div className="tbh-ends" role="radiogroup" aria-label={uiText("結束")}>
        <label className="tbh-end"><Radio name="tbh-repeat-ends" checked={ends === 'never'} onChange={() => setEnds('never')}/>{uiText("永不")}</label>
        <div className="tbh-end">
          <label><Radio name="tbh-repeat-ends" checked={ends === 'on'} onChange={() => setEnds('on')}/>{uiText("日期")}</label>
          <DatePickerField aria-label={uiText("結束日期")} size="compact" portalContainer={portalContainer} value={until} minValue={date}
            onChange={next => { if (next) { setUntil(next); onChange({ ...value, ends: { kind: 'on', date: next } }) } }}/>
        </div>
        <div className="tbh-end">
          <label><Radio name="tbh-repeat-ends" checked={ends === 'after'} onChange={() => setEnds('after')}/>{uiText("重複")}</label>
          <TextField aria-label={uiText("重複次數")} size="compact" inputMode="numeric" className="tbh-custom-number" value={count}
            onChange={next => { const digits = next.replace(/\D/g, ''); setCount(digits); onChange({ ...value, ends: { kind: 'after', count: Number(digits) } }); setError('') }}/>
          <span>{uiText("次")}</span>
        </div>
      </div>
    </div>
    {error && <p className="tbh-composer-error" role="alert">{error}</p>}
    <div className="tbh-custom-actions">
      <Pressable type="button" className="tbh-text-action" onClick={onCancel}>{uiText("返回")}</Pressable>
      <Pressable type="button" className="tbh-solid-action" onClick={done}>{uiText("完成")}</Pressable>
    </div>
  </div>
}
