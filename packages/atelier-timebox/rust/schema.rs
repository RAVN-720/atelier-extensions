//! Keep legacy tables and column order. Each group surveys one table once.
//! SQLite's column names select constants; never interpolate them into SQL.
const BASE: &str = r"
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
  ";
const SERIES: &str = r"
    CREATE TABLE IF NOT EXISTS timebox_series (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, estimate_minutes INTEGER NOT NULL, priority TEXT NOT NULL, complexity TEXT NOT NULL,
      deadline_json TEXT NOT NULL, fixed_start INTEGER, rule_json TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT,
      exceptions_json TEXT NOT NULL DEFAULT '{}', removed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS timebox_schedule_rules (
      id TEXT PRIMARY KEY, text TEXT NOT NULL, effect_json TEXT, author TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
  ";

struct Survey {
    query: &'static str,
    changes: &'static [&'static str],
}

macro_rules! survey {
    ($table:literal, $( $name:literal => $kind:literal ),+ $(,)?) => {
        Survey {
            query: concat!("PRAGMA table_info(", $table, ")" $(, "\0", $name)+),
            changes: &[$(concat!("ALTER TABLE ", $table, " ADD COLUMN ", $name, " ", $kind)),+],
        }
    };
}

const TABLES: &[Survey] = &[
    survey!("timebox_settings",
        "rest_after_minutes" => "INTEGER NOT NULL DEFAULT 120",
        "rest_minutes" => "INTEGER NOT NULL DEFAULT 15",
    ),
    survey!("timebox_blocks",
        "priority" => "TEXT",
        "deadline_json" => "TEXT",
        "complexity" => "TEXT",
        "rest" => "INTEGER NOT NULL DEFAULT 0",
        "own" => "INTEGER NOT NULL DEFAULT 0",
        "series_id" => "TEXT",
        "repeat_json" => "TEXT",
    ),
    survey!("timebox_focus_items",
        "labels_json" => "TEXT",
        "fixed_start" => "INTEGER",
    ),
    survey!("timebox_proposals",
        "basis_json" => "TEXT",
        "edit_json" => "TEXT",
    ),
];

// The first and last steps are unconditional DDL. Only survey steps
// accept an installed mask, indexed by the names on that same survey.
fn step(index: usize) -> &'static str {
    if index == 0 {
        return BASE;
    }
    if index == TABLES.len() + 1 {
        return SERIES;
    }
    TABLES.get(index - 1).map_or("", |table| table.query)
}

fn missing(index: usize, installed: u32) -> impl Iterator<Item = &'static str> {
    TABLES
        .get(index.wrapping_sub(1))
        .into_iter()
        .flat_map(|t| t.changes.iter().copied().enumerate())
        .filter_map(move |(bit, sql)| (installed & (1 << bit) == 0).then_some(sql))
}

thread_local! {
    static OUTPUT: std::cell::RefCell<String> = const { std::cell::RefCell::new(String::new()) };
}

#[no_mangle]
pub extern "C" fn schema_step(index: usize, survey: bool, installed: u32) -> *const u8 {
    OUTPUT.with_borrow_mut(|out| {
        out.clear();
        if survey {
            out.push_str(step(index));
        } else {
            for sql in missing(index, installed) {
                if !out.is_empty() {
                    out.push('\0');
                }
                out.push_str(sql);
            }
        }
        out.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn schema_length() -> usize {
    OUTPUT.with_borrow(|out| out.len())
}

#[test]
fn every_partial_upgrade() {
    assert!(step(0).contains("timebox_rewards"));
    assert!(step(TABLES.len() + 1).contains("timebox_series"));
    assert!(step(TABLES.len() + 2).is_empty());
    for (i, table) in TABLES.iter().enumerate() {
        let names: Vec<_> = step(i + 1).split('\0').skip(1).collect();
        assert_eq!(names.len(), table.changes.len());
        assert!(names.len() <= 32);
        for mask in 0..(1u32 << names.len()) {
            let ddl = missing(i + 1, mask).collect::<Vec<_>>();
            assert_eq!(ddl.len(), names.len() - mask.count_ones() as usize);
            for (bit, name) in names.iter().enumerate() {
                assert_eq!(
                    ddl.iter()
                        .any(|sql| sql.contains(&format!(" COLUMN {name} "))),
                    mask & (1 << bit) == 0
                );
            }
        }
    }
}
