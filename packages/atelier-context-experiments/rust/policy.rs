//! Stratified experiment comparison. Keep only pooled means and variance,
//! no host data, strings, or database handles cross the Wasm boundary.
mod rates;
mod requests;
use std::cell::Cell;
const ERRORS: f64 = 2.;
const EVENTS: f64 = 20.;
const RELATIVE: f64 = 0.3;
const RUNS: f64 = 20.;
const SHARE: f64 = 0.9;
const WATCH_DAYS: f64 = 30.;
const DAY: f64 = 86_400_000.;

#[no_mangle]
pub extern "C" fn watch_days() -> f64 {
    WATCH_DAYS
}

/// A restarted guardrail sample does not restart the original watch deadline.
#[no_mangle]
pub extern "C" fn watch_expired(kept: f64, now: f64) -> bool {
    now - kept >= WATCH_DAYS * DAY
}

/// Scope overlap belongs to the host. Only starts and reverts strictly
/// before this experiment are eligible as boundaries. NaN represents null.
#[no_mangle]
pub extern "C" fn last_change(at: f64, mut last: f64, started: f64, reverted: f64) -> f64 {
    for change in [started, reverted] {
        if change < at && (last.is_nan() || change > last) {
            last = change;
        }
    }
    last
}

#[test]
fn watch_deadline_and_overlapping_changes() {
    let end = 30. * DAY;
    assert!(!watch_expired(1., end));
    assert!(watch_expired(0., end));
    assert!(last_change(100., f64::NAN, 100., 110.).is_nan());
    assert_eq!(last_change(100., f64::NAN, 0., f64::NAN), 0.);
    assert_eq!(last_change(100., 50., 30., 70.), 70.);
    assert_eq!(last_change(100., 70., 50., 100.), 70.);
}

