import { Pressable } from '../../../view-ui/Controls'
import { List, ListItem, PageHeader } from '../../../view-ui/Layout'
import { Check, ChevronLeft, Info, Play, Smartphone } from 'lucide-react'
import type { RoutineDay, RoutineItem, RoutineRun, RoutineStep } from '../src/contracts/routines'
import { clock, longDate, minuteOfDay, weekday } from './schedule-format'
import { currentStep, handledCount, intervalSentence, isTrainable, routineMinutes, secondsLabel, stepState, tickIds, timeOf } from './routine-rules'
import { moveInfo } from './moves'
import { StepMarker } from './RoutineParts'

type Props = {
  day: RoutineDay
  /** Host clock, epoch ms. */
  at: number
  /** A read failure that lasted: the list stays, a quiet note says it may be old. */
  stale: boolean
  writeError: string
  onBack: () => void
  onCheck: (itemId: string, done: boolean) => void
  onTrain: (step: RoutineStep) => void
  onSkip: (step: RoutineStep) => void
  onComplete: () => void
}

/** 已進行 8 分 · 預計 07:46 做完 / 約 15 分 / 07:46 做完 */
function progressNote(run: RoutineRun, at: number): string {
  if (run.finishedAt) return `${timeOf(run.finishedAt)} 做完`
  const left = run.steps.filter(step => { const state = stepState(run, step.id); return state === 'current' || state === 'todo' }).reduce((sum, step) => sum + step.minutes, 0)
  if (!run.startedAt) return `約 ${routineMinutes(run.steps)} 分`
  const elapsed = Math.max(0, Math.floor((at - run.startedAt) / 60_000))
  return `已進行 ${elapsed} 分 · 預計 ${clock(Math.min(24 * 60 - 1, Math.round(minuteOfDay(at)) + left))} 做完`
}

function stepMeta(run: RoutineRun, step: RoutineStep): string {
  const state = stepState(run, step.id)
  const doneAt = run.stepDoneAt[step.id]
  if (state === 'done' && doneAt) return `${step.minutes} 分 · ${timeOf(doneAt)} 做完`
  if (state === 'skipped') return `${step.minutes} 分 · 跳過`
  return `${step.minutes} 分`
}

/** The routine's checklist (canvas board 3): segmented progress weighted by minutes, the rules, each step's state, tickable items,
 * and one primary action for the step at hand. */
export function RoutineChecklist({ day, at, stale, writeError, onBack, onCheck, onTrain, onSkip, onComplete }: Props) {
  const { routine, run } = day
  const checked = new Set(run.checked)
  const current = currentStep(run)
  const primary = primaryAction(current, routine.title, checked)
  const train = current !== null && (current.kind !== 'check' || (isTrainable(current) && !tickIds(current).every(id => checked.has(id))))
  const runPrimary = () => {
    if (!current) { onComplete(); return }
    if (train) { onTrain(current); return }
    for (const id of tickIds(current)) if (!checked.has(id)) onCheck(id, true)
  }
  return <section className="rt-flow rt-list" aria-label={routine.title}>
    <PageHeader className="rt-head">
      <Pressable type="button" className="rt-icon" aria-label="回到行事曆" title="回到行事曆" onClick={onBack}><ChevronLeft size={20} aria-hidden="true"/></Pressable>
      <div className="rt-head-text">
        <h1>{routine.title}</h1>
        <p>{longDate(run.date)} {weekday(run.date)} · {clock(routine.startMinute)} 開始 · 第 {run.week} 週</p>
      </div>
    </PageHeader>
    <section className="rt-progress" aria-label="進度">
      <div className="rt-progress-line">
        <strong>{handledCount(run)} / {run.steps.length} 步</strong>
        <span>{progressNote(run, at)}</span>
      </div>
      <div className="rt-segments" aria-hidden="true">
        {run.steps.map(step => <i key={step.id} data-state={stepState(run, step.id)} style={{ flexGrow: Math.max(1, step.minutes) }}/>)}
      </div>
      {routine.rules.map(rule => <p key={rule} className="rt-rule">{/手機/.test(rule) ? <Smartphone size={14} aria-hidden="true"/> : <Info size={14} aria-hidden="true"/>}{rule}</p>)}
    </section>
    {stale && <p className="rt-stale" role="status">最新進度讀取失敗，顯示的是上次結果。</p>}
    <div className="rt-body">
      {run.steps.map(step => <StepSection key={step.id} run={run} step={step} checked={checked} onCheck={onCheck}/>)}
    </div>
    <footer className="rt-foot">
      <Pressable type="button" className="rt-primary" onClick={runPrimary}>
        {train && <Play size={16} fill="currentColor" aria-hidden="true"/>}{primary}
      </Pressable>
      {current && <Pressable type="button" className="rt-secondary" onClick={() => onSkip(current)}>跳過這步</Pressable>}
      {writeError && <p className="rt-error" role="alert">沒有存到：{writeError}</p>}
    </footer>
  </section>
}

