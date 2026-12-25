//! Shared read plans for Atelier and loop-owner sweeps. The host still
//! decides who owns the conversation and performs the atomic replacement.
const QUERIES:&str=concat!(
    "moods\0SELECT source, source_id AS sourceId, occurred_at AS occurredAt, mood, classified_at AS classifiedAt FROM user_message_moods WHERE classified_at>? AND mood IN ('annoyed','upset') ORDER BY classified_at, source, source_id\0",
    "long\0SELECT 1 FROM messages WHERE conversation_id=? LIMIT 1 OFFSET ?\0",
    "turn\0SELECT completed_at FROM chat_turns WHERE conversation_id=? ORDER BY started_at DESC, rowid DESC LIMIT 1\0",
    "atelier\0SELECT task_id FROM owner_task_links ORDER BY created_at DESC LIMIT ?\0",
    "links\0SELECT task_id FROM owner_loop_tasks WHERE owner_id=? ORDER BY created_at DESC LIMIT ?\0",
    "bet\0SELECT body FROM owner_bets WHERE id=?\0",
    "review\0SELECT 1 FROM owner_wake_log w LEFT JOIN owner_runs r ON r.id=w.run_id WHERE w.owner_id=? AND w.date=? AND w.reason='daily_review' AND (w.run_id IS NULL OR r.id IS NULL OR r.status<>'failed')\0",
);

#[no_mangle]
pub extern "C" fn sweep_ptr() -> *const u8 {
    QUERIES.as_ptr()
}
#[no_mangle]
pub extern "C" fn sweep_len() -> usize {
    QUERIES.len()
}

// No wake for a cursor-only sweep. The reader reports the maximum over
// all changed signals, even when the detail includes only a few examples.
#[no_mangle]
pub extern "C" fn signal_action(
    changed: bool,
    has_latest: bool,
    elapsed: f64,
    coalesce: f64,
) -> u32 {
    if !changed || !has_latest {
        0
    } else if super::remind(elapsed, coalesce, false) {
        2
    } else {
        1
    }
}
#[no_mangle]
pub extern "C" fn next_cursor(seen: f64, previous: f64) -> f64 {
    if seen.is_nan() || previous.is_nan() {
        return f64::NAN;
    }
    if seen == 0. && previous == 0. {
        return if seen.is_sign_negative() && previous.is_sign_negative() {
            -0.
        } else {
            0.
        };
    }
    seen.max(previous)
}
// A circuit supersedes stale coverage. A previously seen circuit suppresses
// both notifications until it clears or the incident time changes.
#[no_mangle]
pub extern "C" fn incident_action(open: bool, seen: bool) -> u32 {
    match (open, seen) {
        (true, false) => 2,
        (true, true) => 0,
        (false, _) => 1,
    }
}

#[test]
fn sweep_disposition() {
    assert_eq!(signal_action(true, true, 59., 60.), 1);
    assert_eq!(signal_action(true, true, 60., 60.), 2);
    assert_eq!(signal_action(false, true, 60., 60.), 0);
    assert_eq!(signal_action(true, false, 60., 60.), 0);
    assert_eq!(next_cursor(2., 3.), 3.);
    assert_eq!(next_cursor(5., 3.), 5.);
    assert!(next_cursor(f64::NAN, 5.).is_nan());
    assert_eq!(incident_action(true, true), 0);
    assert_eq!(incident_action(true, false), 2);
    assert_eq!(incident_action(false, false), 1);
}

// Host supplies identity comparisons without disclosing account IDs.
// 0 suppressed, 1 retain the cursor, 2 wake on a fresh episode.
#[no_mangle]
pub extern "C" fn pace_action(sprint: bool, recorded: bool, same: bool) -> u32 {
    if sprint {
        0
    } else if recorded && same {
        1
    } else {
        2
    }
}

#[test]
fn pace_sprint_and_restarts() {
    assert_eq!(pace_action(true, true, true), 0);
    assert_eq!(pace_action(true, false, false), 0);
    assert_eq!(pace_action(false, false, true), 2);
    assert_eq!(pace_action(false, true, true), 1);
    assert_eq!(pace_action(false, true, false), 2);
}
