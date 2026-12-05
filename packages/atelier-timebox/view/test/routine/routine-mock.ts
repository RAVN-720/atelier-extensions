import type { DayBlock, RepeatRule } from '../../../src/shared/contracts/timebox'
import type { Routine, RoutineDay, RoutineDraft, RoutineProcedures, RoutineRun, RoutineStep, RoutineStepState, RoutineStatus } from './contracts'
import { minuteOfDay, shiftDate } from '../../client/timebox-format'
import { deriveStates, handledCount, intervalSeconds, tickIds } from './routine-rules'

/** Moments of the user's 晨間例行 on the canvas sample day (Monday 2026-11-09, week 2) the preview can show:
 * fresh (not started), progress (見光 and 暖身 done, 主課表 current — the canvas), done (finished at 07:46), none (no routines). */
export type RoutineScenario = 'fresh' | 'progress' | 'done' | 'none'
export const ROUTINE_SCENARIOS: readonly RoutineScenario[] = ['fresh', 'progress', 'done', 'none']

export interface RoutineMock {
  handles(path: string): boolean
  call(path: string, input?: unknown): unknown
  /** `routine` blocks for a date, as the host puts them on the timebox day. */
  blocksFor(date: string): DayBlock[]
  setScenario(scenario: RoutineScenario): void
  scenario(): RoutineScenario
}

const DAILY: RepeatRule = { freq: 'daily', interval: 1, ends: { kind: 'never' } }
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
export const ROUTINE_ID = 'routine-wake'
export const PROPOSAL_ID = 'routine-wake-proposal'
/** The mock chat that proposed it (「Sketching the week」). */
export const PROPOSAL_CHAT = 'c1'

const utc = (date: string) => { const [y, m, d] = date.split('-').map(Number); return Date.UTC(y, m - 1, d) }
const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY)
const weekdayOf = (date: string) => new Date(utc(date)).getUTCDay()
/** Local instant of a minute on a date. */
const at = (date: string, minute: number) => { const [y, m, d] = date.split('-').map(Number); return new Date(y, m - 1, d, 0, minute).getTime() }
function fail(message: string): never { throw new Error(message) }

function wakeSteps(): RoutineStep[] {
  return [
    { id: 'light', kind: 'check', title: '見光', note: '拉開窗簾或站到陽台，順便喝一杯水。', minutes: 2, items: [] },
    { id: 'warm', kind: 'check', title: '暖身', note: null, minutes: 3, items: [
      { id: 'warm-1', title: '原地踏步', seconds: 60, moveId: 'march' },
      { id: 'warm-2', title: '手臂畫圈', seconds: 30, moveId: 'armcircle' },
      { id: 'warm-3', title: '轉髖', seconds: 30, moveId: 'hipcircle' },
      { id: 'warm-4', title: '貓牛式', seconds: 60, moveId: 'catcow' }
    ] },
    { id: 'main', kind: 'interval', title: '主課表', note: null, minutes: 4, items: [],
      interval: { moves: ['squat', 'pushup', 'jack', 'plank'], workSeconds: 40, restSeconds: 20, rounds: 1 } },
    { id: 'cool', kind: 'check', title: '收操', note: null, minutes: 2, items: [
      { id: 'cool-1', title: '大腿前側伸展', seconds: 40, moveId: 'quadstretch' },
      { id: 'cool-2', title: '大腿後側伸展', seconds: 40, moveId: 'hamstretch' },
      { id: 'cool-3', title: '胸口打開伸展', seconds: 40, moveId: 'chestopener' }
    ] }
  ]
}

function wakeDraft(status: RoutineStatus, startDate: string, sourceChatId: string | null): RoutineDraft {
  return {
    title: '晨間例行', status, repeat: DAILY, startMinute: 450, startDate, rules: ['動作放慢，不舒服就停'], steps: wakeSteps(),
    progression: [
      { fromWeek: 1, stepId: 'main', rounds: 1, note: '1 輪' },
      { fromWeek: 2, stepId: 'main', rounds: 2, note: '2 輪' },
      { fromWeek: 3, stepId: 'main', rounds: 3, note: '3 輪' },
      // No jump-squat move yet: week 4 is a note only.
      { fromWeek: 4, stepId: 'main', note: '第 4 週換跳躍深蹲' }
    ],
    remind: { phone: true, desktop: true }, sourceChatId
  }
}

