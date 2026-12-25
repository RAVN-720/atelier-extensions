//! Per-report numeric state. The host retains local calendar semantics and
//! never passes message content, response bodies or task identifiers to Wasm.
use super::HOUR;
use std::cell::RefCell;
#[derive(Default)]
struct Day {
    previous: Option<f64>,
    sessions: u32,
    used: [f64; 4],
    total: f64,
}

impl Day {
    fn visit(&mut self, at: f64, gap: f64) {
        if self.previous.is_none_or(|prev| at - prev >= gap) {
            self.sessions += 1;
        }
        self.previous = Some(at);
    }
    fn deduct(&mut self, bucket: usize, points: f64, limit: f64) -> f64 {
        let charged = points
            .min(limit - self.used[bucket])
            .min(100. - self.total)
            .max(0.);
        self.used[bucket] += charged;
        self.total += charged;
        charged
    }
}

thread_local! {static DAY:RefCell<Day>=RefCell::new(Day::default());}
#[no_mangle]
pub extern "C" fn visit(at: f64, gap: f64) {
    DAY.with_borrow_mut(|day| day.visit(at, gap));
}
#[no_mangle]
pub extern "C" fn sessions() -> u32 {
    DAY.with_borrow(|day| day.sessions)
}
#[no_mangle]
pub extern "C" fn deduct(bucket: usize, points: f64, limit: f64) -> f64 {
    DAY.with_borrow_mut(|day| day.deduct(bucket, points, limit))
}
#[no_mangle]
pub extern "C" fn score() -> f64 {
    DAY.with_borrow(|day| (100. - day.total).max(0.))
}
#[no_mangle]
pub extern "C" fn wait_ms(
    start: f64,
    end: f64,
    first: f64,
    last: f64,
    days: f64,
    wake: f64,
    sleep: f64,
) -> f64 {
    let overlap = |midnight: f64| {
        (end.min(midnight + sleep * HOUR) - start.max(midnight + wake * HOUR)).max(0.)
    };
    if days == 0. {
        return overlap(first);
    }
    overlap(first) + overlap(last) + (days - 1.).max(0.) * (sleep - wake) * HOUR
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gaps_and_duplicate_times() {
        let mut day = Day::default();
        for at in [0., 0., 29., 59., 90.] {
            day.visit(at, 30.);
        }
        assert_eq!(day.sessions, 3);
    }
    #[test]
    fn shared_limits_keep_zero_point_evidence() {
        let mut day = Day::default();
        for b in 0..3 {
            assert_eq!(day.deduct(b, 31., 30.), 30.);
        }
        assert_eq!(day.deduct(2, 5., 30.), 0.);
        assert_eq!(day.deduct(3, 25., 30.), 10.);
        assert_eq!(day.deduct(3, 2., 30.), 0.);
        assert_eq!(day.total, 100.);
    }
    #[test]
    fn calendar_boundaries() {
        assert_eq!(
            wait_ms(22. * HOUR, 57. * HOUR, 0., 48. * HOUR, 2., 8., 23.),
            17. * HOUR
        );
        assert_eq!(wait_ms(0., 7. * HOUR, 0., 0., 0., 8., 23.), 0.);
    }
}
