//! Per-report numeric state. The host retains local calendar semantics and
//! never passes message content, response bodies or task identifiers to Wasm.
use super::{HOUR, SLICE};
use std::cell::RefCell;
#[derive(Default)]
struct Day {
    previous: Option<f64>,
    actions: Vec<f64>,
    cursor: usize,
    timeline: Option<Vec<f64>>,
    attention: f64,
    gap: f64,
    end: f64,
    sessions: u32,
    used: [f64; 4],
    total: f64,
}

impl Day {
    // Action sources are unordered. Retain only timestamps, then drain them
    // alongside the ordered presence cursor. Only the timeline API asks for
    // a copy of the merged times.
    fn start(&mut self, gap: f64, end: f64, collect: bool) {
        self.gap = gap;
        self.end = end;
        self.timeline = collect.then(Vec::new);
        self.actions.sort_unstable_by(f64::total_cmp);
    }

    fn visit(&mut self, at: f64) {
        if let Some(prev) = self.previous {
            self.attention += ((prev + SLICE).min(at).min(self.end) - prev).max(0.);
        }
        if self.previous.is_none_or(|prev| at - prev >= self.gap) {
            self.sessions += 1;
        }
        if let Some(times) = &mut self.timeline {
            times.push(at);
        }
        self.previous = Some(at);
    }

    fn drain_to(&mut self, until: f64) {
        while let Some(&at) = self.actions.get(self.cursor) {
            if at > until {
                break;
            }
            self.visit(at);
            self.cursor += 1;
        }
    }

    fn presence(&mut self, at: f64) {
        self.drain_to(at);
        self.visit(at);
    }

    fn finish(&mut self) -> f64 {
        self.drain_to(f64::INFINITY);
        self.actions = Vec::new();
        if let Some(at) = self.previous {
            self.attention += ((at + SLICE).min(self.end) - at).max(0.);
        }
        self.attention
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
pub extern "C" fn day_action(at: f64) {
    DAY.with_borrow_mut(|day| day.actions.push(at));
}
#[no_mangle]
pub extern "C" fn day_start(gap: f64, end: f64, collect: bool) {
    DAY.with_borrow_mut(|day| day.start(gap, end, collect));
}
#[no_mangle]
pub extern "C" fn day_presence(at: f64) {
    DAY.with_borrow_mut(|day| day.presence(at));
}
#[no_mangle]
pub extern "C" fn day_finish() -> f64 {
    DAY.with_borrow_mut(Day::finish)
}
#[no_mangle]
pub extern "C" fn day_times() -> *const f64 {
    DAY.with_borrow(|day| day.timeline.as_ref().unwrap().as_ptr())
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
        day.start(30., 100., false);
        for at in [0., 0., 29., 59., 90.] {
            day.visit(at);
        }
        assert_eq!(day.sessions, 3);
    }
    #[test]
    fn merge_and_clip_match_the_timeline() {
        for mask in 0..256 {
            let times = [0., 1., 1., 10., 11., SLICE + 20., SLICE + 200., 3. * SLICE];
            let end = 3. * SLICE + 1.;
            let mut day = Day::default();
            for (i, &at) in times.iter().enumerate().rev() {
                if (1 << i) & mask != 0 {
                    day.actions.push(at);
                }
            }
            day.start(10., end, true);
            for (i, &at) in times.iter().enumerate() {
                if (1 << i) & mask == 0 {
                    day.presence(at);
                }
            }
            assert_eq!(day.finish(), super::super::attention(&times, end));
            assert_eq!(day.sessions, 4);
            assert_eq!(day.timeline.unwrap(), times);
            assert_eq!(day.actions.capacity(), 0);
        }
    }
    #[test]
    fn empty_day_has_no_events() {
        let mut day = Day::default();
        day.start(10., 100., false);
        assert_eq!(day.finish(), 0.);
        assert!(day.timeline.is_none());
        assert_eq!(day.sessions, 0);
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
