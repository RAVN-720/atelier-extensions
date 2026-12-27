//! A service remembers the last 128 distinct warning digests. Never retain
//! original error text, child output, or host references in this module.
use std::cell::RefCell;
const WARNING_LIMIT: usize = 128;
type Digest = [i64; 4];
struct Warnings {
    entries: [Digest; WARNING_LIMIT],
    next: usize,
    size: usize,
}
impl Warnings {
    const fn new() -> Self {
        Self {
            entries: [[0; 4]; WARNING_LIMIT],
            next: 0,
            size: 0,
        }
    }
    fn remember(&mut self, digest: Digest) -> bool {
        if self.entries[..self.size].contains(&digest) {
            return false;
        }
        self.entries[self.next] = digest;
        self.next = (self.next + 1) % WARNING_LIMIT;
        self.size = (self.size + 1).min(WARNING_LIMIT);
        true
    }
}
thread_local! {static WARNINGS:RefCell<Warnings>=const{RefCell::new(Warnings::new())};}
#[no_mangle]
pub extern "C" fn warn(a: i64, b: i64, c: i64, d: i64) -> bool {
    WARNINGS.with_borrow_mut(|w| w.remember([a, b, c, d]))
}
#[no_mangle]
pub extern "C" fn count(value: f64, minimum: f64) -> bool {
    value >= minimum && value <= 9007199254740991. && value.fract() == 0.
}
#[no_mangle]
pub extern "C" fn capacity(freed: f64, before: f64, after: f64) -> bool {
    [freed, before, after]
        .iter()
        .all(|value| value.is_finite() && *value >= 0.)
}
#[no_mangle]
pub extern "C" fn failed(status_failed: bool, upload_failed: bool, error: bool) -> bool {
    status_failed || upload_failed || error
}
#[no_mangle]
pub extern "C" fn max_stdout() -> u32 {
    64 * 1024 * 1024
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinct_ring() {
        let mut warnings = Warnings::new();
        for i in 0..128 {
            assert!(warnings.remember([i; 4]));
            assert!(!warnings.remember([i; 4]));
        }
        assert!(!warnings.remember([0; 4]));
        assert!(warnings.remember([128; 4]));
        assert!(warnings.remember([0; 4]));
        assert!(!warnings.remember([127; 4]));
        assert_eq!(warnings.size, WARNING_LIMIT);
    }
    #[test]
    fn counters() {
        assert!(count(5., 5.));
        for x in [4., 5.1, 9007199254740992., f64::NAN, f64::INFINITY] {
            assert!(!count(x, 5.));
        }
        assert!(capacity(8., 10., 6.));
        assert!(!capacity(0., -1., 2.));
        assert!(!capacity(0., 0., f64::NAN));
    }
    #[test]
    fn prior_upload_failures() {
        assert!(failed(false, true, false));
        assert!(failed(false, false, true));
        assert!(!failed(false, false, false));
    }
}

// Negative sizes mean a required array was missing or malformed. Optional
// counters default to the visible row count in the host. Never pass paths,
// keys or child output across the Wasm boundary.
#[no_mangle]
pub extern "C" fn report(
    status: i32,
    deleted: f64,
    deleted_total: f64,
    planned: f64,
    failed_rows: f64,
    kept: f64,
    kept_total: f64,
    archive_bytes: f64,
    freed: f64,
    before: f64,
    after: f64,
    outputs: bool,
    pruned: f64,
    pruned_total: f64,
    queued: f64,
    pruned_bytes: f64,
    planned_bytes: f64,
    nonzero: bool,
    error: bool,
    upload_failed: bool,
) -> u32 {
    if !(0..=2).contains(&status)
        || ![deleted, planned, failed_rows, kept, archive_bytes]
            .into_iter()
            .all(|n| count(n, 0.))
        || !count(deleted_total, deleted)
        || !count(kept_total, kept)
        || !capacity(freed, before, after)
    {
        return 0;
    }
    if outputs
        && (![pruned, queued, pruned_bytes, planned_bytes]
            .into_iter()
            .all(|n| count(n, 0.))
            || !count(pruned_total, pruned))
    {
        return 1;
    }
    if nonzero && !error {
        return 2;
    }
    // Older installed scripts reported upload failures as skips.
    if failed(status == 2, upload_failed, error) {
        3
    } else {
        4
    }
}

