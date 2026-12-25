/**
 * Timeboxing plans the user's own time, not agent time. Design and rules:
 * docs/design/timeboxing-brief.md. Times of day are minutes from local midnight;
 * instants are epoch ms; dates are local YYYY-MM-DD.
 */

/** Focus: the user must be present for the whole block. Fragment: AI did the work, the user steps in briefly. */
export type WorkClass = 'focus' | 'fragment'

/** Who decided an item's class: the maintained rule set, Jev, or the user's override (which wins). */
export type ClassSource = 'rule' | 'jev' | 'user'

/** Where a fragment comes from: an agent's AskUser form, or a workflow waiting at a human stage. */
export type FragmentSourceKind = 'interaction' | 'human-stage'

/** A fragment's due window. */
export type FragmentDue = 'morning' | 'today'

export interface FragmentItem {
  /** Stable across reads: `${sourceKind}:${sourceId}`. */
  id: string
  sourceKind: FragmentSourceKind
  sourceId: string
  title: string
  projectId: string | null
  projectName: string | null
  taskId: string | null
  conversationId: string | null
  estimateMinutes: number
  due: FragmentDue
  /** When it started waiting for the user (interaction arrivedAt / createdAt, human stage arrival). */
  waitingSince: number
  /** A pending agent interaction that pauses a running stage or chat turn; due 上午前. */
  blocking: boolean
}

export interface FocusCandidate {
  /** A task id, or `free:<uuid>` for an item the user added during planning. */
  id: string
  taskId: string | null
  title: string
  projectName: string | null
  /** Plain reason it is focus work, e.g. 「要你跟 AI 邊做邊調」「Atelier 還沒自動做過」. */
  reason: string
  classSource: ClassSource
  estimateMinutes: number
  /** Atelier's suggestion when the draft is built; the user's choice once they edit. */
  selected: boolean
  /** Set when recorded durations for this kind of work shrank the estimate. */
  estimateNote: string | null
}

export type DayBlockKind = 'focus' | 'fragment' | 'meeting' | 'break' | 'free'

export type DayBlockStatus = 'upcoming' | 'current' | 'done' | 'past'

export interface DayBlock {
  id: string
  kind: DayBlockKind
  title: string
  start: number
  end: number
  status: DayBlockStatus
  /** Split focus work: part index (1-based) and count. */
  part: { index: number; count: number } | null
  /** Focus block: the candidate id it schedules. */
  focusItemId: string | null
  /** Fragment block: the fragments it groups. */
  fragmentIds: string[]
  /** Fragment block: oldest waitingSince among its fragments. */
  oldestWaitingSince: number | null
  /** Meeting/break from the calendar source, or the calendar event Atelier wrote for this block. */
  calendarEventId: string | null
  /** The planner never moves it: meetings read from the calendar, and the user's items with a set time (those they can still drag). */
  fixed: boolean
  finishedAt: number | null
  /** Minutes finished ahead of `end` (focus blocks finished within estimate). */
  earlyMinutes: number | null
  /** Minutes added by an applied replan, shown as 「延長 N 分」. */
  extendedMinutes: number | null
  /** Set on the user's own items (added with + or from the calendar) and on blocks the add planner ranked. */
  priority?: ItemPriority
  deadline?: ItemDeadline
  complexity?: ItemComplexity
  /** A 休息 break the planner inserted after long continuous work; a work block may start right at its end. */
  rest?: boolean
  /** The user's own item: it can be removed from the panel, not only moved. */
  own?: boolean
  /** An occurrence of a repeating series, with its rule for display (「每週一」). */
  seriesId?: string | null
  repeat?: RepeatRule | null
}

export interface MovedItem {
  id: string
  title: string
  estimateMinutes: number
  /** e.g. 「沒有連續 90 分的空檔」. */
  reason: string
}

export interface DayPlan {
  date: string
  workStart: number
  workEnd: number
  /** Bumped on every applied change; replan proposals carry the revision they were built on. */
  revision: number
  blocks: DayBlock[]
  movedToTomorrow: MovedItem[]
  updatedAt: number
}

/** Any day in the desktop day panel. A day not planned yet is a projection (revision 0, nothing written):
 * meetings, lunch, set-time repeats and set-time items the user saved for it. Block ids on it are stable across reads. */
export interface DayView {
  date: string
  planned: boolean
  plan: DayPlan
  /** Saved items and repeats without a set time on a day not planned yet; planning places them. Empty on a planned day. */
  unplaced: UnplacedItem[]
}

/** `id` works as `blockId` for timebox.removeBlock on that date. */
export interface UnplacedItem {
  id: string
  title: string
  estimateMinutes: number
  priority?: ItemPriority
  deadline?: ItemDeadline
  complexity?: ItemComplexity
  seriesId?: string
  repeat?: RepeatRule
}

