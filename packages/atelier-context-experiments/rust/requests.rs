//! Primary measurement queries. Only fixed fragments enter the buffer.
//! The host binds owner, timestamps, stratum and sample size as parameters.
use super::{rates, DAY, RUNS};
use std::cell::RefCell;

const CAPACITY: usize = 1024;
thread_local! {
    static SQL: RefCell<[u8; CAPACITY]> = const { RefCell::new([0; CAPACITY]) };
}

#[no_mangle]
pub extern "C" fn request_sql_ptr() -> *const u8 {
    SQL.with_borrow(|sql| sql.as_ptr())
}

// Core's official SQL inventory matches whitespace and placeholder counts
// exactly. Scope kinds are bound values, never literals in the SQL text.
const KINDS: [&str; 4] = [
    "stage",
    "user_chat,task_chat,schedule",
    "owner",
    "stage,user_chat,task_chat,schedule,owner",
];

#[no_mangle]
pub extern "C" fn request_kinds(scope: usize) -> usize {
    let Some(kinds) = KINDS.get(scope) else {
        return 0;
    };
    SQL.with_borrow_mut(|sql| sql[..kinds.len()].copy_from_slice(kinds.as_bytes()));
    kinds.len()
}

// The caller copies the result before calling the database or host.
#[no_mangle]
pub extern "C" fn request_sql(scope: usize, owner: bool, first: bool, latest: bool) -> usize {
    let Some(kinds) = KINDS.get(scope) else {
        return 0;
    };
    SQL.with_borrow_mut(|sql| {
        let mut size = 0;
        let mut push = |part: &str| {
            let end = size + part.len();
            sql[size..end].copy_from_slice(part.as_bytes());
            size = end;
        };
        push(if latest { "SELECT value FROM (" } else {
            "SELECT stratum, COUNT(*) AS n, SUM(value) AS total, SUM(CAST(value AS REAL) * value) AS squares FROM ("
        });
        if first {
            push("SELECT stratum, at, value FROM (\n        ");
        }
        push("SELECT runtime || '/' || kind AS stratum, at, input_tokens AS value");
        if first {
            push(",\n          ROW_NUMBER() OVER (PARTITION BY kind, CASE WHEN kind = 'stage' THEN stage_record_id ELSE chat_turn_id END ORDER BY at, id) AS rn\n       ");
        }
        push(" FROM model_requests WHERE depth = 0 AND kind IN (");
        push("?");
        for _ in kinds.as_bytes().iter().filter(|&&b| b == b',') {
            push(",?");
        }
        push(")");
        if owner {
            push(" AND owner_id = ?");
        }
        push(" AND at >= ? AND at < ?");
        if first {
            push(" AND (CASE WHEN kind = 'stage' THEN stage_record_id ELSE chat_turn_id END) IS NOT NULL\n      ) WHERE rn = 1 AND at >= ?");
        }
        push(if latest { ") WHERE stratum = ? ORDER BY at DESC LIMIT ?" } else { ") GROUP BY stratum" });
        size
    })
}

#[no_mangle]
pub extern "C" fn request_floor(start: f64) -> f64 {
    start - rates::baseline_days() as f64 * DAY
}

// Look back one day to exclude runs which began before the measurement window.
#[no_mangle]
pub extern "C" fn request_begin(from: f64, first: bool) -> f64 {
    if first {
        from - DAY
    } else {
        from
    }
}

#[no_mangle]
pub extern "C" fn needs_sample(clean: f64, floor: f64, count: f64) -> bool {
    clean > floor && count < RUNS
}

#[test]
fn bind_order_and_query_bounds() {
    for scope in 0..4 {
        for bits in 0..8 {
            let (owner, first, latest) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0);
            let len = request_sql(scope, owner, first, latest);
            assert!((1..CAPACITY).contains(&len));
            SQL.with_borrow(|sql| {
                let query = std::str::from_utf8(&sql[..len]).unwrap();
                assert_eq!(
                    query.matches('?').count(),
                    KINDS[scope].split(',').count()
                        + 2
                        + owner as usize
                        + first as usize
                        + 2 * latest as usize
                );
                assert_eq!(query.contains("ORDER BY at, id"), first);
                assert_eq!(query.contains("owner_id"), owner);
                assert_eq!(query.ends_with("LIMIT ?"), latest);
            });
        }
    }
    assert_eq!(request_sql(4, false, false, false), 0);
    assert!(!needs_sample(10., 10., 0.));
    assert!(!needs_sample(11., 10., RUNS));
    assert!(needs_sample(11., 10., RUNS - 1.));
    assert_eq!(request_begin(DAY, true), 0.);
    assert_eq!(request_begin(DAY, false), DAY);
}

// Rate IDs match the scoreboard definitions. Return at most one cursor
// at a time so the host never has to materialize or merge a full history.
#[no_mangle]
pub extern "C" fn rate_query(key: usize, index: usize) -> usize {
    let text = match (key, index) {
        (rates::REVIEW_ROUNDS, 0) => "SELECT credited_at, rework_rounds FROM work_units WHERE status = 'credited' AND credited_at >= ? AND credited_at < ?",
        (rates::CHAT_ASKS, 0) => "SELECT created_at FROM agent_interactions WHERE scope_kind = 'chat-turn' AND created_at >= ? AND created_at < ?",
        (rates::CHAT_ASKS, 1) => "SELECT MIN(at) AS at FROM model_requests WHERE depth = 0 AND kind IN ('user_chat','task_chat') AND chat_turn_id IS NOT NULL AND at >= ? AND at < ? GROUP BY chat_turn_id",
        _ => return 0,
    };
    SQL.with_borrow_mut(|sql| sql[..text.len()].copy_from_slice(text.as_bytes()));
    text.len()
}

#[test]
fn only_direct_sources_open_cursors() {
    for key in 0..6 {
        let count = (0..3).take_while(|&i| rate_query(key, i) != 0).count();
        assert_eq!(count, [0, 0, 0, 1, 0, 2][key]);
    }
}
