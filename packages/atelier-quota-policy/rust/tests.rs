use super::*;

struct Samples {
    points: Vec<(f64, f64)>,
    reset: Option<f64>,
    prefixes: Vec<usize>,
}
impl History for Samples {
    fn at(&self, i: usize) -> f64 {
        self.points[i].0 * HOUR
    }
    fn used(&self, i: usize) -> f64 {
        self.points[i].1
    }
    fn reset(&self, _: usize) -> Option<f64> {
        self.reset
    }
    fn prepare_gains(&mut self, n: usize) {
        self.prefixes.push(n);
    }
    fn step(&self, i: usize) -> (f64, f64) {
        (self.used(i) - self.used(i - 1), self.at(i) - self.at(i - 1))
    }
}
fn samples() -> Samples {
    Samples {
        points: vec![(0., 0.), (1., 3.), (2., 6.), (3., 9.)],
        reset: Some(93. * HOUR),
        prefixes: vec![],
    }
}

#[test]
fn prior_tick_must_also_have_coverage() {
    let mut h = samples();
    assert!(matches!(
        evaluate(&mut h, 3, 95., false, None),
        Some(Verdict::Measured(false, _))
    ));
    assert!(matches!(
        evaluate(&mut h, 4, 95., false, None),
        Some(Verdict::Measured(true, _))
    ));
    assert_eq!(h.prefixes, [3, 2, 4, 3]);
}

#[test]
fn exclusive_window_keeps_full_history_for_gains() {
    let mut h = samples();
    h.points[0].1 = 2.;
    let r = reading(&mut h, 4, 99.).unwrap();
    assert_eq!(
        (r.coverage, r.recent, r.sustainable, r.ratio),
        (2. * HOUR, 3., 1., 3.)
    );
    assert_eq!(h.prefixes, [4]);
}

#[test]
fn latch_holds_at_clear_boundary() {
    let mut h = samples();
    h.reset = Some(48. * HOUR);
    assert!(matches!(
        evaluate(&mut h, 4, 99., true, None),
        Some(Verdict::Measured(true, _))
    ));
    h.reset = Some(48. * HOUR - 1.);
    assert!(matches!(
        evaluate(&mut h, 4, 99., true, None),
        Some(Verdict::Measured(false, _))
    ));
}

#[test]
fn unknowns_do_not_clear_an_alarm_but_cap_does() {
    let mut h = samples();
    assert_eq!(evaluate(&mut h, 0, 99., true, None), None);
    assert_eq!(evaluate(&mut h, 2, 99., true, None), None);
    assert_eq!(evaluate(&mut h, 4, 99., false, Some(3. * HOUR + 1.)), None);
    h.reset = Some(3. * HOUR);
    assert_eq!(evaluate(&mut h, 4, 99., true, None), None);
    h.reset = None;
    assert_eq!(evaluate(&mut h, 4, 99., true, None), None);
    assert_eq!(evaluate(&mut h, 4, 9., true, None), Some(Verdict::OverCap));
}

#[test]
fn shared_endpoints_and_empty_hours() {
    let mut peaks = Vec::new();
    hourly_peaks(
        0.,
        [(0., 7), (HOUR, -7), (2. * HOUR, 4), (WINDOW, 9)].into_iter(),
        |_, peak| peaks.push(peak),
    );
    assert_eq!(peaks, [7, 0, 4]);
}

#[test]
fn sweep_matches_sampling_each_start() {
    use std::collections::BTreeMap;
    let mut seed = 41_u32;
    let mut position = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        ((seed >> 16) % 20) as i32 - 3
    };
    for _ in 0..1000 {
        let mut events = BTreeMap::new();
        let mut runs = Vec::new();
        for _ in 0..40 {
            let start = position().max(0);
            let end = position();
            if end > start {
                runs.push((start, end));
                *events.entry(start).or_default() += 1;
                *events.entry(end).or_default() -= 1;
            }
        }
        let mut samples = Vec::new();
        hourly_peaks(
            0.,
            events
                .into_iter()
                .map(|(t, delta)| (t as f64 * HOUR / 4., delta)),
            |_, peak| samples.push(peak),
        );
        for hour in 0..3 {
            let expected = (hour * 4..hour * 4 + 4)
                .map(|t| {
                    runs.iter()
                        .filter(|&&(start, end)| start <= t && t < end)
                        .count()
                })
                .max()
                .unwrap();
            assert_eq!(samples[hour as usize], expected as i32);
        }
    }
}

#[test]
fn independent_alarm_windows() {
    assert_eq!(auto_starts_at(5.0*HOUR), HOUR);
    assert_eq!(changes_since(25.0*HOUR), HOUR);
    assert_eq!(auto_starts_at(0.), -4.0*HOUR);
}
