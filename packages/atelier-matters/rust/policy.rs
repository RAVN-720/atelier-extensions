//! The host keeps the log and user-facing strings. Claim each timestamp once
//! within an hour. Equidistant rows prefer the earlier original log position.
mod log;
mod timeline;
mod store;
use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::BTreeSet;

const MIN: f64 = 15. * 60_000.;
const MAX: f64 = 7. * 24. * 3_600_000.;
const FALLBACK: f64 = 24. * 3_600_000.;
const WINDOW: f64 = 3_600_000.;

#[no_mangle]
pub extern "C" fn minimum() -> f64 {
    MIN
}
#[no_mangle]
pub extern "C" fn maximum() -> f64 {
    MAX
}
#[no_mangle]
pub extern "C" fn fallback() -> f64 {
    FALLBACK
}
#[no_mangle]
pub extern "C" fn clamp(at: f64, now: f64) -> f64 {
    if at.is_nan() || now.is_nan() {
        return f64::NAN;
    }
    at.max(now + MIN).min(now + MAX)
}

#[derive(Clone, Copy, PartialEq)]
struct Time(f64);
impl Eq for Time {}
impl PartialOrd for Time {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Time {
    fn cmp(&self, other: &Self) -> Ordering {
        self.0.partial_cmp(&other.0).expect("finite time")
    }
}
#[derive(Default)]
struct Candidates(BTreeSet<(Time, i32)>);
impl Candidates {
    fn add(&mut self, at: f64, row: i32) {
        if at.is_finite() {
            self.0.insert((Time(at), row));
        }
    }
    fn claim(&mut self, at: f64) -> i32 {
        if !at.is_finite() {
            return -1;
        }
        let key = (Time(at), 0);
        let left = self
            .0
            .range(..key)
            .next_back()
            .and_then(|&(t, _)| self.0.range((t, 0)..).next());
        let right = self.0.range(key..).next();
        let best = left
            .into_iter()
            .chain(right)
            .filter(|(time, _)| (time.0 - at).abs() <= WINDOW)
            .min_by_key(|(time, row)| (Time((time.0 - at).abs()), *row))
            .copied();
        if let Some(pair) = best {
            self.0.remove(&pair);
            pair.1
        } else {
            -1
        }
    }
}
thread_local! {static ROWS:RefCell<[Candidates;2]>=RefCell::new(Default::default());}
#[no_mangle]
pub extern "C" fn add(question: bool, at: f64, row: i32) {
    ROWS.with(|rows| rows.borrow_mut()[question as usize].add(at, row));
}
#[no_mangle]
pub extern "C" fn claim(question: bool, at: f64) -> i32 {
    ROWS.with(|rows| rows.borrow_mut()[question as usize].claim(at))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn time_bounds() {
        assert!(clamp(f64::NAN, 0.).is_nan());
        assert_eq!(clamp(-1., 500.), 500. + MIN);
        assert_eq!(clamp(f64::INFINITY, 500.), 500. + MAX);
        assert_eq!(clamp(FALLBACK, 0.), FALLBACK);
    }
    #[test]
    fn nearest_stable_claims() {
        let mut c = Candidates::default();
        for (at, row) in [(2., 4), (0., 8), (0., 1), (2., 7), (f64::NAN, 0)] {
            c.add(at, row)
        }
        assert_eq!(c.claim(1.), 1);
        assert_eq!(c.claim(1.), 4);
        assert_eq!(c.claim(1.), 7);
        assert_eq!(c.claim(WINDOW + 1.), -1);
        assert_eq!(c.claim(WINDOW), 8);
        assert_eq!(c.claim(0.), -1);
    }
    #[test]
    fn disjoint_kinds() {
        add(true, 3., 4);
        add(false, 3., 2);
        assert_eq!(claim(true, 3.), 4);
        assert_eq!(claim(false, 3.), 2);
    }
}

// Close requests take priority. A previously seen pending request remains
// actionable, while a newly answered one may be unread without being open.
#[no_mangle]
pub extern "C" fn summary(
    active: bool,
    enabled: bool,
    pending: bool,
    notice: bool,
    unread_question: bool,
) -> u32 {
    if !active {
        return 0;
    }
    let attention = if pending { 2 } else { u32::from(notice) };
    attention | (u32::from(enabled) << 2) | (u32::from(notice || unread_question) << 3)
}

#[test]
fn summary_read_and_action_are_independent() {
    assert_eq!(summary(false, true, true, true, true), 0);
    assert_eq!(summary(true, false, true, false, false), 2);
    assert_eq!(summary(true, false, false, false, true), 8);
    assert_eq!(summary(true, true, false, true, false), 13);
    assert_eq!(summary(true, true, true, true, false), 14);
}
