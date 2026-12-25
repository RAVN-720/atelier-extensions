//! Time decisions stay independent of timer handles, user data and storage.
//! Keep the inclusive debounce and strict retry boundaries distinct.
const MINUTE: f64 = 60_000.;
const DEBOUNCE: f64 = 30. * MINUTE;
const BACKOFF: f64 = 30. * MINUTE;
const DAILY: f64 = 8. * 60.;
#[no_mangle]
pub extern "C" fn schedule_limit(index: usize) -> f64 {
    [DEBOUNCE, BACKOFF, DAILY][index]
}

#[no_mangle]
pub extern "C" fn due_trigger(now: f64, at: f64) -> bool {
    now - at >= DEBOUNCE
}
#[no_mangle]
pub extern "C" fn daily_slot(minute: f64) -> bool {
    minute >= DAILY
}
#[no_mangle]
pub extern "C" fn retry_blocked(now: f64, failed: f64) -> bool {
    now - failed < BACKOFF
}
#[no_mangle]
pub extern "C" fn reuse_run(now: f64, end: f64) -> bool {
    now - end < MINUTE
}
#[no_mangle]
pub extern "C" fn workflow_retry(now: f64, queued: bool, done: bool) -> f64 {
    if queued && !done {
        now + 10. * MINUTE
    } else {
        0.
    }
}

#[test]
fn score_and_retry_boundaries() {
    assert!(!due_trigger(100. + DEBOUNCE - 1., 100.));
    assert!(due_trigger(100. + DEBOUNCE, 100.));
    assert!(retry_blocked(BACKOFF - 1., 0.));
    assert!(!retry_blocked(BACKOFF, 0.));
    assert!(!reuse_run(60000., 0.));
    assert!(reuse_run(0., 1.));
    assert!(!daily_slot(479.));
    assert!(daily_slot(480.));
    assert!(!due_trigger(1., f64::NAN));
    assert!(!retry_blocked(1., f64::NAN));
    assert_eq!(workflow_retry(9., false, false), 0.);
    assert_eq!(workflow_retry(9., true, true), 0.);
    assert_eq!(workflow_retry(9., true, false), 600009.);
}