#[no_mangle]
pub extern "C" fn standard_errors() -> f64 {
    ERRORS
}
#[no_mangle]
pub extern "C" fn min_events() -> f64 {
    EVENTS
}
#[no_mangle]
pub extern "C" fn min_runs() -> f64 {
    RUNS
}
#[no_mangle]
pub extern "C" fn ready_share() -> f64 {
    SHARE
}
#[no_mangle]
pub extern "C" fn sd(n: f64, sum: f64, squares: f64) -> f64 {
    if n <= 1. {
        return 0.;
    }
    let mean = sum / n;
    let variance = (squares - n * mean * mean) / (n - 1.);
    if variance < 0. {
        0.
    } else {
        variance.sqrt()
    }
}
// At most min_runs raw values are used for an extended baseline. Accumulate
// in query order to match the original floating-point sums exactly.
thread_local! {static BASELINE:Cell<[f64;2]>=const{Cell::new([0.;2])};}
#[no_mangle]
pub extern "C" fn baseline_sample(first: bool, value: f64) {
    let [sum, squares] = if first { [0.; 2] } else { BASELINE.get() };
    BASELINE.set([sum + value, squares + value * value]);
}
#[no_mangle]
pub extern "C" fn baseline_sum(squares: bool) -> f64 {
    BASELINE.get()[squares as usize]
}
#[test]
fn baseline_restarts_for_each_group() {
    for v in [2., 3., 4.] {
        baseline_sample(v == 2., v);
    }
    assert_eq!(baseline_sum(false), 9.);
    assert_eq!(baseline_sum(true), 29.);
    baseline_sample(true, 1.);
    assert_eq!(baseline_sum(true), 1.);
}
#[derive(Default, Clone, Copy)]
struct Comparison {
    base: f64,
    treated: f64,
    variance: f64,
    total: f64,
    eligible: f64,
    ready: f64,
    contaminated: bool,
}
impl Comparison {
    fn include(&mut self, before: f64, after: f64, contaminated: bool) -> u32 {
        let status = rates::volume(before, after);
        if status > 0 {
            self.eligible += after;
        }
        if status == 2 {
            self.ready += after;
            self.total += before + after;
            self.contaminated |= contaminated;
        }
        status
    }
    fn add(&mut self, b: [f64; 3], a: [f64; 3]) {
        let weight = (b[0] + a[0]) / self.total;
        self.base += weight * if b[0] == 0. { 0. } else { b[1] / b[0] };
        self.treated += weight * if a[0] == 0. { 0. } else { a[1] / a[0] };
        let s1 = sd(b[0], b[1], b[2]);
        let s2 = sd(a[0], a[1], a[2]);
        self.variance += weight * weight * (s1 * s1 / b[0] + s2 * s2 / a[0]);
    }
    fn decision(self, down: bool, minimum: f64) -> i32 {
        let diff = self.treated - self.base;
        if !(self.base != 0.
            && diff != 0.
            && diff.abs() >= ERRORS * self.variance.sqrt()
            && (diff / self.base).abs() >= minimum)
        {
            return 0;
        }
        if (diff < 0.) == down {
            1
        } else {
            -1
        }
    }
}
thread_local! {static VALUE:Cell<Comparison>=Cell::new(Comparison::default());}
#[no_mangle]
pub extern "C" fn reset() {
    VALUE.with(|x| x.set(Comparison::default()))
}
#[no_mangle]
pub extern "C" fn include(before: f64, after: f64, extended: bool) -> u32 {
    VALUE.with(|x| {
        let mut v = x.get();
        let status = v.include(before, after, extended);
        x.set(v);
        status
    })
}
#[no_mangle]
pub extern "C" fn share() -> f64 {
    let v = VALUE.get();
    v.ready / v.eligible
}
#[no_mangle]
pub extern "C" fn complete() -> bool {
    let v = VALUE.get();
    rates::settled(v.ready, v.eligible)
}
#[no_mangle]
pub extern "C" fn extended() -> bool {
    VALUE.get().contaminated
}
#[no_mangle]
pub extern "C" fn change() -> f64 {
    let v = VALUE.get();
    if v.base == 0. {
        f64::NAN
    } else {
        (v.treated - v.base) / v.base
    }
}
#[no_mangle]
pub extern "C" fn add(n: f64, s: f64, q: f64, m: f64, t: f64, r: f64) {
    VALUE.with(|x| {
        let mut v = x.get();
        v.add([n, s, q], [m, t, r]);
        x.set(v)
    })
}
#[no_mangle]
pub extern "C" fn before() -> f64 {
    VALUE.with(|x| x.get().base)
}
#[no_mangle]
pub extern "C" fn after() -> f64 {
    VALUE.with(|x| x.get().treated)
}
#[no_mangle]
pub extern "C" fn error() -> f64 {
    VALUE.with(|x| x.get().variance.sqrt())
}
#[no_mangle]
pub extern "C" fn decision(down: i32, minimum: f64) -> i32 {
    VALUE.with(|x| x.get().decision(down != 0, minimum))
}
/// 0 insufficient, 1 sufficient, 2 sufficient and regressed.
fn judge(n: f64, d: f64, m: f64, e: f64) -> i32 {
    if !(d > 0. && e > 0. && n + d >= EVENTS && m + e >= EVENTS) {
        return 0;
    }
    let first = n / d;
    let last = m / e;
    let se = (n / (d * d) + m / (e * e)).sqrt();
    if last > first
        && (first == 0. || (last - first) / first >= RELATIVE)
        && last - first >= ERRORS * se
    {
        2
    } else {
        1
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rate_limits() {
        assert_eq!(judge(10., 100., 25., 100.), 2);
        assert_eq!(judge(20., 100., 10., 100.), 1);
        assert_eq!(judge(0., 50., 8., 50.), 2);
        assert_eq!(judge(0., 19., 20., 20.), 0);
        assert_eq!(judge(0., 20., 3., 20.), 1);
        assert_eq!(judge(0., 20., 5., 20.), 2);
    }
    #[test]
    fn pooled() {
        reset();
        assert!(share().is_nan());
        assert_eq!(include(19., 100., true), 0);
        assert_eq!(include(20., 4., true), 1);
        assert!(!extended());
        assert_eq!(include(20., 20., false), 2);
        assert!(!complete());
        assert_eq!(include(20., 20., true), 2);
        assert!(extended());
        assert!(complete());
        assert_eq!(share(), 40. / 44.);
        add(20., 200., 2000., 20., 100., 500.);
        add(20., 600., 18000., 20., 500., 12500.);
        assert_eq!(before(), 20.);
        assert_eq!(after(), 15.);
        assert_eq!(change(), -0.25);
        assert_eq!(decision(1, 0.25), 1);
        assert_eq!(decision(0, 0.25), -1);
        assert_eq!(decision(1, 0.26), 0);
        reset();
        assert_eq!(before(), 0.);
    }
    #[test]
    fn mix_shift_and_real_drop() {
        let mut v = Comparison::default();
        v.include(80., 20., false);
        v.include(20., 80., false);
        let moments = |n: f64, mean: f64| [n, n * mean, n * (mean * mean + 1_000_000.)];
        v.add(moments(80., 30000.), moments(20., 30000.));
        v.add(moments(20., 18000.), moments(80., 18000.));
        assert_eq!(v.base, v.treated);
        assert_eq!(v.decision(true, 0.05), 0);
        let mut d = Comparison::default();
        d.include(80., 60., false);
        d.include(20., 60., false);
        d.add(moments(80., 30000.), moments(60., 20000.));
        d.add(moments(20., 18000.), moments(60., 17000.));
        assert_eq!(d.decision(true, 0.05), 1);
        assert!(d.treated / d.base < 0.8)
    }
    #[test]
    fn sample_sd() {
        assert_eq!(sd(3., 6., 14.), 1.);
        assert_eq!(sd(1., 3., 9.), 0.);
        assert_eq!(sd(2., 8., 31.999999), 0.);
    }
}
