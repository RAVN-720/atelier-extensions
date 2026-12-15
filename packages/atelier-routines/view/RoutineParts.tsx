import { Pressable } from '../../../view-ui/Controls'
import { List, ListItem } from '../../../view-ui/Layout'
import { Check, ListChecks, Minus } from 'lucide-react'
import type { RoutineBlock } from '../src/projections'
import type { RoutineDay, RoutineStepState } from '../src/contracts/routines'
import { clock } from './schedule-format'
import { currentStep, handledCount, stepState } from './routine-rules'
import './routine.css'

const MARKER_LABEL: Record<RoutineStepState, string> = { done: '完成', current: '目前這步', todo: '還沒做', skipped: '跳過' }

/** Done = sage disc with a check, current = accent ring, todo = ring, skipped = dashed ring. */
export function StepMarker({ state, decorative = false }: { state: RoutineStepState; decorative?: boolean }) {
  return <span className="rt-marker" data-state={state} role={decorative ? undefined : 'img'} aria-label={decorative ? undefined : MARKER_LABEL[state]} aria-hidden={decorative || undefined}>
    {state === 'done' && <Check size={14} strokeWidth={3} aria-hidden="true"/>}
    {state === 'skipped' && <Minus size={12} strokeWidth={2.4} aria-hidden="true"/>}
  </span>
}

type DayBlock = Pick<RoutineBlock, 'title' | 'start' | 'end'> & Partial<Pick<RoutineBlock, 'routineId' | 'routineProgress'>> & {
  kind: string
  status: string
}

type Progress = RoutineBlock['routineProgress']
const pipStates = (progress: Progress): RoutineStepState[] => Array.from({ length: progress.total }, (_, i) =>
  i < progress.done ? 'done' : i === progress.done && !progress.finished ? 'current' : 'todo')

/** 晨間例行，07:30 到 07:45，完成 2 步，共 4 步 */
export function routineBlockLabel(block: DayBlock): string {
  const progress = block.routineProgress
  const steps = progress ? (progress.finished ? `，做完了，共 ${progress.total} 步` : `，完成 ${progress.done} 步，共 ${progress.total} 步`) : ''
  return `${block.title}，${clock(block.start)} 到 ${clock(block.end)}${steps}`
}

/** A `routine` block on the day axis: icon, title, start, one pip per step. Clicking opens the routine (when the host can). */
export function RoutineBlockContent({ block, onOpen }: { block: DayBlock; onOpen?: (block: DayBlock) => void }) {
  const progress = block.routineProgress
  const inner = <>
    {block.status === 'done' ? <Check size={14} strokeWidth={2.4} aria-hidden="true"/> : <ListChecks size={14} aria-hidden="true"/>}
    <strong>{block.title}</strong>
    <span className="tb-routine-time">{clock(block.start)}</span>
    {progress && <span className="tb-pips" aria-hidden="true">{pipStates(progress).map((state, i) => <i key={i} data-state={state}/>)}</span>}
  </>
  return onOpen && block.routineId
    ? <Pressable type="button" className="tb-routine" aria-label={routineBlockLabel(block)} onClick={() => onOpen(block)}>{inner}</Pressable>
    : <span className="tb-routine" aria-label={routineBlockLabel(block)}>{inner}</span>
}

/** Whether today's routine belongs pinned at the top of the day: started and not finished, or its block is under way. */
export function routineInProgress(day: RoutineDay, blocks: readonly DayBlock[] | undefined): boolean {
  if (day.run.finishedAt !== null) return false
  if (day.run.startedAt !== null) return true
  return Boolean(blocks?.some(block => block.kind === 'routine' && block.routineId === day.routine.id && block.status === 'current'))
}

/** 進行中 · 07:30 開始 — the routine the user is in the middle of, with a bar per step and 繼續. */
export function RoutineNowCard({ day, onOpen }: { day: RoutineDay; onOpen: (day: RoutineDay) => void }) {
  const { routine, run } = day
  const next = currentStep(run)
  const started = run.startedAt !== null
  return <section className="rt-now" aria-label={`進行中的例行：${routine.title}`}>
    <div className="rt-now-top">
      <span className="rt-now-icon"><ListChecks size={16} aria-hidden="true"/></span>
      <div className="rt-now-text">
        <span>{started ? '進行中' : '現在'} · {clock(routine.startMinute)} 開始</span>
        <strong>{routine.title}</strong>
      </div>
      <span className="rt-now-count" aria-label={`完成 ${handledCount(run)} 步，共 ${run.steps.length} 步`}>{handledCount(run)} / {run.steps.length}</span>
    </div>
    <List ordered className="rt-now-steps">
      {run.steps.map(step => <ListItem key={step.id} data-state={stepState(run, step.id)}><i aria-hidden="true"/>{step.title}</ListItem>)}
    </List>
    <div className="rt-now-foot">
      <span>{next ? `下一步：${next.title} ${next.minutes} 分` : '每一步都做了'}</span>
      <Pressable type="button" className="rt-now-go" onClick={() => onOpen(day)}>{started ? '繼續' : '開始'}</Pressable>
    </div>
  </section>
}