/** Whether a routine falls on `date` (daily every N days, weekly on its weekdays, monthly on its day). */
function occurs(routine: Routine, date: string): boolean {
  const offset = daysBetween(routine.startDate, date)
  if (offset < 0 || routine.status !== 'active') return false
  const { repeat } = routine
  if (repeat.ends.kind === 'on' && date > repeat.ends.date) return false
  const interval = Math.max(1, repeat.interval)
  if (repeat.freq === 'daily') return offset % interval === 0
  if (repeat.freq === 'weekly') return (repeat.weekdays ?? []).includes(weekdayOf(date) as never) && Math.floor(offset / 7) % interval === 0
  return Number(date.slice(8)) === repeat.monthDay
}

export const weekOf = (routine: Routine, date: string) => Math.max(1, Math.floor(daysBetween(routine.startDate, date) / 7) + 1)

/** The routine's steps with week N's progression applied, minutes recomputed for interval steps. */
export function stepsForWeek(routine: Routine, week: number): RoutineStep[] {
  const steps = routine.steps.map(step => ({ ...step, items: step.items.map(item => ({ ...item })), ...(step.interval ? { interval: { ...step.interval, moves: [...step.interval.moves] } } : {}) }))
  for (const rule of [...routine.progression].filter(rule => rule.fromWeek <= week).sort((a, b) => a.fromWeek - b.fromWeek)) {
    const interval = steps.find(step => step.id === rule.stepId)?.interval
    if (!interval) continue
    if (rule.rounds !== undefined) interval.rounds = rule.rounds
    if (rule.workSeconds !== undefined) interval.workSeconds = rule.workSeconds
    if (rule.restSeconds !== undefined) interval.restSeconds = rule.restSeconds
    for (const swap of rule.swap ?? []) interval.moves = interval.moves.map(move => move === swap.from ? swap.to : move)
  }
  for (const step of steps) if (step.interval) step.minutes = Math.ceil(intervalSeconds(step.interval) / 60)
  return steps
}

interface Stored { checked: string[]; stepStates: Record<string, RoutineStepState>; stepDoneAt: Record<string, number>; startedAt: number | null; finishedAt: number | null; energy: number | null }

