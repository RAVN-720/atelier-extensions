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

const ATTEMPT: f64 = 10. * MINUTE;
const DAY: f64 = 24. * 60. * MINUTE;
const CORPUS: f64 = 10. * MINUTE;
#[no_mangle]
pub extern "C" fn service_limit(slot: usize) -> f64 {
    [
        MINUTE,
        1500.,
        MINUTE,
        10. * MINUTE,
        4.,
        CORPUS,
        20.,
        5.,
        6.,
        6.,
        ATTEMPT,
        DAY,
        BACKOFF,
        2.,
        BACKOFF,
    ][slot]
}
#[no_mangle]
pub extern "C" fn reload_corpus(age: f64) -> bool {
    age >= CORPUS
}

#[no_mangle]
pub extern "C" fn workflow_wait(lane: bool, remaining: f64, attempts: f64) -> f64 {
    if lane {
        return if remaining < MINUTE {
            MINUTE
        } else {
            remaining
        };
    }
    if attempts.is_nan() {
        return f64::NAN;
    }
    if attempts >= 9. {
        return DAY;
    }
    (ATTEMPT * 2f64.powf(attempts - 1.)).min(DAY)
}

#[test]
fn service_boundaries() {
    assert!(!reload_corpus(CORPUS - 1.));
    assert!(reload_corpus(CORPUS));
    assert_eq!(workflow_wait(true, 0., 42.), MINUTE);
    assert_eq!(workflow_wait(true, 123456., 0.), 123456.);
    assert!(workflow_wait(true, f64::NAN, 0.).is_nan());
    assert_eq!(workflow_wait(false, 0., 1.), ATTEMPT);
    assert_eq!(workflow_wait(false, 0., 8.), 128. * ATTEMPT);
    assert_eq!(workflow_wait(false, 0., 9.), DAY);
    assert_eq!(workflow_wait(false, 0., 4096.), DAY);
}
