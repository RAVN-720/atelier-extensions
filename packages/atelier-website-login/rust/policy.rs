//! Secret-free state transitions. Only readiness can authorize one submission.
//! The final non-ready inspection still waits before reporting its outcome.
const READY: u32 = 1;
const SIGNED_IN: u32 = 2;
const WRONG_ORIGIN: u32 = 3;
const LIMIT: u32 = 30;
const POLL: i32 = 0;
const SUBMIT: i32 = -1;
const DONE: i32 = -2;
const ORIGIN_ERROR: i32 = -3;
const TIMEOUT: i32 = -4;

#[no_mangle]
pub extern "C" fn step(inspections: u32, state: u32, waited: bool) -> i32 {
    match (state, waited) {
        (READY, false) => SUBMIT,
        (_, false) => 200,
        (_, true) if inspections < LIMIT => POLL,
        (SIGNED_IN, _) => DONE,
        (WRONG_ORIGIN, _) => ORIGIN_ERROR,
        _ => TIMEOUT,
    }
}

#[test]
fn only_ready_submits_and_late_redirects_are_observed() {
    for attempt in 1..=LIMIT {
        assert_eq!(step(attempt, READY, false), SUBMIT);
        for state in [SIGNED_IN, WRONG_ORIGIN, 0, u32::MAX] {
            assert_eq!(step(attempt, state, false), 200);
            if attempt < LIMIT {
                assert_eq!(step(attempt, state, true), POLL);
            }
        }
    }
    assert_eq!(step(LIMIT, SIGNED_IN, true), DONE);
    assert_eq!(step(LIMIT, WRONG_ORIGIN, true), ORIGIN_ERROR);
    assert_eq!(step(LIMIT, 0, true), TIMEOUT);
}
