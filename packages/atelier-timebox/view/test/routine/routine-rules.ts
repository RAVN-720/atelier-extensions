import type { MoveId, Routine, RoutineDay, RoutineInterval, RoutineRun, RoutineStep, RoutineStepState } from './contracts'
import { repeatLabel } from '../../client/timebox-edit'
import { clock, minuteOfDay } from '../../client/timebox-format'
import { moveInfo } from './moves'

/** Pure wording and run arithmetic for routines (docs/routines.md), shared by the screens and the preview mock. */

/** What one tick records for a step: its items, or the step itself when it has none. */
export function tickIds(step: RoutineStep): string[] {
  return step.items.length ? step.items.map(item => item.id) : [step.id]
}

export function stepState(run: RoutineRun, stepId: string): RoutineStepState {
  return run.stepStates[stepId] ?? 'todo'
}

/** The first step neither done nor skipped. */
export function currentStep(run: RoutineRun): RoutineStep | null {
  return run.steps.find(step => stepState(run, step.id) === 'current') ?? null
}

/** Steps that are behind the user: done or skipped. */
export function handledCount(run: RoutineRun): number {
  return run.steps.filter(step => { const state = stepState(run, step.id); return state === 'done' || state === 'skipped' }).length
}

/** Step states from the ticks: all ticked → done, skipped stays skipped, a done step loses its done when one of its ticks is undone.
 * The first step left open is current. `undone` names ticks just removed (they reopen a done step). */
export function deriveStates(steps: RoutineStep[], checked: ReadonlySet<string>, previous: Record<string, RoutineStepState>, undone: ReadonlySet<string> = new Set()): Record<string, RoutineStepState> {
  const states: Record<string, RoutineStepState> = {}
  for (const step of steps) {
    const ids = tickIds(step)
    const before = previous[step.id] ?? 'todo'
    if (ids.every(id => checked.has(id))) states[step.id] = 'done'
    else if (before === 'done' && !ids.some(id => undone.has(id))) states[step.id] = 'done'
    else if (before === 'skipped') states[step.id] = 'skipped'
    else states[step.id] = 'todo'
  }
  const open = steps.find(step => states[step.id] === 'todo')
  if (open) states[open.id] = 'current'
  return states
}

/** The confirmed day with the user's ticks (and energy answer) that the host has not confirmed yet laid over it. */
export function withPending(day: RoutineDay, checks: ReadonlyMap<string, boolean>, energy: number | null = null): RoutineDay {
  if (!checks.size && energy === null) return day
  const checked = new Set(day.run.checked)
  const undone = new Set<string>()
  for (const [id, done] of checks) {
    if (done) checked.add(id)
    else { checked.delete(id); undone.add(id) }
  }
  const run: RoutineRun = {
    ...day.run,
    checked: [...checked],
    stepStates: checks.size ? deriveStates(day.run.steps, checked, day.run.stepStates, undone) : day.run.stepStates,
    startedAt: day.run.startedAt ?? (checks.size ? Date.now() : null),
    energy: energy ?? day.run.energy
  }
  return { ...day, run }
}

// ─── Wording ────────────────────────────────────────────────────────────────