export interface PlanningDraft {
  date: string
  workStart: number
  workEnd: number
  /** Free minutes after meetings, breaks and buffers. */
  freeMinutes: number
  focus: FocusCandidate[]
  fragments: FragmentItem[]
  /** Items that would not fit if the current selection were planned. */
  wontFit: MovedItem[]
  /** Focus work and fragments a scheduling rule keeps off this date, each with the rule as its reason. Left out of focus and fragments. */
  ruleHeld?: MovedItem[]
  /** Provider ID for the meetings in this draft. Falls back to 'internal'. */
  calendarSource?: string
  /** Set when the connected calendar could not be read and the internal one was used instead. */
  calendarWarning?: string | null
}

export type TimeboxNowState =
  | 'none' // no plan today
  | 'free' // between blocks
  | 'focus'
  | 'fragment'
  | 'headsUp' // ≤5 minutes left in a focus block
  | 'timeUp' // focus block reached its end, waiting for 完成 / 還要多久
  | 'overrun' // past end, not answered; never auto-advances
  | 'earlyDone' // focus finished early; the freed gap is the user's

/** Everything the overlay badge needs, computed on read. */
export interface TimeboxNow {
  at: number
  date: string
  state: TimeboxNowState
  block: DayBlock | null
  next: DayBlock | null
  minutesLeft: number | null
  overrunMinutes: number | null
  /** Fragments that arrived during the current focus block and are held until it ends. */
  heldFragmentCount: number
  /** Fragment block state: its items, for the list with staleness. */
  fragments: FragmentItem[]
  /** earlyDone: minute of day the freed gap lasts until. */
  freeUntil: number | null
  /** earlyDone: the most stale fragment the user could clear in the gap. */
  staleFragment: FragmentItem | null
}

export interface ReplanChange {
  blockId: string
  title: string
  kind: DayBlockKind
  before: { start: number; end: number }
  /** null = moved to tomorrow. */
  after: { start: number; end: number } | null
  /** e.g. 「延長 40 分」「13:40–14:00 只剩 20 分，放不下」. */
  note: string | null
  /** A block the replan inserts (「插一件事」): `before` is a zero-length interval at its start. */
  added?: boolean
}

export interface ReplanProposal {
  id: string
  date: string
  /** The user's sentence, verbatim. */
  report: string
  reportedAt: number
  baseRevision: number
  /** e.g. 「專注工作和會議不動。零碎工作挪到傍晚的空檔，仍在今天內。」 */
  summary: string
  changes: ReplanChange[]
  unchanged: Array<{ blockId: string; title: string; kind: DayBlockKind; start: number; end: number }>
  /** The whole day as it would be after 套用, drawn on the calendar with the changes marked (screen 9). Set by addItem and resizeBlock. */
  preview?: DayPlan
  /** Waiting fragments outside the plan that this proposal puts into fragment blocks (「+1」). */
  arrivedFragmentIds?: string[]
  /** Set when this proposal replaced one the day changed under, e.g. 「排的時候又進來 1 件零碎工作，已一起排進下午1:10」. */
  rebuiltNote?: string | null
  /** A deadline the added item cannot meet, e.g. 「趕不上 17:00」. The user decides; nothing is moved silently. */
  warnings?: string[]
}

// ─── Adding and editing from the day panel (desktop screens 8–11) ────────────

/** 輕重緩急. */
export type ItemPriority = 'high' | 'normal' | 'low'

/** How much unbroken attention it takes. Two 'high' blocks are not placed back to back. */
export type ItemComplexity = 'high' | 'medium' | 'low'

/** 截止. `time`: a minute of day on the plan's date. */
export type ItemDeadline = { kind: 'time'; minute: number } | { kind: 'today' } | { kind: 'tomorrow' } | { kind: 'none' }

/** Sunday = 0 … Saturday = 6. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

/** Google Calendar's repeat options. Presets are rules too: 每個工作日 = weekly on 1–5, 每週一 = weekly on 1. */
export interface RepeatRule {
  freq: 'daily' | 'weekly' | 'monthly'
  /** Every N days / weeks / months, at least 1. */
  interval: number
  /** weekly: the weekdays it falls on, non-empty. */
  weekdays?: Weekday[]
  /** monthly: day of month 1–31; a month without that day is skipped. */
  monthDay?: number
  ends: { kind: 'never' } | { kind: 'on'; date: string } | { kind: 'after'; count: number }
}

/** Which occurrences an edit of a repeating block changes (Google's 只有這次 / 這次和之後 / 全部). */
export type RepeatScope = 'one' | 'following' | 'all'