#[no_mangle]
pub extern "C" fn output_size(previous: f64, added: f64) -> f64 {
    let size = previous + added;
    if previous < 0. || size > f64::from(max_stdout()) {
        -1.
    } else {
        size
    }
}

// No newline: append. No nonblank line after the first newline: join
// the first line to the previous tail. Otherwise replace both fragments.
#[no_mangle]
pub extern "C" fn line_action(first: i32, trimmed_end: i32) -> u32 {
    if first < 0 {
        0
    } else if trimmed_end <= first {
        1
    } else {
        2
    }
}

// Avoid pinning large diagnostic chunks through short V8 sliced strings.
#[no_mangle]
pub extern "C" fn detach(units: u32, parent: u32) -> bool {
    parent >= 4096 && units >= 13 && units <= parent / 2
}

#[test]
fn report_precedence() {
    let run = |status, outputs, pruned, error| {
        report(
            status, 0., 0., 0., 0., 0., 0., 0., 1., 1., 2., outputs, pruned, 0., 0., 0., 0., true,
            error, false,
        )
    };
    assert_eq!(run(-1, true, -1., false), 0);
    assert_eq!(run(0, true, -1., false), 1);
    assert_eq!(run(0, false, -1., false), 2);
    assert_eq!(run(0, false, -1., true), 3);
}
#[test]
fn tail_limits() {
    assert_eq!(line_action(-1, 0), 0);
    assert_eq!(line_action(3, 3), 1);
    assert_eq!(line_action(0, 2), 2);
    let cap = f64::from(max_stdout());
    assert_eq!(output_size(cap - 1., 1.), cap);
    assert_eq!(output_size(cap, 1.), -1.);
    assert_eq!(output_size(-1., 1.), -1.);
    assert!(detach(13, 4096));
    assert!(!detach(4096, 4096));
}

// A stopped request cannot join an old job or open a new one. Only equal
// modes share results. The host owns the child, admission and abort signals.
#[no_mangle]
pub extern "C" fn schedule(cancelled: bool, busy: bool, same_mode: bool) -> u32 {
    match (cancelled, busy, same_mode) {
        (true, _, _) => 0,
        (_, false, _) => 1,
        (_, true, true) => 2,
        (_, true, false) => 3,
    }
}

#[no_mangle]
pub extern "C" fn deadline_ms(index: u32) -> u32 {
    match index {
        0 => 2 * 3_600_000, // child
        1 | 2 => 10_000,    // admission, shutdown grace
        _ => 0,
    }
}

#[no_mangle]
pub extern "C" fn retry_ms(paused: bool, remaining: f64) -> u32 {
    if paused || remaining <= 0. {
        return 0;
    }
    (remaining as u32).min(250)
}

#[test]
fn stopped_jobs_do_not_admit_waiters() {
    for busy in [false, true] {
        for same in [false, true] {
            assert_eq!(schedule(true, busy, same), 0);
            assert_eq!(
                schedule(false, busy, same),
                if !busy {
                    1
                } else if same {
                    2
                } else {
                    3
                }
            );
        }
    }
    assert_eq!(retry_ms(true, 1000.), 0);
    assert_eq!(retry_ms(false, 0.), 0);
    assert_eq!(retry_ms(false, 190.), 190);
    assert_eq!(retry_ms(false, 1000.), 250);
    assert_eq!(deadline_ms(0), 7_200_000);
    assert_eq!(deadline_ms(1), 10_000);
    assert_eq!(deadline_ms(2), 10_000);
}