/** 40 秒, 1 分, 1 分 30 秒 */
export function secondsLabel(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  if (whole < 60) return `${whole} 秒`
  const minutes = Math.floor(whole / 60), rest = whole % 60
  return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`
}

/** 7:40 for a countdown. */
export function countdownLabel(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** Seconds an interval takes: every move each round, a rest between moves (none after the last). */
export function intervalSeconds(interval: RoutineInterval): number {
  const moves = interval.moves.length * interval.rounds
  return moves * interval.workSeconds + Math.max(0, moves - 1) * interval.restSeconds
}

export function intervalSentence(interval: RoutineInterval): string {
  return `${interval.rounds} 輪，每個動作做 ${interval.workSeconds} 秒、休息 ${interval.restSeconds} 秒，全息人形帶你做。`
}

export function routineMinutes(steps: RoutineStep[]): number {
  return steps.reduce((sum, step) => sum + step.minutes, 0)
}

const remindLabel = ({ phone, desktop }: Routine['remind']) => phone && desktop ? '手機和桌面提醒' : phone ? '手機提醒' : desktop ? '桌面提醒' : '不提醒'

/** 每天 07:30 · 約 15 分 · 手機和桌面提醒 */
export function scheduleLine(routine: Routine): string {
  return `${repeatLabel(routine.repeat)} ${clock(routine.startMinute)} · 約 ${routineMinutes(routine.steps)} 分 · ${remindLabel(routine.remind)}`
}

/** A proposal card row: 見光、暖身 4 項、主課表跟練：深蹲、伏地挺身…、收操 3 項. */
export function stepListLabel(step: RoutineStep): string {
  if (step.kind === 'interval' && step.interval) return `${step.title}跟練：${step.interval.moves.map(move => moveInfo(move).short).join('、')}`
  if (step.kind === 'check' && step.items.length > 1) return `${step.title} ${step.items.length} 項`
  return step.title
}

/** 主課表每週加量：1 輪 → 2 輪 → 3 輪 → 第 4 週換跳躍深蹲。 One line per interval step that has rules. */
export function progressionLines(routine: Routine): string[] {
  return routine.steps.flatMap(step => {
    const notes = routine.progression.filter(rule => rule.stepId === step.id).sort((a, b) => a.fromWeek - b.fromWeek).map(rule => rule.note)
    return notes.length ? [`${step.title}每週加量：${notes.join(' → ')}。`] : []
  })
}

/** 07:32 from an instant. */
export function timeOf(at: number): string {
  return clock(minuteOfDay(at))
}

const WEEKDAY_CHARS = ['日', '一', '二', '三', '四', '五', '六']
/** 一 for a Monday. */
export function weekdayChar(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return WEEKDAY_CHARS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
}

/** 07:46 做完 · 用了 16 分 · 4 步全做 */
export function finishLine(run: RoutineRun): string {
  const done = run.steps.filter(step => stepState(run, step.id) === 'done').length
  const skipped = run.steps.filter(step => stepState(run, step.id) === 'skipped').length
  const steps = skipped ? `${done} 步做完、跳過 ${skipped} 步` : done === run.steps.length ? `${done} 步全做` : `${done} 步做完`
  const parts = [
    ...(run.finishedAt ? [`${timeOf(run.finishedAt)} 做完`] : []),
    ...(run.finishedAt && run.startedAt ? [`用了 ${Math.max(1, Math.round((run.finishedAt - run.startedAt) / 60_000))} 分`] : []),
    steps
  ]
  return parts.join(' · ')
}

// ─── Guided training ────────────────────────────────────────────────────────

export const READY_SECONDS = 5

export interface Segment {
  kind: 'ready' | 'work' | 'rest'
  seconds: number
  /** The move done (work) or coming next (ready, rest); null for a timer step or an item without a move. */
  move: MoveId | null
  /** 0-based round and move index of the work this segment belongs to (rest/ready: the next work); a guided check step's index is the item's. */
  round: number
  index: number
  /** Guided check steps: the item this segment times (ready: the first one). */
  itemId?: string
}

/** A check step the hologram leads: every item is timed and at least one has a move. */
export function isGuidedCheck(step: RoutineStep): boolean {
  return step.kind === 'check' && step.items.length > 0
    && step.items.every(item => typeof item.seconds === 'number' && item.seconds > 0)
    && step.items.some(item => Boolean(item.moveId))
}

/** Steps the checklist opens guided training for: timer, interval and guided check steps. */
export function isTrainable(step: RoutineStep): boolean {
  return step.kind !== 'check' || isGuidedCheck(step)
}

/** 5 s ready, then work/rest per move and round (no rest after the last move). A timer step is one countdown.
 * A guided check step works its items in order without rest, leaving out items in `checked` (all of them when every one is). */
export function segmentsFor(step: RoutineStep, checked: ReadonlySet<string> = new Set()): Segment[] {
  if (isGuidedCheck(step)) {
    const items = step.items.map((item, index) => ({ item, index }))
    const open = items.filter(({ item }) => !checked.has(item.id))
    const todo = open.length ? open : items
    const work = todo.map(({ item, index }): Segment => ({ kind: 'work', seconds: item.seconds!, move: item.moveId ?? null, round: 0, index, itemId: item.id }))
    return [{ ...work[0], kind: 'ready', seconds: READY_SECONDS }, ...work]
  }
  const segments: Segment[] = [{ kind: 'ready', seconds: READY_SECONDS, move: step.interval?.moves[0] ?? null, round: 0, index: 0 }]
  const interval = step.kind === 'interval' ? step.interval : undefined
  if (!interval || !interval.moves.length) {
    segments.push({ kind: 'work', seconds: Math.max(1, step.minutes) * 60, move: null, round: 0, index: 0 })
    return segments
  }
  const { moves, rounds, workSeconds, restSeconds } = interval
  for (let round = 0; round < rounds; round++) {
    for (let index = 0; index < moves.length; index++) {
      segments.push({ kind: 'work', seconds: workSeconds, move: moves[index], round, index })
      const last = round === rounds - 1 && index === moves.length - 1
      if (!last && restSeconds > 0) {
        const nextIndex = index === moves.length - 1 ? 0 : index + 1
        const nextRound = index === moves.length - 1 ? round + 1 : round
        segments.push({ kind: 'rest', seconds: restSeconds, move: moves[nextIndex], round: nextRound, index: nextIndex })
      }
    }
  }
  return segments
}