/** One thing the user adds with + or by clicking the calendar. */
export interface NewItem {
  title: string
  estimateMinutes: number
  priority: ItemPriority
  deadline: ItemDeadline
  complexity: ItemComplexity
  /** Minute of day the user named or clicked: fixed there, never moved by the planner (the user can drag it). null = Atelier places it.
   * Earlier than now (or any time on a past day): recorded as-is; nothing in the past moves. */
  fixedStart: number | null
  repeat: RepeatRule | null
}

/**
 * An edit from the day panel. Only the touched block changes → applied at once.
 * Anything else moves or goes to tomorrow → a proposal the user previews and applies.
 */
export type TimeboxEditResult =
  | { kind: 'applied'; plan: DayPlan; note: string }
  | { kind: 'proposal'; proposal: ReplanProposal }
  /** Saved without touching a plan: a repeat whose first occurrence is later, or an item for a day not planned yet. */
  | { kind: 'scheduled'; firstDate: string; note: string }

/** The day panel's 日曆 view: where meetings come from. */
export interface CalendarSources {
  /** `needs_reauth`: the grant lapsed, was revoked, or lacks the calendar-list permission. */
  google: 'not_configured' | 'disconnected' | 'connected' | 'needs_reauth'
  /** False when the host has no Google Calendar extension. Older hosts omit this field. */
  googleExtensionInstalled?: boolean
  /** Plain Traditional Chinese line when Google failed or must be reconnected; null otherwise. */
  error: string | null
  /** Listed only while connected. The 「Atelier 時間盒」 calendar is never listed. */
  calendars: CalendarOption[]
}

export interface CalendarOption {
  id: string
  name: string
  /** Google's background color (#rrggbb), when it has one. */
  color: string | null
  primary: boolean
  /** Google shares busy times only (no titles). */
  busyOnly: boolean
  /** Meetings are read from it. Before the user picks, only the primary calendar is. */
  selected: boolean
}

// ─── Scheduling rules (docs/timeboxing.md § Scheduling rules) ────────────────

/** Work of these projects is planned only on these weekdays; on other days its focus work and fragments are held. */
export interface ProjectDaysEffect {
  kind: 'projectDays'
  projectIds: string[]
  weekdays: Weekday[]
}

export type ScheduleRuleEffect = ProjectDaysEffect

/** A rule the user writes as a sentence. Planning follows its effect; a rule without one is recorded only. Agents may edit rules too. */
export interface ScheduleRule {
  id: string
  /** The user's sentence, as written. */
  text: string
  effect: ScheduleRuleEffect | null
  /** Plain line for what planning does with it, e.g. 「工作專案只排在週一到週五」「只記錄，排程還不會照做」. */
  summary: string
  author: 'user' | 'agent'
  createdAt: number
  updatedAt: number
}

export interface ScheduleRules {
  rules: ScheduleRule[]
  /** Projects an effect can name. */
  projects: Array<{ id: string; name: string }>
}

