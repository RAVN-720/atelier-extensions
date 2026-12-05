import type { ItemComplexity, ItemDeadline, ItemPriority, RepeatRule } from '../../shared/contracts/timebox'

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

export interface TimeboxMigrationDatabase {
  exec(sql: string): void
  prepare(sql: string): { all(): unknown[] }
}

/** Additive: timeboxing day plans, blocks, focus items, overrides, learning, proposals and repeat series (timebox_rewards is retired: kept, never read or written). docs/timeboxing.md */
export function migrateTimebox(db: TimeboxMigrationDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS timebox_settings (
      id TEXT PRIMARY KEY, work_start INTEGER NOT NULL, work_end INTEGER NOT NULL,
      lunch_start INTEGER, lunch_end INTEGER, buffer_minutes INTEGER NOT NULL, split_minutes INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS timebox_days (
      date TEXT PRIMARY KEY, work_start INTEGER NOT NULL, work_end INTEGER NOT NULL, revision INTEGER NOT NULL,
      moved_json TEXT NOT NULL DEFAULT '[]', calendar_source TEXT NOT NULL DEFAULT 'internal',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS timebox_blocks (
      id TEXT PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
      start_minute INTEGER NOT NULL, end_minute INTEGER NOT NULL, planned_minutes INTEGER NOT NULL,
      part_index INTEGER, part_count INTEGER, focus_item_id TEXT, fragment_ids_json TEXT NOT NULL DEFAULT '[]',
      oldest_waiting_since INTEGER, calendar_event_id TEXT, calendar_source TEXT, calendar_written TEXT,
      fixed INTEGER NOT NULL DEFAULT 0, started_at INTEGER, finished_at INTEGER, closed_at INTEGER,
      early_minutes INTEGER, extended_minutes INTEGER, pulled INTEGER NOT NULL DEFAULT 0, removed_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_timebox_blocks_date ON timebox_blocks(date, start_minute);
    CREATE TABLE IF NOT EXISTS timebox_focus_items (
      id TEXT PRIMARY KEY, date TEXT NOT NULL, item_id TEXT NOT NULL, task_id TEXT, title TEXT NOT NULL,
      estimate_minutes INTEGER NOT NULL, selected INTEGER NOT NULL, kind_key TEXT NOT NULL, position INTEGER NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_timebox_focus_items_date ON timebox_focus_items(date, position);
    CREATE TABLE IF NOT EXISTS timebox_class_overrides (
      item_id TEXT PRIMARY KEY, kind_key TEXT NOT NULL, work_class TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_timebox_class_overrides_kind ON timebox_class_overrides(kind_key);
    CREATE TABLE IF NOT EXISTS timebox_class_cache (
      item_id TEXT PRIMARY KEY, facts_digest TEXT NOT NULL, work_class TEXT, decided_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS timebox_actuals (
      id TEXT PRIMARY KEY, block_id TEXT NOT NULL, kind_key TEXT NOT NULL, estimate_minutes INTEGER NOT NULL,
      actual_minutes INTEGER NOT NULL, date TEXT NOT NULL, recorded_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_timebox_actuals_kind ON timebox_actuals(kind_key, recorded_at);
    CREATE TABLE IF NOT EXISTS timebox_proposals (
      id TEXT PRIMARY KEY, date TEXT NOT NULL, base_revision INTEGER NOT NULL, status TEXT NOT NULL,
      proposal_json TEXT NOT NULL, blocks_json TEXT NOT NULL, moved_json TEXT NOT NULL, focus_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL, decided_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_timebox_proposals_date ON timebox_proposals(date, created_at);
    CREATE TABLE IF NOT EXISTS timebox_rewards (
      block_id TEXT PRIMARY KEY, kind TEXT NOT NULL, xp INTEGER NOT NULL, gold INTEGER NOT NULL, granted_at INTEGER NOT NULL
    );
  `)
  // Day panel edits: own items' labels, rests, repeat series, proposal basis.
  const addColumn = (table: string, column: string, type: string) => {
    if (!(db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }
  addColumn('timebox_settings', 'rest_after_minutes', 'INTEGER NOT NULL DEFAULT 120')
  addColumn('timebox_settings', 'rest_minutes', 'INTEGER NOT NULL DEFAULT 15')
  addColumn('timebox_blocks', 'priority', 'TEXT')
  addColumn('timebox_blocks', 'deadline_json', 'TEXT')
  addColumn('timebox_blocks', 'complexity', 'TEXT')
  addColumn('timebox_blocks', 'rest', 'INTEGER NOT NULL DEFAULT 0')
  addColumn('timebox_blocks', 'own', 'INTEGER NOT NULL DEFAULT 0')
  addColumn('timebox_blocks', 'series_id', 'TEXT')
  addColumn('timebox_blocks', 'repeat_json', 'TEXT')
  addColumn('timebox_focus_items', 'labels_json', 'TEXT')
  // Own items saved for a day not planned yet keep their set time.
  addColumn('timebox_focus_items', 'fixed_start', 'INTEGER')
  addColumn('timebox_proposals', 'basis_json', 'TEXT')
  addColumn('timebox_proposals', 'edit_json', 'TEXT')
  db.exec(`
    CREATE TABLE IF NOT EXISTS timebox_series (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, estimate_minutes INTEGER NOT NULL, priority TEXT NOT NULL, complexity TEXT NOT NULL,
      deadline_json TEXT NOT NULL, fixed_start INTEGER, rule_json TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT,
      exceptions_json TEXT NOT NULL DEFAULT '{}', removed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS timebox_schedule_rules (
      id TEXT PRIMARY KEY, text TEXT NOT NULL, effect_json TEXT, author TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
  `)
}
