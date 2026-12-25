//! Trial eligibility and evidence precedence. The host retains identity,
//! receipt transactions, model provenance and all task and result text.
const TARGET: f64 = 5.;
#[no_mangle]
pub extern "C" fn same_benchmark(
    passed: bool,
    runtime: bool,
    different: bool,
    preset: bool,
) -> bool {
    passed && runtime && different && preset
}
#[no_mangle]
pub extern "C" fn route(previous: bool, probation: bool, pending: bool, passed: f64) -> bool {
    !previous && !(probation && (pending || passed >= TARGET))
}
#[no_mangle]
pub extern "C" fn promote(probation: bool, passed: f64) -> bool {
    probation && passed == TARGET
}

// Positive codes name host messages. A failed verdict has a negative code.
// 0 waits for evidence, 100 asks the host for independent acceptance records.
#[no_mangle]
pub extern "C" fn preflight(
    canceled: bool,
    changed: bool,
    reopened: bool,
    missing: bool,
    age: f64,
    human: bool,
    mismatch: bool,
    failed: bool,
) -> i32 {
    if canceled {
        1
    } else if changed {
        2
    } else if reopened {
        -3
    } else if missing {
        if age > 120_000. {
            4
        } else {
            0
        }
    } else if human {
        5
    } else if mismatch {
        6
    } else if failed {
        7
    } else {
        100
    }
}
#[no_mangle]
pub extern "C" fn evidence(accepted: bool, rejected: bool, passed: bool, independent: bool) -> i32 {
    if rejected {
        -9
    } else {
        (accepted || passed && independent) as i32
    }
}
#[no_mangle]
pub extern "C" fn resolve(
    done: bool,
    accepted: bool,
    reached_end: bool,
    closed: bool,
    unfinished: bool,
    pending: bool,
) -> i32 {
    if !done {
        0
    } else if accepted && reached_end && !closed && !unfinished && !pending {
        10
    } else {
        11
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn promotion_and_assignment() {
        assert!(route(false, true, false, 4.));
        assert!(!route(false, true, true, 0.));
        assert!(!route(false, true, false, 5.));
        assert!(route(false, false, false, 5.));
        assert!(!route(true, false, false, 0.));
        assert!(promote(true, 5.));
        assert!(!promote(true, 6.));
        assert!(!promote(false, 5.));
    }
    #[test]
    fn precedence() {
        assert_eq!(
            preflight(false, false, true, true, 999999., true, true, true),
            -3
        );
        assert_eq!(
            preflight(false, false, false, true, 120000., false, false, false),
            0
        );
        assert_eq!(
            preflight(false, false, false, true, 120001., false, false, false),
            4
        );
        assert_eq!(
            preflight(false, false, false, false, 0., true, true, true),
            5
        );
        assert_eq!(evidence(true, true, false, false), -9);
        assert_eq!(evidence(false, false, true, false), 0);
    }
    #[test]
    fn natural_completion_only() {
        for bits in 0..64 {
            let b = |i| bits & (1 << i) != 0;
            assert_eq!(
                resolve(b(0), b(1), b(2), b(3), b(4), b(5)),
                if !b(0) {
                    0
                } else if bits == 7 {
                    10
                } else {
                    11
                }
            );
        }
    }
}
