//! One slot per baseline calendar date. The last slot accumulates every
//! eligible watch date; no daily history is retained for the watch period.
use super::{judge, EVENTS, RUNS, SHARE};
use std::cell::RefCell;

const DAYS: usize = 30;
// IDs match RATES in verdict.ts. Review rounds and chat asks come
// directly from their respective SQL queries.
const STAGE_FAILURES: usize = 0;
const STAGE_RETRIES: usize = 1;
const TASK_REWORKS: usize = 2;
pub(super) const REVIEW_ROUNDS: usize = 3;
const ASKS: usize = 4;
pub(super) const CHAT_ASKS: usize = 5;
const KEYS: usize = 6;
type Buckets = [[[f64; 2]; DAYS + 1]; KEYS];
thread_local! {
 static COUNTS:RefCell<Buckets>=const{RefCell::new([[[0.;2];DAYS+1];KEYS])};
 static RESULT:RefCell<[f64;6]>=const{RefCell::new([0.;6])};
}

#[no_mangle]
pub extern "C" fn baseline_days() -> usize {
    DAYS
}

#[no_mangle]
pub extern "C" fn reset_rates() {
    COUNTS.with_borrow_mut(|rates| rates.fill([[0.; 2]; DAYS + 1]));
}

#[no_mangle]
pub extern "C" fn record_counters(
    day: usize,
    records: f64,
    failures: f64,
    retries: f64,
    asks: f64,
    reworks: f64,
    tasks: f64,
) {
    for (key, n, d) in [
        (STAGE_FAILURES, failures, records),
        (STAGE_RETRIES, retries, records),
        (ASKS, asks, records),
        (TASK_REWORKS, reworks, tasks),
    ] {
        record_rate(key, day, n, d);
    }
}

#[no_mangle]
pub extern "C" fn soft(key: usize) -> bool {
    matches!(key, TASK_REWORKS | REVIEW_ROUNDS)
}

fn rate(n: f64, d: f64) -> f64 {
    if d == 0. {
        f64::NAN
    } else {
        n / d
    }
}

#[no_mangle]
pub extern "C" fn record_rate(key: usize, day: usize, n: f64, d: f64) {
    COUNTS.with_borrow_mut(|rates| {
        let values = &mut rates[key][day];
        values[0] += n;
        values[1] += d;
    })
}

#[no_mangle]
pub extern "C" fn pool_rate(key: usize, clean: usize) -> usize {
    COUNTS.with_borrow(|rates| {
        let Some(days) = rates.get(key) else {
            RESULT.set([0., 0., 0., 0., f64::NAN, f64::NAN]);
            return 0;
        };
        let [a, b] = days[DAYS];
        let (mut n, mut d) = (0., 0.);
        let mut first = DAYS;
        // Include the complete clean baseline. Add older days only until the
        // minimum is reached, even if the denominator is still zero.
        while first > 0 && (first > clean || n + d < EVENTS) {
            first -= 1;
            n += days[first][0];
            d += days[first][1]
        }
        RESULT.set([n, d, a, b, rate(n, d), rate(a, b)]);
        first
    })
}
#[no_mangle]
pub extern "C" fn rate_value(i: usize) -> f64 {
    RESULT.with_borrow(|r| r[i])
}

#[no_mangle]
pub extern "C" fn rate_status() -> i32 {
    RESULT.with_borrow(|&[n, d, a, b, _, _]| judge(n, d, a, b))
}

pub(super) fn volume(before: f64, after: f64) -> u32 {
    if before < RUNS {
        0
    } else if after >= RUNS {
        2
    } else {
        1
    }
}
pub(super) fn settled(ready: f64, eligible: f64) -> bool {
    ready > 0. && ready / eligible >= SHARE
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn baseline_is_inclusive_and_borrows_only_until_ready() {
        record_rate(0, 29, 1., 5.);
        record_rate(0, 28, 4., 10.);
        record_rate(0, 27, 1., 8.);
        record_rate(0, 26, 2., 8.);
        record_rate(0, 30, 1., 6.);
        record_rate(0, 30, 2., 4.);
        assert_eq!(pool_rate(0, 29), 28);
        assert_eq!(RESULT.take(), [5., 15., 3., 10., 5. / 15., 0.3]);
        assert_eq!(pool_rate(0, 27), 27);
        assert_eq!(RESULT.take(), [6., 23., 3., 10., 6. / 23., 0.3]);
        assert_eq!(pool_rate(1, 30), 0);
        assert!(rate_value(4).is_nan() && rate_value(5).is_nan());
    }
    #[test]
    fn counters_are_classified_and_cleared_between_windows() {
        record_counters(29, 100., 10., 20., 0., 6., 3.);
        record_counters(30, 100., 25., 10., 8., 1., 0.);
        for (key, before, after, status) in [
            (STAGE_FAILURES, 0.1, 0.25, 2),
            (STAGE_RETRIES, 0.2, 0.1, 1),
            (ASKS, 0., 0.08, 2),
        ] {
            pool_rate(key, 29);
            assert_eq!([rate_value(4), rate_value(5)], [before, after]);
            assert_eq!(rate_status(), status);
        }
        pool_rate(TASK_REWORKS, 29);
        assert_eq!(rate_value(4), 2.);
        assert!(rate_value(5).is_nan());
        assert_eq!(rate_status(), 0);
        assert_eq!((0..KEYS).filter(|&i| soft(i)).collect::<Vec<_>>(), [2, 3]);
        reset_rates();
        pool_rate(STAGE_FAILURES, 29);
        assert_eq!(rate_status(), 0);
        assert!(rate_value(4).is_nan() && rate_value(5).is_nan());
    }

    #[test]
    fn volume_thresholds() {
        assert_eq!(volume(19., 100.), 0);
        assert_eq!(volume(20., 19.), 1);
        assert_eq!(volume(20., 20.), 2);
        assert!(!settled(0., 0.));
        assert!(!settled(89., 100.));
        assert!(settled(90., 100.))
    }
}
