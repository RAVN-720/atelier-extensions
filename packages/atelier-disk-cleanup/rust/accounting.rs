//! Pure disk-pressure and recovery policy. Only the host can read files,
//! checkpoint a task, or start a cleanup.
use std::cell::RefCell;

// A warning can contain a whole child report. Keep at most 128 fixed-size
// fingerprints per channel and allow a warning again after eviction.
const CAPACITY: usize = 128;
type Digest = [i64; 4];
#[derive(Default)]
struct Errors(std::collections::VecDeque<Digest>);
impl Errors {
    fn first(&mut self, key: Digest) -> bool {
        if self.0.contains(&key) {
            return false;
        }
        if self.0.len() == CAPACITY {
            self.0.pop_front();
        }
        self.0.push_back(key);
        true
    }
}
thread_local! {static ERRORS:RefCell<Errors>=RefCell::new(Errors::default());}
#[no_mangle]
pub extern "C" fn warn(a: i64, b: i64, c: i64, d: i64) -> bool {
    ERRORS.with_borrow_mut(|errors| errors.first([a, b, c, d]))
}
#[no_mangle]
pub extern "C" fn interval() -> f64 {
    30. * 60_000.
}
#[no_mangle]
pub extern "C" fn recent(at: f64, when: f64) -> bool {
    when > 0. && when <= MAX_SAFE && when.fract() == 0. && when <= at && at - when < interval()
}
#[no_mangle]
pub extern "C" fn outcome(total: f64, freed: f64, below: bool) -> u32 {
    if freed >= meaningful(total) {
        0
    } else if below {
        1
    } else {
        2
    }
}

const MAX_SAFE: f64 = 9007199254740991.;
#[no_mangle]
pub extern "C" fn threshold() -> f64 {
    90.
}
#[no_mangle]
pub extern "C" fn cooldown() -> f64 {
    6. * 3_600_000.
}
#[no_mangle]
pub extern "C" fn escalation() -> f64 {
    3.
}
#[no_mangle]
pub extern "C" fn meaningful(total: f64) -> f64 {
    if total.is_nan() {
        return total;
    }
    (total * 0.01).max(2147483648.)
}
#[no_mangle]
pub extern "C" fn total(blocks: f64, available: f64, size: f64) -> f64 {
    let bytes = blocks * size;
    if blocks > 0.
        && size > 0.
        && available >= 0.
        && available <= blocks
        && bytes <= MAX_SAFE
        && bytes == (bytes as u64) as f64
    {
        bytes
    } else {
        f64::NAN
    }
}
#[no_mangle]
pub extern "C" fn usage(blocks: f64, available: f64) -> f64 {
    (blocks - available) / blocks * 100.
}
#[no_mangle]
pub extern "C" fn below(usage: f64, available: f64, has_line: bool, line: f64) -> bool {
    if has_line {
        available >= line
    } else {
        usage < threshold()
    }
}
#[no_mangle]
pub extern "C" fn pressure(usage: f64, available: f64, has_line: bool, line: f64) -> bool {
    if has_line {
        available < line
    } else {
        usage >= threshold()
    }
}
#[no_mangle]
pub extern "C" fn reopen(
    continuous: bool,
    freed: bool,
    elapsed: f64,
    notice_elapsed: f64,
    previous: f64,
    current: f64,
) -> bool {
    if !continuous {
        elapsed >= cooldown()
    } else {
        freed || (current >= previous + escalation() && notice_elapsed >= cooldown())
    }
}
#[no_mangle]
pub extern "C" fn max_tasks_per_day() -> u32 {
    4
}
#[no_mangle]
pub extern "C" fn day_start(now: f64) -> f64 {
    now - 24. * 3_600_000.
}

