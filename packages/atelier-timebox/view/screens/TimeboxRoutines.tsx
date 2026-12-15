import { Pressable } from '../../../../view-ui/Controls'
import { List, ListItem } from '../../../../view-ui/Layout'
import { Check, ListChecks } from 'lucide-react'
import type { DayBlock } from '../../src/shared/contracts/timebox'
import type { WorkspaceTransport } from '../client/transport'
import { clock } from '../client/timebox-format'
import { useSharedRead } from '../client/useTimebox'
import './routines.css'

type RoutineStepState = 'done' | 'current' | 'todo' | 'skipped'

interface RoutineDay {
  routine: { id: string; title: string; startMinute: number }
  run: {
    date: string
    startedAt: number | null
    finishedAt: number | null
    steps: Array<{ id: string; title: string; minutes: number }>
    stepStates: Record<string, RoutineStepState>
  }
}

export interface OpenRoutineEvent {
  routineId: string
  date: string
  today: boolean
  at: number
}

export function useRoutineToday(client: WorkspaceTransport | null) {
  const { value } = useSharedRead<RoutineDay[]>(client, client ? 'routine:today' : null,
    (transport, signal) => transport.call('routine.today', undefined, undefined, signal), 60_000)
  return Array.isArray(value) ? value.filter(day => typeof day?.routine?.id === 'string' && Array.isArray(day.run?.steps)) : []
}

type Progress = NonNullable<DayBlock['routineProgress']>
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
  const stepState = (id: string) => run.stepStates?.[id] ?? 'todo'
  const next = run.steps.find(step => stepState(step.id) === 'current')
  const handled = run.steps.filter(step => stepState(step.id) === 'done' || stepState(step.id) === 'skipped').length
  const started = run.startedAt !== null
  return <section className="rt-now" aria-label={`進行中的例行：${routine.title}`}>
    <div className="rt-now-top">
      <span className="rt-now-icon"><ListChecks size={16} aria-hidden="true"/></span>
      <div className="rt-now-text">
        <span>{started ? '進行中' : '現在'} · {clock(routine.startMinute)} 開始</span>
        <strong>{routine.title}</strong>
      </div>
      <span className="rt-now-count" aria-label={`完成 ${handled} 步，共 ${run.steps.length} 步`}>{handled} / {run.steps.length}</span>
    </div>
    <List ordered className="rt-now-steps">
      {run.steps.map(step => <ListItem key={step.id} data-state={stepState(step.id)}><i aria-hidden="true"/>{step.title}</ListItem>)}
    </List>
    <div className="rt-now-foot">
      <span>{next ? `下一步：${next.title} ${next.minutes} 分` : '每一步都做了'}</span>
      <Pressable type="button" className="rt-now-go" onClick={() => onOpen(day)}>{started ? '繼續' : '開始'}</Pressable>
    </div>
  </section>
}
