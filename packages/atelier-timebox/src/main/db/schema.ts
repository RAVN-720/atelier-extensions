import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core'
import type { ItemComplexity, ItemDeadline, ItemPriority, RepeatRule } from '../../shared/contracts/timebox'

// ─── Timeboxing (docs/timeboxing.md) ─────────────────────────────────────────
// The user's own time, not agent time. Times of day are minutes from local midnight.

export const timeboxSettings = sqliteTable('timebox_settings', {
  id: text('id').primaryKey(),
  workStart: integer('work_start').notNull(),
  workEnd: integer('work_end').notNull(),
  lunchStart: integer('lunch_start'),
  lunchEnd: integer('lunch_end'),
  bufferMinutes: integer('buffer_minutes').notNull(),
  splitMinutes: integer('split_minutes').notNull(),
  restAfterMinutes: integer('rest_after_minutes').notNull().default(120),
  restMinutes: integer('rest_minutes').notNull().default(15),
  updatedAt: integer('updated_at').notNull()
})

export const timeboxDays = sqliteTable('timebox_days', {
  date: text('date').primaryKey(),
  workStart: integer('work_start').notNull(),
  workEnd: integer('work_end').notNull(),
  /** Bumped on every applied change; replan proposals carry the revision they were built on. */
  revision: integer('revision').notNull(),
  movedToTomorrow: text('moved_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').MovedItem[]>().notNull(),
  calendarSource: text('calendar_source').notNull().default('internal'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
})

export const timeboxBlocks = sqliteTable('timebox_blocks', {
  id: text('id').primaryKey(),
  date: text('date').notNull(),
  kind: text('kind', { enum: ['focus', 'fragment', 'meeting', 'break', 'free'] }).notNull(),
  title: text('title').notNull(),
  start: integer('start_minute').notNull(),
  end: integer('end_minute').notNull(),
  plannedMinutes: integer('planned_minutes').notNull(),
  partIndex: integer('part_index'),
  partCount: integer('part_count'),
  focusItemId: text('focus_item_id'),
  fragmentIds: text('fragment_ids_json', { mode: 'json' }).$type<string[]>().notNull(),
  oldestWaitingSince: integer('oldest_waiting_since'),
  /** Meetings: the source event. Focus/fragment blocks: the event Atelier wrote. */
  calendarEventId: text('calendar_event_id'),
  /** Where Atelier wrote the block's event, and what it wrote (`start-end title`), for diffing. */
  calendarSource: text('calendar_source'),
  calendarWritten: text('calendar_written'),
  fixed: integer('fixed', { mode: 'boolean' }).notNull().default(false),
  startedAt: integer('started_at'),
  finishedAt: integer('finished_at'),
  closedAt: integer('closed_at'),
  earlyMinutes: integer('early_minutes'),
  extendedMinutes: integer('extended_minutes'),
  pulled: integer('pulled', { mode: 'boolean' }).notNull().default(false),
  /** The user's own items (added from the day panel) and blocks the add planner ranked. */
  priority: text('priority', { enum: ['high', 'normal', 'low'] }),
  deadline: text('deadline_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').ItemDeadline>(),
  complexity: text('complexity', { enum: ['high', 'medium', 'low'] }),
  /** A 休息 the add planner inserted. */
  rest: integer('rest', { mode: 'boolean' }).notNull().default(false),
  own: integer('own', { mode: 'boolean' }).notNull().default(false),
  /** An occurrence of a repeat series, with the rule shown on it. */
  seriesId: text('series_id'),
  repeat: text('repeat_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').RepeatRule>(),
  /** Replaced or moved to tomorrow; kept until its calendar event is removed. */
  removedAt: integer('removed_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
})

export const timeboxFocusItems = sqliteTable('timebox_focus_items', {
  /** `${date}|${itemId}`. */
  id: text('id').primaryKey(),
  date: text('date').notNull(),
  /** A task id, or `free:<uuid>`. */
  itemId: text('item_id').notNull(),
  taskId: text('task_id'),
  title: text('title').notNull(),
  estimateMinutes: integer('estimate_minutes').notNull(),
  selected: integer('selected', { mode: 'boolean' }).notNull(),
  kindKey: text('kind_key').notNull(),
  position: integer('position').notNull(),
  /** Own items and repeat occurrences: the labels their blocks carry. */
  labels: text('labels_json', { mode: 'json' }).$type<import('../../shared/timebox-placement').FocusLabels>(),
  /** An own item saved for a day not planned yet with a set time: its minute of day (it becomes a fixed block when the day is planned). */
  fixedStart: integer('fixed_start'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
})

/** The user's reclassification; it outranks rules and Jev and feeds the kind rule. */
export const timeboxClassOverrides = sqliteTable('timebox_class_overrides', {
  itemId: text('item_id').primaryKey(),
  kindKey: text('kind_key').notNull(),
  workClass: text('work_class', { enum: ['focus', 'fragment'] }).notNull(),
  updatedAt: integer('updated_at').notNull()
})

/** Jev's answer for an item the rules could not settle, valid while its facts are unchanged. */
export const timeboxClassCache = sqliteTable('timebox_class_cache', {
  itemId: text('item_id').primaryKey(),
  factsDigest: text('facts_digest').notNull(),
  /** Null records a failed call, retried after a back-off. */
  workClass: text('work_class', { enum: ['focus', 'fragment'] }),
  decidedAt: integer('decided_at').notNull()
})

export const timeboxActuals = sqliteTable('timebox_actuals', {
  /** `${blockId}|${kindKey}`: one record per block and kind. */
  id: text('id').primaryKey(),
  blockId: text('block_id').notNull(),
  kindKey: text('kind_key').notNull(),
  estimateMinutes: integer('estimate_minutes').notNull(),
  actualMinutes: integer('actual_minutes').notNull(),
  date: text('date').notNull(),
  recordedAt: integer('recorded_at').notNull()
})

export const timeboxProposals = sqliteTable('timebox_proposals', {
  id: text('id').primaryKey(),
  date: text('date').notNull(),
  baseRevision: integer('base_revision').notNull(),
  status: text('status', { enum: ['pending', 'applied', 'discarded'] }).notNull(),
  proposal: text('proposal_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').ReplanProposal>().notNull(),
  /** The after-plan to write when applied. */
  blocks: text('blocks_json', { mode: 'json' }).$type<import('../../shared/timebox-placement').PlanBlock[]>().notNull(),
  moved: text('moved_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').MovedItem[]>().notNull(),
  /** Free focus items the replan inserts. */
  focus: text('focus_json', { mode: 'json' }).$type<Array<{ itemId: string; title: string; estimateMinutes: number }>>().notNull(),
  /** What the proposal was built on; applying refuses when it changed. Null on proposals from before the day panel. */
  basis: text('basis_json', { mode: 'json' }).$type<ProposalBasis>(),
  /** Day panel edits: own focus items and repeat-series changes written with the plan. */
  edit: text('edit_json', { mode: 'json' }).$type<ProposalEdit>(),
  createdAt: integer('created_at').notNull(),
  decidedAt: integer('decided_at')
})

/** A repeating own item: its labels, rule, first date, per-date exceptions and cut-off (docs/timeboxing.md). */
export const timeboxSeries = sqliteTable('timebox_series', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  estimateMinutes: integer('estimate_minutes').notNull(),
  priority: text('priority', { enum: ['high', 'normal', 'low'] }).notNull(),
  complexity: text('complexity', { enum: ['high', 'medium', 'low'] }).notNull(),
  deadline: text('deadline_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').ItemDeadline>().notNull(),
  /** Minute of day each occurrence is fixed at; null = it joins that morning's focus list. */
  fixedStart: integer('fixed_start'),
  rule: text('rule_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').RepeatRule>().notNull(),
  startDate: text('start_date').notNull(),
  /** Last date of this series after 這次和之後 split or ended it. */
  endDate: text('end_date'),
  /** Per date: removed, or changed times (fixed) / minutes (unset). */
  exceptions: text('exceptions_json', { mode: 'json' }).$type<Record<string, SeriesException>>().notNull(),
  removedAt: integer('removed_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
})

/** The user's scheduling rules: their sentence and what planning enforces (null = recorded only). */
export const timeboxScheduleRules = sqliteTable('timebox_schedule_rules', {
  id: text('id').primaryKey(),
  text: text('text').notNull(),
  effect: text('effect_json', { mode: 'json' }).$type<import('../../shared/contracts/timebox').ScheduleRuleEffect>(),
  author: text('author', { enum: ['user', 'agent'] }).notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
})

/** One date of a repeat series: removed, or changed times (fixed occurrences) / minutes (unset ones). */
export type SeriesException = { removed: true } | { start: number; end: number } | { minutes: number }

/** What a proposal was built on. `fragmentIds` and `meetings` are null where the proposal did not read them (report and extend). */
export interface ProposalBasis {
  revision: number
  /** Waiting fragments outside the plan, sorted. */
  fragmentIds: string[] | null
  /** Busy events in working hours as `id@start-end`, sorted. */
  meetings: string[] | null
  calendarSource: string | null
}

export interface SeriesFields {
  title: string
  estimateMinutes: number
  priority: ItemPriority
  complexity: ItemComplexity
  deadline: ItemDeadline
  fixedStart: number | null
  rule: RepeatRule
}

/** A repeat-series write that commits with the plan. */
export type SeriesOp =
  | { kind: 'create'; id: string; startDate: string; fields: SeriesFields }
  | { kind: 'exception'; seriesId: string; date: string; exception: SeriesException }
  /** 這次和之後: the series ends the day before; a new one starts at `date` with the change. */
  | { kind: 'split'; seriesId: string; date: string; newSeriesId: string | null; changes: Partial<SeriesFields> }
  | { kind: 'update'; seriesId: string; changes: Partial<SeriesFields> }
  | { kind: 'remove'; seriesId: string }

/** Day panel edits written with the plan when a proposal is applied. */
export interface ProposalEdit {
  /** `fixedStart` is set only for an item saved with a set time (left as it is when absent). */
  focus: Array<{ itemId: string; title: string; estimateMinutes: number; labels: import('../../shared/timebox-placement').FocusLabels; fixedStart?: number | null }>
  series: SeriesOp[]
}
