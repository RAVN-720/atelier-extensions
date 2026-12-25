//! One slot per baseline calendar date. The last slot accumulates every
//! eligible watch date; no daily history is retained for the watch period.
use super::{EVENTS, RUNS, SHARE};
use std::cell::RefCell;

const DAYS: usize = 30;
const KEYS: usize = 6;
type Buckets = [[[f64; 2]; DAYS + 1]; KEYS];
thread_local! {
 static COUNTS:RefCell<Buckets>=const{RefCell::new([[[0.;2];DAYS+1];KEYS])};
 static RESULT:RefCell<[f64;4]>=const{RefCell::new([0.;4])};
}

#[no_mangle]
pub extern "C" fn baseline_days() -> usize {
    DAYS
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
            RESULT.set([0.; 4]);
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
        RESULT.set([n, d, a, b]);
        first
    })
}
#[no_mangle]
pub extern "C" fn rate_value(i: usize) -> f64 {
    RESULT.with_borrow(|r| r[i])
}

#[no_mangle]
pub extern "C" fn volume(before: f64, after: f64) -> u32 {
    if before < RUNS {
        0
    } else if after >= RUNS {
        2
    } else {
        1
    }
}
#[no_mangle]
pub extern "C" fn settled(ready: f64, eligible: f64) -> bool {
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
        assert_eq!(RESULT.take(), [5., 15., 3., 10.]);
        assert_eq!(pool_rate(0, 27), 27);
        assert_eq!(RESULT.take(), [6., 23., 3., 10.]);
        assert_eq!(pool_rate(1, 30), 0);
        assert_eq!(RESULT.take(), [0.; 4]);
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
