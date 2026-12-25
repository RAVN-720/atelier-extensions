//! Only counters cross the boundary. Directory identity, private JSON,
//! redaction and the atomic cursor commit stay on the host.
const CHUNK: usize = 1024 * 1024;
const BUDGET: usize = 8;
const SKIP: i32 = 0;
const PENDING: i32 = -1;
const CHECK_SCOPE: i32 = -2;
const INVALID: i32 = -3;

// Scope upgrades and reads each spend one unit. A failed upgrade cannot
// block a read forever. The host asks again with upgrade=false in that pass.
#[no_mangle]
pub extern "C" fn read_plan(used: usize, upgrade: bool, at_end: bool, remaining: f64) -> i32 {
    if !upgrade && at_end {
        return SKIP;
    }
    if used >= BUDGET {
        return PENDING;
    }
    if upgrade {
        return CHECK_SCOPE;
    }
    if !remaining.is_finite() || remaining < 0. {
        return INVALID;
    }
    remaining.min(CHUNK as f64) as i32
}

#[no_mangle]
pub extern "C" fn oversize_line(consumed: usize, read: usize) -> bool {
    consumed == 0 && read == CHUNK
}

#[no_mangle]
pub extern "C" fn native_bound(index: usize) -> usize {
    [64 * 1024, 30][index]
}

#[test]
fn stale_scope_and_read_budgets() {
    assert_eq!(read_plan(7, true, true, 0.), CHECK_SCOPE);
    assert_eq!(read_plan(8, false, true, 0.), SKIP);
    assert_eq!(read_plan(8, true, true, 0.), PENDING);
    assert_eq!(read_plan(8, false, false, 7.), PENDING);
    assert_eq!(read_plan(0, false, false, 7.), 7);
    assert_eq!(read_plan(0, false, false, 1e9), CHUNK as i32);
    assert_eq!(read_plan(1, false, false, f64::NAN), INVALID);
}

#[test]
fn partial_utf8_is_not_an_oversize_line() {
    assert!(!oversize_line(0, CHUNK - 1));
    assert!(!oversize_line(40, CHUNK));
    assert!(oversize_line(0, CHUNK));
}
