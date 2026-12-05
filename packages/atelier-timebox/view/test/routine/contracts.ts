/**
 * Routines: the user's repeating checklists (晨間例行 is the first), shown as a `routine` block on the
 * timebox day and run from a checklist screen with guided interval training. Design: docs/routines.md.
 */
import type { RepeatRule } from '../../../src/shared/contracts/timebox'

/** Moves the hologram can demonstrate. Unknown ids render as a static standing figure. */
export type MoveId = 'squat' | 'pushup' | 'jack' | 'plank' | 'march' | 'armcircle' | 'catcow'
  | 'hipcircle' | 'quadstretch' | 'hamstretch' | 'chestopener'

/** check: tick items (or the step itself when it has none); timer: one countdown of `minutes`; interval: guided moves × rounds. */
export type RoutineStepKind = 'check' | 'timer' | 'interval'

export interface RoutineItem {
  /** Stable within the routine, e.g. `warm-1`. */
  id: string
  title: string
  /** Shown as 「40 秒」/「1 分」; null = no duration. */
  seconds: number | null
  /** Optional hologram demo for this item. */
  moveId?: MoveId | null
}

export interface RoutineInterval {
  moves: MoveId[]
  workSeconds: number
  restSeconds: number
  rounds: number
}

export interface RoutineStep {
  /** Stable within the routine, e.g. `light`, `warm`, `main`, `cool`. */
  id: string
  kind: RoutineStepKind
  title: string
  /** One plain sentence under the title, e.g. 「拉開窗簾或站到陽台，順便喝一杯水。」 */
  note: string | null
  /** Planned minutes; for `interval` derived from the interval and the week's progression. */
  minutes: number
  /** check: items to tick. Empty → the step itself is the one tick (its id is the item id). */
  items: RoutineItem[]
  /** Set on `interval` steps only. */
  interval?: RoutineInterval
}

/** Applies from `fromWeek` (1-based) until a later rule; later rules override earlier ones field by field. */
export interface RoutineWeekRule {
  fromWeek: number
  /** Step this rule changes; must be an `interval` step. */
  stepId: string
  rounds?: number
  workSeconds?: number
  restSeconds?: number
  /** Replace moves, e.g. squat → jump squat once one exists. */
  swap?: Array<{ from: MoveId; to: MoveId }>
  /** Plain sentence for the 每週進度 lines, e.g. 「3 輪，或做 45 秒、休息 15 秒」. */
  note: string
}

export type RoutineStatus = 'proposed' | 'active' | 'archived'

export interface Routine {
  id: string
  title: string
  status: RoutineStatus
  repeat: RepeatRule
  /** Minute of day the routine starts (07:30 → 450). */
  startMinute: number
  /** First occurrence; week 1 starts here. YYYY-MM-DD. */
  startDate: string
  /** Short reminders shown under the header, e.g. 「動作放慢，不舒服就停」. */
  rules: string[]
  steps: RoutineStep[]
  progression: RoutineWeekRule[]
  remind: { phone: boolean; desktop: boolean }
  /** Chat that proposed it; its proposal card shows there. */
  sourceChatId: string | null
  author: 'user' | 'agent'
  createdAt: number
  updatedAt: number
}

/** What `routine.save` accepts: everything but ids and timestamps the daemon owns. */
export type RoutineDraft = Omit<Routine, 'id' | 'createdAt' | 'updatedAt' | 'author'>

export type RoutineStepState = 'todo' | 'current' | 'done' | 'skipped'

/** One routine on one date. Reads build it on the fly; writes persist it. */
export interface RoutineRun {
  routineId: string
  date: string
  /** 1-based week since `startDate`. */
  week: number
  /** The routine's steps with this week's progression applied (minutes recomputed). */
  steps: RoutineStep[]
  /** Item ids (or itemless step ids) ticked. */
  checked: string[]
  /** Exactly one `current` while unfinished: the first step neither done nor skipped. */
  stepStates: Record<string, RoutineStepState>
  /** When each step became done. */
  stepDoneAt: Record<string, number>
  startedAt: number | null
  finishedAt: number | null
  /** 1–5 from the done screen; null until the user answers. */
  energy: number | null
}

export interface RoutineDay {
  routine: Routine
  run: RoutineRun
  /** Consecutive occurrence days finished, ending today (or yesterday if today is unfinished). */
  streak: number
  /** The current Monday–Sunday week: `done` true/false for past and today's occurrences, null for future or non-occurrence days. */
  week: Array<{ date: string; occurs: boolean; done: boolean | null }>
  /** Energy answers of the last 14 occurrence days, oldest first. */
  energy: Array<{ date: string; energy: number | null }>
  /** Plain sentence about next week from progression, or null. 「下週主課表加到 3 輪。」 */
  nextWeekNote: string | null
}

export interface RoutineProcedures {
  /** All routines; filter by status and/or the chat that proposed them. */
  'routine.list': { input: { status?: RoutineStatus; chatId?: string } | undefined; output: Routine[] }
  /** Agents (daemon /call) create or replace a routine. No `id` adds one. Phone/overlay never call it. */
  'routine.save': { input: { id?: string; routine: RoutineDraft; author?: 'user' | 'agent' }; output: Routine }
  /** 加入例行 on a proposal card: proposed → active. */
  'routine.accept': { input: { id: string }; output: Routine }
  /** Agents only: active/proposed → archived. Runs stay. */
  'routine.archive': { input: { id: string }; output: Routine }
  /** One routine on a date (default today). */
  'routine.day': { input: { routineId: string; date?: string }; output: RoutineDay }
  /** Active routines occurring today, in start order (pinned card, badge). */
  'routine.today': { input: undefined; output: RoutineDay[] }
  /** Tick or untick an item (or an itemless step). Starts the run on first tick. */
  'routine.check': { input: { routineId: string; date: string; itemId: string; done: boolean }; output: RoutineDay }
  /** Interval/timer finished from the guided screen: marks the step done with all its items. */
  'routine.finishStep': { input: { routineId: string; date: string; stepId: string }; output: RoutineDay }
  /** 跳過這步. */
  'routine.skipStep': { input: { routineId: string; date: string; stepId: string }; output: RoutineDay }
  /** 完成晨間例行: sets finishedAt (also set automatically when the last step is done or skipped). */
  'routine.complete': { input: { routineId: string; date: string }; output: RoutineDay }
  /** 現在精神如何？ 1–5. */
  'routine.rateEnergy': { input: { routineId: string; date: string; energy: number }; output: RoutineDay }
}

export type RoutineProcedureName = keyof RoutineProcedures

/** Bus/SSE event that invalidates routine reads; a routine's timebox block also changes, so `timebox:changed` follows for that date. */
export type RoutineChangedEvent = { name: 'routine:changed'; payload: { routineId: string; date: string | null } }