/// 0 = hold, 1 = open, 2 = no-space-freed notice, 3 = daily cap notice.
/// A dip during an open run counts just like a dip after it. Repeated
/// account waits never restart the pressure or escalation clock.
#[no_mangle]
pub extern "C" fn episode(
    at: f64,
    used: f64,
    below: f64,
    started: f64,
    finished: f64,
    previous: f64,
    freed: bool,
    nothing: bool,
    notified: f64,
    warned: bool,
    capped: bool,
    cap_reported: bool,
) -> u32 {
    let prior = !started.is_nan();
    let continuous = below.is_nan() || below < started;
    if prior
        && !reopen(
            continuous,
            freed,
            at - finished,
            at - notified,
            previous,
            used,
        )
    {
        return if continuous && nothing && !warned {
            2
        } else {
            0
        };
    }
    if !capped {
        1
    } else if prior && !cap_reported {
        3
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn recovered(
    worktrees: bool,
    disk_check: bool,
    start: f64,
    end: f64,
    at: f64,
    bytes: f64,
) -> f64 {
    if worktrees
        && disk_check
        && at >= start
        && at <= end
        && bytes > 0.
        && bytes <= MAX_SAFE
        && bytes == (bytes as u64) as f64
    {
        bytes
    } else {
        0.
    }
}
// A CLI may have both recorded history and returned a summary. Count
// only one of them and never deduct more than the measured free-space gain.
#[no_mangle]
pub extern "C" fn deduction(
    before: f64,
    after: f64,
    worktrees: f64,
    other: f64,
    history: f64,
) -> f64 {
    if [before, after, worktrees, other, history]
        .iter()
        .any(|v| v.is_nan())
    {
        return f64::NAN;
    }
    (other + history.max(worktrees)).min((after - before).max(0.))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn errors_expire() {
        let mut errors = Errors::default();
        for i in 0..128 {
            assert!(errors.first([i; 4]));
        }
        assert!(!errors.first([0; 4]));
        assert!(errors.first([128; 4]));
        assert!(errors.first([0; 4]));
        assert_eq!(errors.0.len(), 128);
    }
    #[test]
    fn pressure_window() {
        assert!(!recent(10., 0.));
        assert!(!recent(10., 1.1));
        assert!(!recent(10., 11.));
        assert!(recent(interval(), 1.));
        assert!(!recent(interval() + 1., 1.));
        let total = 100e9;
        assert_eq!(outcome(total, meaningful(total), true), 0);
        assert_eq!(outcome(total, -1., true), 1);
        assert_eq!(outcome(total, 0., false), 2);
    }
    #[test]
    fn capacity() {
        assert_eq!(total(100., 10., 4096.), 409600.);
        assert_eq!(usage(100., 10.), 90.);
        assert!(total(100., 101., 4096.).is_nan());
        assert!(total(1., 0., 0.2).is_nan());
        assert!(total(MAX_SAFE, 0., 2.).is_nan());
        assert!(pressure(90., 10., false, 0.));
        assert!(below(90., 10., true, 10.));
        assert!(!pressure(90., 10., true, 10.));
    }
    #[test]
    fn cooldown_boundary() {
        assert!(reopen(true, true, 0., 0., 90., 90.));
        assert!(!reopen(false, true, cooldown() - 1., 0., 90., 94.));
        assert!(reopen(false, false, cooldown(), 0., 90., 90.));
        assert!(!reopen(true, false, cooldown(), cooldown() - 1., 90., 93.));
        assert!(reopen(true, false, cooldown(), cooldown(), 90., 93.));
        assert!(!reopen(true, false, cooldown(), cooldown(), 90., 92.99));
    }
    #[test]
    fn recovery_window_and_exact_bytes() {
        for at in [5., 10.] {
            assert_eq!(recovered(true, true, 5., 10., at, 2.), 2.);
        }
        for at in [4., 11., f64::NAN] {
            assert_eq!(recovered(true, true, 5., 10., at, 2.), 0.);
        }
        for bytes in [0., -1., 1.5, MAX_SAFE + 1., f64::NAN] {
            assert_eq!(recovered(true, true, 5., 10., 6., bytes), 0.);
        }
        assert_eq!(recovered(true, false, 5., 10., 6., 2.), 0.);
    }
    #[test]
    fn summary_and_history_overlap() {
        assert_eq!(deduction(100., 150., 20., 4., 20.), 24.);
        assert_eq!(deduction(100., 150., 20., 4., 24.), 28.);
        assert_eq!(deduction(100., 121., 20., 4., 24.), 21.);
        assert_eq!(deduction(120., 100., 20., 4., 24.), 0.);
    }
    #[test]
    fn episodes_preserve_limit_and_notice_priority() {
        let now = 2. * cooldown();
        let check = |below, freed, warned, cap, reported| {
            episode(
                now,
                90.,
                below,
                10.,
                now - 1.,
                90.,
                freed,
                !freed,
                now - 1.,
                warned,
                cap,
                reported,
            )
        };
        assert_eq!(check(f64::NAN, false, false, true, false), 2);
        assert_eq!(check(9., false, true, true, false), 0);
        assert_eq!(check(10., false, false, true, false), 0);
        assert_eq!(check(9., true, false, true, false), 3);
        assert_eq!(check(9., true, false, true, true), 0);
        assert_eq!(check(9., true, false, false, false), 1);
        assert_eq!(
            episode(
                now,
                90.,
                f64::NAN,
                f64::NAN,
                now,
                90.,
                false,
                false,
                now,
                false,
                false,
                false
            ),
            1
        );
        assert_eq!(day_start(86_400_010.), 10.);
        assert_eq!(max_tasks_per_day(), 4);
    }
}

// Status is a read-only snapshot. Stop at the first failed top-level chat.
// A cleared rail does not erase a failure of the latest durable turn.
// Keep the rowid tie-break shared with the separate settlement check.
const FAILED_CHAT: &str = r"SELECT 1 FROM conversations c
    WHERE c.task_id=? AND c.task_record_id IS NULL AND (
        c.rail_state COLLATE BINARY = 'failed' OR EXISTS (
            SELECT 1 FROM chat_turns t WHERE t.rowid=(
                SELECT recent.rowid FROM chat_turns recent WHERE recent.conversation_id=c.id
                ORDER BY recent.started_at DESC,recent.rowid DESC LIMIT 1
            ) AND EXISTS (
                SELECT 1 FROM token_usage_events u WHERE u.source='chat'
                    AND u.ref_id=t.draft_message_id AND u.status='failed'
            )
        )
    ) LIMIT 1";
#[no_mangle]
pub extern "C" fn failed_chat_sql() -> *const u8 {
    FAILED_CHAT.as_ptr()
}
#[no_mangle]
pub extern "C" fn failed_chat_size() -> usize {
    FAILED_CHAT.len()
}

#[no_mangle]
pub extern "C" fn artifact_valid(freed: f64, domains_object: bool) -> bool {
    domains_object && freed.is_finite() && freed >= 0.
}
#[no_mangle]
pub extern "C" fn artifact_count(deleted: f64, rows: i32) -> f64 {
    if rows < 0 {
        -1.
    } else {
        deleted + f64::from(rows)
    }
}

#[no_mangle]
pub extern "C" fn simulation_valid(percent: f64) -> bool {
    (0.0..=100.0).contains(&percent)
}
#[no_mangle]
pub extern "C" fn available_bytes(blocks: f64, size: f64, total: f64, percent: f64) -> f64 {
    if percent.is_nan() {
        blocks * size
    } else {
        (total * (1. - percent / 100.)).round()
    }
}

#[test]
fn child_counts_and_capacity_samples() {
    assert!(artifact_valid(0., true));
    assert!(!artifact_valid(1., false));
    for n in [-1., f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
        assert!(!artifact_valid(n, true));
        assert!(!simulation_valid(n));
    }
    assert_eq!(artifact_count(15., 4), 19.);
    assert_eq!(artifact_count(15., -1), -1.);
    assert_eq!(available_bytes(10., 4096., 123., f64::NAN), 40960.);
    assert!(simulation_valid(0.) && simulation_valid(100.) && !simulation_valid(101.));
    assert_eq!(available_bytes(10., 4096., 123., 50.), 62.);
}

#[no_mangle]
pub extern "C" fn poll() -> f64 {
    5. * 60_000.
}
#[no_mangle]
pub extern "C" fn settle_grace() -> f64 {
    10. * 60_000.
}

// Only eligible tasks proceed to per-chat checks for pending messages,
// failed turns and interactions. Explicit completion remains independent.
#[no_mangle]
pub extern "C" fn ready_to_settle(
    workflow: bool,
    chats: f64,
    turns: f64,
    running: bool,
    completed: f64,
    at: f64,
) -> bool {
    !workflow && chats > 0. && turns > 0. && !running && completed + settle_grace() <= at
}

#[no_mangle]
pub extern "C" fn after_prune(
    recovering: bool,
    busy: bool,
    freed: bool,
    remote_done: bool,
    elapsed: f64,
) -> u32 {
    if recovering && busy {
        // A previous parent can die while its CLI is still writing history.
        // Keep the old checkpoint until a check gets past its lock.
        0
    } else if recovering || freed || remote_done || elapsed >= poll() {
        2 // remeasure
    } else {
        1 // reuse this poll's sample
    }
}

#[test]
fn checkpoint_and_settlement_boundaries() {
    assert_eq!(after_prune(true, true, true, false, poll()), 0);
    assert_eq!(after_prune(true, false, false, false, 0.), 2);
    assert_eq!(after_prune(false, true, false, false, poll() - 1.), 1);
    assert_eq!(after_prune(false, false, false, false, poll()), 2);
    assert_eq!(after_prune(false, false, true, false, 0.), 2);
    assert_eq!(after_prune(false, false, false, true, 0.), 2);
    assert_eq!(after_prune(true, true, false, true, 0.), 0);
    let at = 100. + settle_grace();
    assert!(ready_to_settle(false, 1., 1., false, 100., at));
    assert!(!ready_to_settle(false, 1., 1., false, 101., at));
    assert!(!ready_to_settle(false, 1., 1., false, f64::NAN, at));
    assert!(!ready_to_settle(true, 1., 1., false, 100., at));
    assert!(!ready_to_settle(false, 0., 1., false, 100., at));
    assert!(!ready_to_settle(false, 1., 0., false, 100., at));
    assert!(!ready_to_settle(false, 1., 1., true, 100., at));
}
