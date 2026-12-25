//! Stratified experiment comparison. Keep only pooled means and variance,
//! no host data, strings, or database handles cross the Wasm boundary.
mod rates;
use std::cell::Cell;
const ERRORS: f64 = 2.;
const EVENTS: f64 = 20.;
const RELATIVE: f64 = 0.3;
const RUNS: f64 = 20.;
const SHARE: f64 = 0.9;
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
#[derive(Default, Clone, Copy)]
struct Comparison {
    base: f64,
    treated: f64,
    variance: f64,
}
impl Comparison {
    fn add(&mut self, total: f64, b: [f64; 3], a: [f64; 3]) {
        let weight = (b[0] + a[0]) / total;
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
pub extern "C" fn add(total: f64, n: f64, s: f64, q: f64, m: f64, t: f64, r: f64) {
    VALUE.with(|x| {
        let mut v = x.get();
        v.add(total, [n, s, q], [m, t, r]);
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
#[no_mangle]
pub extern "C" fn judge(n: f64, d: f64, m: f64, e: f64) -> i32 {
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
        assert_eq!(judge(0., 19., 20., 20.), 0);
        assert_eq!(judge(0., 20., 3., 20.), 1);
        assert_eq!(judge(0., 20., 5., 20.), 2);
    }
    #[test]
    fn pooled() {
        reset();
        add(80., 20., 200., 2000., 20., 100., 500.);
        add(80., 20., 600., 18000., 20., 500., 12500.);
        assert_eq!(before(), 20.);
        assert_eq!(after(), 15.);
        assert_eq!(decision(1, 0.25), 1);
        assert_eq!(decision(0, 0.25), -1);
        assert_eq!(decision(1, 0.26), 0);
        reset();
        assert_eq!(before(), 0.);
    }
    #[test]
    fn sample_sd() {
        assert_eq!(sd(3., 6., 14.), 1.);
        assert_eq!(sd(1., 3., 9.), 0.);
        assert_eq!(sd(2., 8., 31.999999), 0.);
    }
}