/** Procedure names and shapes, served by the daemon and allow-listed for `/mobile/call`. */
export interface TimeboxProcedures {
  'timebox.planningDraft': { input: { date?: string } | undefined; output: PlanningDraft }
  'timebox.commitPlan': {
    input: {
      date: string
      focus: Array<{ id: string; selected: boolean; estimateMinutes: number }>
      addFocus?: Array<{ title: string; estimateMinutes: number }>
    }
    output: DayPlan
  }
  'timebox.day': { input: { date?: string } | undefined; output: DayPlan | null }
  'timebox.now': { input: undefined; output: TimeboxNow }
  /** 完成: closes the block (and its task, if any). */
  'timebox.complete': {
    /** itemDone: on a split part, the whole item is done; its later parts are removed. */
    input: { blockId: string; itemDone?: boolean }
    output: { plan: DayPlan }
  }
  /** 還要多久: builds a proposal; nothing changes until applyReplan. */
  'timebox.extend': { input: { blockId: string; minutes: number }; output: ReplanProposal }
  /** One sentence: 「晚 20 分」「插一件事 1 小時」「這件今天做不完」. */
  'timebox.report': { input: { text: string }; output: ReplanProposal }
  /** Refuses (stale) when the day's revision, its waiting fragments or its meetings differ from what the proposal was built on. */
  'timebox.applyReplan': { input: { proposalId: string }; output: DayPlan }
  'timebox.discardReplan': { input: { proposalId: string }; output: { discarded: true } }
  /** earlyDone: start the next focus block now. */
  'timebox.startNext': { input: undefined; output: DayPlan }
  /** earlyDone: put one fragment into the freed gap. */
  'timebox.pullFragment': { input: { fragmentId: string }; output: DayPlan }
  /** The user's override; it outranks rules and Jev and is kept for later classification. */
  'timebox.reclassify': { input: { itemId: string; workClass: WorkClass }; output: { ok: true } }
  /** Reads one sentence: parser first, Jev for what it cannot read, defaults (60 分、中、今天內、中、自動排、不重複) for the rest. Never fails on an unreadable sentence. */
  'timebox.guessItem': { input: { text: string }; output: NewItem }
  /** Desktop day panel: any date, planned or not. */
  'timebox.dayView': { input: { date: string }; output: DayView }
  /** Adds an item to `date` (default today). A planned day today or later: placement rules; past time: recorded as-is; a day not planned
   * yet: saved for it (`scheduled`). A past day needs `fixedStart`. `replaces`: the proposal the user was looking at; it is discarded and tells what arrived since. */
  'timebox.addItem': { input: { item: NewItem; date?: string; replaces?: string }; output: TimeboxEditResult }
  /** Dragged edges on `date` (default today): minutes of day in 5-minute steps. `scope` is required for a series occurrence. */
  'timebox.resizeBlock': { input: { blockId: string; start: number; end: number; date?: string; scope?: RepeatScope; replaces?: string }; output: TimeboxEditResult }
  /** Removes the user's own block (own item, saved item or rest break) from `date` (default today); `scope` for a series occurrence. Nothing else
   * moves. On a day not planned yet it also takes an unplaced item's id and returns the projection. */
  'timebox.removeBlock': { input: { blockId: string; date?: string; scope?: RepeatScope }; output: DayPlan }
  /** The 日曆 view: connection state and the calendars the user can pick from. */
  'timebox.calendarSources': { input: undefined; output: CalendarSources }
  /** Saves which calendars meetings are read from (ids from `calendarSources`; may be empty). */
  'timebox.selectCalendars': { input: { calendarIds: string[] }; output: CalendarSources }
  /** Starts a Google authorization (15 minutes): the consent page to open in the browser. */
  'timebox.googleAuthStart': { input: undefined; output: { url: string } }
  /** Finishes it with the address the browser stopped at (`http://127.0.0.1:8765/?…code=…`). */
  'timebox.googleAuthFinish': { input: { address: string }; output: CalendarSources }
  /** The 排程規則 view. */
  'timebox.scheduleRules': { input: undefined; output: ScheduleRules }
  /** Adds a rule, or replaces one by `id`. Saving does not move a day already planned; the next planning or edit of a day follows it. */
  'timebox.saveScheduleRule': { input: { id?: string; text: string; effect: ScheduleRuleEffect | null; author?: 'user' | 'agent' }; output: ScheduleRules }
  'timebox.removeScheduleRule': { input: { id: string }; output: ScheduleRules }
}

export type TimeboxProcedureName = keyof TimeboxProcedures

/** Bus/SSE event that invalidates timebox reads: `timebox:changed` with `{ date }`. */
export type TimeboxChangedEvent = { name: 'timebox:changed'; payload: { date: string } }

export type ReplanEvent =
  /** 「還要 40 分」/ 完成或還要多久: the block (default: the one the user is in) ends N minutes later. */
  | { kind: 'extend'; minutes: number; blockId?: string | null }
  /** 「晚 20 分」: the block the user is in runs N minutes long; between blocks, the next one starts N later. */
  | { kind: 'delay'; minutes: number }
  /** 「插一件事 1 小時」: a new focus item after the current block. */
  | { kind: 'insert'; minutes: number; title: string }
  /** 「這件今天做不完」: stop the block now; what is left of it goes to tomorrow. */
  | { kind: 'cantFinish'; blockId?: string | null }

export type EditAction =
  /** A new own focus item; `fixedStart` pins it, else the planner places it. */
  | { kind: 'add'; item: NewItem; blockId: string; focusItemId: string; seriesId?: string | null }
  /** Dragged edges of an existing block, minutes of day. */
  | { kind: 'resize'; blockId: string; start: number; end: number }

export interface EditOutcome {
  /** The whole day after the edit, ordered by start. */
  blocks: import('../timebox-placement').PlanBlock[]
  movedToTomorrow: MovedItem[]
  changes: ReplanChange[]
  unchanged: ReplanProposal['unchanged']
  summary: string
  warnings: string[]
  /** Waiting fragments this edit put into fragment blocks. */
  arrivedFragmentIds: string[]
  /** Only the touched block changed: nothing else moved, nothing went to tomorrow, no 休息, no arrival, no warning. */
  onlyTouched: boolean
  /** The touched block after the edit; null when it went to tomorrow. */
  touched: import('../timebox-placement').PlanBlock | null
}
