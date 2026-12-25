//! Translation admission and retry rules. Host owns timers, model calls and storage.
mod jobs;
mod reply;
use std::cell::Cell;
const POLL: u32 = 60_000;
const WAKE: u32 = 1_500;
const CAP: f64 = 21_600_000.;
#[derive(Clone, Copy, Default)]
struct State {
    stopped: bool,
    running: bool,
    queued: bool,
}
impl State {
    fn wake(&mut self) -> u32 {
        if self.stopped || self.queued {
            return 0;
        }
        self.queued = true;
        WAKE
    }
    fn begin(&mut self, from_wake: bool) -> bool {
        if from_wake {
            self.queued = false
        }
        if self.stopped || self.running {
            return false;
        }
        self.running = true;
        true
    }
}
thread_local! {static STATE:Cell<State>=Cell::new(State::default());}
fn update<T>(f: impl FnOnce(&mut State) -> T) -> T {
    STATE.with(|s| {
        let mut v = s.get();
        let ret = f(&mut v);
        s.set(v);
        ret
    })
}
#[no_mangle]
pub extern "C" fn stop() {
    update(|v| v.stopped = true)
}
#[no_mangle]
pub extern "C" fn finish() {
    update(|v| v.running = false)
}
#[no_mangle]
pub extern "C" fn wake() -> u32 {
    update(State::wake)
}
#[no_mangle]
pub extern "C" fn begin(from_wake: i32) -> i32 {
    update(|v| v.begin(from_wake != 0) as i32)
}
#[no_mangle]
pub extern "C" fn poll() -> u32 {
    update(|v| if v.stopped { 0 } else { POLL })
}
#[no_mangle]
pub extern "C" fn batch() -> u32 {
    40
}
#[no_mangle]
pub extern "C" fn daily() -> u32 {
    60
}
#[no_mangle]
pub extern "C" fn locales() -> u32 {
    3
}
#[no_mangle]
pub extern "C" fn recent() -> f64 {
    86_400_000.
}
#[no_mangle]
pub extern "C" fn cap() -> f64 {
    CAP
}
#[no_mangle]
pub extern "C" fn attempts(error: i32, previous: f64, blocked: i32) -> f64 {
    if error == 0 {
        0.
    } else if previous.is_nan() {
        1.
    } else if blocked != 0 {
        previous
    } else {
        previous + 1.
    }
}
#[no_mangle]
pub extern "C" fn retry(attempts: f64, failed: f64, asked: f64, now: f64) -> i32 {
    if attempts.is_nan() {
        return 0;
    }
    let wait = (POLL as f64 * (2f64).powf((attempts - 1.).max(0.))).min(CAP);
    (now - failed >= wait && asked > failed) as i32
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn queue() {
        let mut v = State::default();
        assert_eq!(v.wake(), 1500);
        assert_eq!(v.wake(), 0);
        assert!(v.begin(true));
        assert_eq!(v.wake(), 1500);
        assert!(!v.begin(true));
        assert_eq!(v.wake(), 1500);
        v.stopped = true;
        v.running = false;
        assert!(!v.begin(false));
        assert_eq!(v.wake(), 0);
    }
    #[test]
    fn delay() {
        assert_eq!(retry(2., 0., 1., 119999.), 0);
        assert_eq!(retry(2., 0., 1., 120000.), 1);
        assert_eq!(retry(100., 0., 1., CAP), 1);
        assert_eq!(retry(5., 0., 0., CAP), 0);
        assert_eq!(retry(1., f64::NAN, 1., CAP), 0);
    }
    #[test]
    fn errors() {
        assert_eq!(attempts(0, 5., 1), 0.);
        assert_eq!(attempts(1, 5., 1), 5.);
        assert_eq!(attempts(1, 5., 0), 6.);
        assert_eq!(attempts(1, f64::NAN, 1), 1.);
    }
}
