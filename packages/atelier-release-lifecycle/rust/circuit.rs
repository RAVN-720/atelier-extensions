//! Numeric state for a single synchronous update, independent of database
//! connections. Keep insertion order even when clocks on different hosts skew.
use std::cell::RefCell;
const WINDOW: f64 = 900_000.;
const LIMIT: usize = 100;
struct History {
    times: [f64; LIMIT],
    len: usize,
    head: usize,
    now: f64,
}
impl History {
    const fn new(now: f64) -> Self {
        Self {
            times: [0.; LIMIT],
            len: 0,
            head: 0,
            now,
        }
    }
    fn push(&mut self, at: f64) {
        self.times[(self.head + self.len) % LIMIT] = at;
        if self.len == LIMIT {
            self.head = (self.head + 1) % LIMIT;
        } else {
            self.len += 1;
        }
    }
}
thread_local! { static HISTORY: RefCell<History> = const { RefCell::new(History::new(0.)) }; }

#[no_mangle]
pub extern "C" fn history_begin(now: f64) {
    HISTORY.with(|h| *h.borrow_mut() = History::new(now))
}
#[no_mangle]
pub extern "C" fn history_sample(at: f64) -> bool {
    if !at.is_finite() {
        return false;
    }
    HISTORY.with(|h| {
        let mut history = h.borrow_mut();
        if at > history.now - WINDOW {
            history.push(at)
        }
    });
    true
}
#[no_mangle]
pub extern "C" fn history_finish() -> usize {
    HISTORY.with(|h| {
        let mut history = h.borrow_mut();
        let now = history.now;
        history.push(now);
        history.len
    })
}
#[no_mangle]
pub extern "C" fn history_at(index: usize) -> f64 {
    HISTORY.with(|h| {
        let history = h.borrow();
        history.times[(history.head + index % LIMIT) % LIMIT]
    })
}
#[no_mangle]
pub extern "C" fn recovery_required(count: usize) -> bool {
    count >= 5
}
#[no_mangle]
pub extern "C" fn cooldown(current: f64, now: f64, retry: f64, count: usize) -> f64 {
    let until = if !retry.is_nan() {
        now + retry
    } else if recovery_required(count) {
        now + WINDOW
    } else {
        0.
    };
    current.max(until)
}
#[no_mangle]
pub extern "C" fn retry_delay(previous: u32, attempts: u32) -> u32 {
    previous.max((50 << attempts.saturating_sub(1).min(10)).min(30_000))
}

#[test]
fn history_keeps_only_the_latest_insertions() {
    history_begin(WINDOW);
    assert!(!history_sample(f64::INFINITY));
    assert!(history_sample(0.));
    assert!(history_sample(1.));
    assert_eq!(history_finish(), 2);
    assert_eq!(history_at(0), 1.);
    history_begin(WINDOW);
    for i in (1..500).rev() {
        assert!(history_sample(i as f64));
    }
    assert_eq!(history_finish(), 100);
    assert_eq!(history_at(0), 99.);
    assert_eq!(history_at(98), 1.);
    assert_eq!(history_at(99), WINDOW);
}
#[test]
fn timing() {
    assert_eq!(cooldown(0., 17., f64::NAN, 4), 0.);
    assert_eq!(cooldown(0., 17., f64::NAN, 5), WINDOW + 17.);
    assert_eq!(cooldown(0., 17., 0., 5), 17.);
    assert_eq!(cooldown(25., 17., 3., 5), 25.);
    assert_eq!(retry_delay(0, 1), 50);
    assert_eq!(retry_delay(500, 3), 500);
    assert_eq!(retry_delay(0, 10), 25_600);
    assert_eq!(retry_delay(0, u32::MAX), 30_000);
}