/** 開始跟練主課表 (interval, guided check) / 開始見光 (timer) / 收操做完了 (check) / 完成晨間例行 */
function primaryAction(current: RoutineStep | null, title: string, checked: ReadonlySet<string>): string {
  if (!current) return `完成${title}`
  if (current.kind === 'interval') return `開始跟練${current.title}`
  if (current.kind === 'timer') return `開始${current.title}`
  if (tickIds(current).every(id => checked.has(id))) return `完成${title}`
  return isTrainable(current) ? `開始跟練${current.title}` : `${current.title}做完了`
}

function StepSection({ run, step, checked, onCheck }: { run: RoutineRun; step: RoutineStep; checked: ReadonlySet<string>; onCheck: (itemId: string, done: boolean) => void }) {
  const state = stepState(run, step.id)
  const itemless = step.kind === 'check' && !step.items.length
  const ticked = checked.has(step.id)
  const interval = step.kind === 'interval' ? step.interval : undefined
  return <section className="rt-step" data-state={state} aria-label={step.title}>
    {itemless
      ? <Pressable type="button" className="rt-marker-button" aria-pressed={ticked} aria-label={`${step.title}做完了`} title={ticked ? '取消勾選' : '做完了'} onClick={() => onCheck(step.id, !ticked)}>
        <StepMarker state={state} decorative/>
      </Pressable>
      : <StepMarker state={state}/>}
    <div className="rt-step-main">
      <div className="rt-step-top"><h2>{step.title}</h2><span>{stepMeta(run, step)}</span></div>
      {interval && <p className="rt-step-note">{intervalSentence(interval)}</p>}
      {step.note && <p className="rt-step-note">{step.note}</p>}
      {interval && <List ordered className="rt-moves" aria-label="動作">
        {interval.moves.map((move, i) => <ListItem key={`${move}-${i}`}>
          <span aria-hidden="true">{i + 1}</span><span>{moveInfo(move).name}</span><span className="rt-move-time">{interval.workSeconds} 秒 × {interval.rounds}</span>
        </ListItem>)}
      </List>}
      {step.items.length > 0 && <div className="rt-items">
        {step.items.map(item => <ItemRow key={item.id} item={item} done={checked.has(item.id)} onToggle={() => onCheck(item.id, !checked.has(item.id))}/>)}
      </div>}
    </div>
  </section>
}

function ItemRow({ item, done, onToggle }: { item: RoutineItem; done: boolean; onToggle: () => void }) {
  return <Pressable type="button" className="rt-tick" aria-pressed={done} onClick={onToggle}>
    <span className="rt-box" aria-hidden="true">{done && <Check size={12} strokeWidth={3.5}/>}</span>
    <span className="rt-tick-title">{item.title}</span>
    {item.seconds !== null && <span className="rt-tick-time">{secondsLabel(item.seconds)}</span>}
  </Pressable>
}