export function createRoutineMock(options: { now: () => number; today: string; scenario?: RoutineScenario; emit: () => void }): RoutineMock {
  const { now, today, emit } = options
  let current: RoutineScenario = 'progress'
  let routines = new Map<string, Routine>()
  let runs = new Map<string, Stored>()
  const runKey = (routineId: string, date: string) => `${routineId}:${date}`

  const reset = (scenario: RoutineScenario) => {
    if (!ROUTINE_SCENARIOS.includes(scenario)) fail(`預覽沒有「${scenario}」這個例行情境`)
    current = scenario
    routines = new Map(); runs = new Map()
    if (scenario === 'none') return
    const created = at('2026-11-01', 22 * 60)
    const active: Routine = { ...wakeDraft('active', '2026-11-02', null), id: ROUTINE_ID, author: 'agent', createdAt: created, updatedAt: created }
    const proposal: Routine = { ...wakeDraft('proposed', shiftDate(today, 1), PROPOSAL_CHAT), id: PROPOSAL_ID, author: 'agent', createdAt: created, updatedAt: created }
    routines.set(active.id, active); routines.set(proposal.id, proposal)
    // Last week: done every day but Thursday, with energy answers.
    const energies: Record<string, number> = { '2026-11-02': 2, '2026-11-03': 2, '2026-11-04': 3, '2026-11-06': 3, '2026-11-07': 3, '2026-11-08': 4 }
    for (const [date, energy] of Object.entries(energies)) {
      const steps = stepsForWeek(active, weekOf(active, date))
      const all = steps.flatMap(tickIds)
      runs.set(runKey(active.id, date), { checked: all, stepStates: Object.fromEntries(steps.map(step => [step.id, 'done'])), stepDoneAt: {},
        startedAt: at(date, 452), finishedAt: at(date, 468), energy })
    }
    if (scenario === 'fresh') return
    const steps = stepsForWeek(active, weekOf(active, today))
    const done = scenario === 'done' ? steps : steps.slice(0, 2)
    const checked = done.flatMap(tickIds)
    const doneAt = scenario === 'done' ? [452, 456, 465, 466] : [452, 456]
    runs.set(runKey(active.id, today), {
      checked,
      stepStates: deriveStates(steps, new Set(checked), {}),
      stepDoneAt: Object.fromEntries(done.map((step, i) => [step.id, at(today, doneAt[i])])),
      startedAt: at(today, 450), finishedAt: scenario === 'done' ? at(today, 466) : null, energy: null
    })
  }
  reset(options.scenario ?? 'progress')

  const need = (id: unknown): Routine => routines.get(String(id ?? '')) ?? fail('找不到這個例行，請重新整理。')
  const runOf = (routine: Routine, date: string): RoutineRun => {
    const week = weekOf(routine, date)
    const steps = stepsForWeek(routine, week)
    const stored = runs.get(runKey(routine.id, date))
    const checked = stored?.checked ?? []
    return {
      routineId: routine.id, date, week, steps, checked: [...checked],
      stepStates: stored ? { ...stored.stepStates } : deriveStates(steps, new Set(checked), {}),
      stepDoneAt: { ...stored?.stepDoneAt }, startedAt: stored?.startedAt ?? null, finishedAt: stored?.finishedAt ?? null, energy: stored?.energy ?? null
    }
  }
  const finished = (routine: Routine, date: string) => runs.get(runKey(routine.id, date))?.finishedAt != null
  const dayOf = (routine: Routine, date: string): RoutineDay => {
    const run = runOf(routine, date)
    let streak = 0
    for (let day = finished(routine, date) ? date : shiftDate(date, -1); day >= routine.startDate; day = shiftDate(day, -1)) {
      if (!occurs(routine, day)) continue
      if (!finished(routine, day)) break
      streak++
    }
    const monday = shiftDate(date, -((weekdayOf(date) + 6) % 7))
    const week = Array.from({ length: 7 }, (_, i) => {
      const day = shiftDate(monday, i)
      const on = occurs(routine, day)
      return { date: day, occurs: on, done: on && day <= today ? finished(routine, day) : null }
    })
    const energy: RoutineDay['energy'] = []
    for (let day = date; energy.length < 14 && day >= routine.startDate; day = shiftDate(day, -1)) {
      if (occurs(routine, day)) energy.unshift({ date: day, energy: runs.get(runKey(routine.id, day))?.energy ?? null })
    }
    const next = routine.progression.find(rule => rule.fromWeek === run.week + 1)
    const step = next && routine.steps.find(entry => entry.id === next.stepId)
    return { routine: structuredClone(routine), run, streak, week, energy, nextWeekNote: next && step ? `下週${step.title}：${next.note}。` : null }
  }

  /** The stored run for a write; the first write starts it. */
  const write = (routine: Routine, date: string, change: (run: RoutineRun, stored: Stored) => void): RoutineDay => {
    const run = runOf(routine, date)
    const stored: Stored = runs.get(runKey(routine.id, date)) ?? { checked: [], stepStates: run.stepStates, stepDoneAt: {}, startedAt: null, finishedAt: null, energy: null }
    stored.startedAt ??= now()
    change(run, stored)
    const states = Object.values(stored.stepStates)
    if (stored.finishedAt === null && states.length && run.steps.every(step => stored.stepStates[step.id] === 'done' || stored.stepStates[step.id] === 'skipped')) stored.finishedAt = now()
    runs.set(runKey(routine.id, date), stored)
    emit()
    return dayOf(routine, date)
  }
  const restate = (run: RoutineRun, stored: Stored, undone: Set<string> = new Set()) => {
    const before = stored.stepStates
    stored.stepStates = deriveStates(run.steps, new Set(stored.checked), before, undone)
    for (const step of run.steps) if (stored.stepStates[step.id] === 'done' && before[step.id] !== 'done') stored.stepDoneAt[step.id] = now()
  }
  const stepIn = (run: RoutineRun, stepId: unknown) => run.steps.find(step => step.id === stepId) ?? fail('這個例行沒有這一步。')
  const dateArg = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : today

  const answer = (path: string, input: unknown): unknown => {
    const args = (input ?? {}) as Record<string, unknown>
    switch (path) {
      case 'routine.list': {
        const filter = input as RoutineProcedures['routine.list']['input']
        return [...routines.values()].filter(routine => (!filter?.status || routine.status === filter.status) && (!filter?.chatId || routine.sourceChatId === filter.chatId))
      }
      case 'routine.today': return [...routines.values()].filter(routine => occurs(routine, today)).sort((a, b) => a.startMinute - b.startMinute).map(routine => dayOf(routine, today))
      case 'routine.day': return dayOf(need(args.routineId), dateArg(args.date))
      case 'routine.accept': {
        const routine = need(args.id)
        if (routine.status !== 'proposed') fail('這個例行已經加入了。')
        routine.status = 'active'; routine.updatedAt = now()
        emit()
        return structuredClone(routine)
      }
      case 'routine.archive': {
        const routine = need(args.id)
        routine.status = 'archived'; routine.updatedAt = now()
        emit()
        return structuredClone(routine)
      }
      case 'routine.save': {
        const { id, routine: draft, author } = input as RoutineProcedures['routine.save']['input']
        const existing = id ? need(id) : null
        const saved: Routine = { ...structuredClone(draft), id: existing?.id ?? `routine-${Math.random().toString(36).slice(2, 9)}`, author: author ?? 'agent', createdAt: existing?.createdAt ?? now(), updatedAt: now() }
        routines.set(saved.id, saved)
        emit()
        return structuredClone(saved)
      }
      case 'routine.check': {
        const routine = need(args.routineId)
        const itemId = String(args.itemId ?? '')
        return write(routine, dateArg(args.date), (run, stored) => {
          if (!run.steps.some(step => tickIds(step).includes(itemId))) fail('這個例行沒有這一項。')
          const checked = new Set(stored.checked)
          if (args.done) checked.add(itemId); else checked.delete(itemId)
          stored.checked = [...checked]
          restate(run, stored, args.done ? new Set() : new Set([itemId]))
        })
      }
      case 'routine.finishStep': {
        const routine = need(args.routineId)
        return write(routine, dateArg(args.date), (run, stored) => {
          const step = stepIn(run, args.stepId)
          stored.checked = [...new Set([...stored.checked, ...tickIds(step)])]
          restate(run, stored)
        })
      }
      case 'routine.skipStep': {
        const routine = need(args.routineId)
        return write(routine, dateArg(args.date), (run, stored) => {
          const step = stepIn(run, args.stepId)
          if (stored.stepStates[step.id] !== 'done') stored.stepStates = { ...stored.stepStates, [step.id]: 'skipped' }
          restate(run, stored)
        })
      }
      case 'routine.complete': {
        const routine = need(args.routineId)
        return write(routine, dateArg(args.date), (_run, stored) => { stored.finishedAt ??= now() })
      }
      case 'routine.rateEnergy': {
        const routine = need(args.routineId)
        const energy = Number(args.energy)
        if (!Number.isInteger(energy) || energy < 1 || energy > 5) fail('精神分數要是 1 到 5。')
        return write(routine, dateArg(args.date), (_run, stored) => { stored.energy = energy })
      }
      default: return fail(`預覽沒有 ${path}`)
    }
  }

  const blocksFor = (date: string): DayBlock[] => [...routines.values()].filter(routine => occurs(routine, date)).map(routine => {
    const run = runOf(routine, date)
    const end = routine.startMinute + run.steps.reduce((sum, step) => sum + step.minutes, 0)
    const nowMinute = date === today ? minuteOfDay(now()) : date < today ? Infinity : -Infinity
    const status: DayBlock['status'] = run.finishedAt ? 'done' : nowMinute >= end ? 'past' : nowMinute >= routine.startMinute ? 'current' : 'upcoming'
    const open = run.steps.find(step => run.stepStates[step.id] === 'current')
    return {
      id: `routine:${routine.id}:${date}`, kind: 'routine', title: routine.title, start: routine.startMinute, end, status, part: null, focusItemId: null, fragmentIds: [],
      oldestWaitingSince: null, calendarEventId: null, fixed: true, finishedAt: run.finishedAt, earlyMinutes: null, extendedMinutes: null,
      routineId: routine.id,
      routineProgress: { done: handledCount(run), total: run.steps.length, currentStepTitle: open?.title ?? null, finished: run.finishedAt !== null }
    }
  })

  return {
    handles: path => path.startsWith('routine.'),
    call: (path, input) => structuredClone(answer(path, input)),
    blocksFor,
    setScenario: scenario => { reset(scenario); emit() },
    scenario: () => current
  }
}
