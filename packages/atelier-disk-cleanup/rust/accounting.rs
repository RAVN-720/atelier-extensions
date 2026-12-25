//! Pure disk-pressure and recovery policy. Only the host can read files,
//! checkpoint a task, or start a cleanup.
#![no_std]

const MAX_SAFE: f64 = 9007199254740991.;
#[no_mangle]
pub extern "C" fn threshold() -> f64 {
    90.
}
#[no_mangle]
pub extern "C" fn cooldown() -> f64 {
    6. * 3_600_000.
}
#[no_mangle]
pub extern "C" fn escalation() -> f64 {
    3.
}
#[no_mangle]
pub extern "C" fn meaningful(total: f64) -> f64 {
    if total.is_nan() {
        return total;
    }
    (total * 0.01).max(2147483648.)
}
#[no_mangle]
pub extern "C" fn total(blocks: f64, available: f64, size: f64) -> f64 {
    let bytes = blocks * size;
    if blocks > 0.
        && size > 0.
        && available >= 0.
        && available <= blocks
        && bytes <= MAX_SAFE
        && bytes == (bytes as u64) as f64
    {
        bytes
    } else {
        f64::NAN
    }
}
#[no_mangle]
pub extern "C" fn usage(blocks: f64, available: f64) -> f64 {
    (blocks - available) / blocks * 100.
}
#[no_mangle]
pub extern "C" fn below(usage: f64, available: f64, has_line: bool, line: f64) -> bool {
    if has_line {
        available >= line
    } else {
        usage < threshold()
    }
}
#[no_mangle]
pub extern "C" fn pressure(usage: f64, available: f64, has_line: bool, line: f64) -> bool {
    if has_line {
        available < line
    } else {
        usage >= threshold()
    }
}
#[no_mangle]
pub extern "C" fn reopen(
    continuous: bool,
    freed: bool,
    elapsed: f64,
    notice_elapsed: f64,
    previous: f64,
    current: f64,
) -> bool {
    if !continuous {
        elapsed >= cooldown()
    } else {
        freed || (current >= previous + escalation() && notice_elapsed >= cooldown())
    }
}
#[no_mangle]
pub extern "C" fn recovered(
    worktrees: bool,
    disk_check: bool,
    start: f64,
    end: f64,
    at: f64,
    bytes: f64,
) -> f64 {
    if worktrees
        && disk_check
        && at >= start
        && at <= end
        && bytes > 0.
        && bytes <= MAX_SAFE
        && bytes == (bytes as u64) as f64
    {
        bytes
    } else {
        0.
    }
}
// A CLI may have both recorded history and returned a summary. Count
// only one of them and never deduct more than the measured free-space gain.
#[no_mangle]
pub extern "C" fn deduction(
    before: f64,
    after: f64,
    worktrees: f64,
    other: f64,
    history: f64,
) -> f64 {
    if [before, after, worktrees, other, history]
        .iter()
        .any(|v| v.is_nan())
    {
        return f64::NAN;
    }
    (other + history.max(worktrees)).min((after - before).max(0.))
}
#[cfg(all(target_arch = "wasm32", not(test)))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capacity() {
        assert_eq!(total(100., 10., 4096.), 409600.);
        assert_eq!(usage(100., 10.), 90.);
        assert!(total(100., 101., 4096.).is_nan());
        assert!(total(1., 0., 0.2).is_nan());
        assert!(total(MAX_SAFE, 0., 2.).is_nan());
        assert!(pressure(90., 10., false, 0.));
        assert!(below(90., 10., true, 10.));
        assert!(!pressure(90., 10., true, 10.));
    }
    #[test]
    fn cooldown_boundary() {
        assert!(reopen(true, true, 0., 0., 90., 90.));
        assert!(!reopen(false, true, cooldown() - 1., 0., 90., 94.));
        assert!(reopen(false, false, cooldown(), 0., 90., 90.));
        assert!(!reopen(true, false, cooldown(), cooldown() - 1., 90., 93.));
        assert!(reopen(true, false, cooldown(), cooldown(), 90., 93.));
        assert!(!reopen(true, false, cooldown(), cooldown(), 90., 92.99));
    }
    #[test]
    fn recovery_window_and_exact_bytes() {
        for at in [5., 10.] {
            assert_eq!(recovered(true, true, 5., 10., at, 2.), 2.);
        }
        for at in [4., 11., f64::NAN] {
            assert_eq!(recovered(true, true, 5., 10., at, 2.), 0.);
        }
        for bytes in [0., -1., 1.5, MAX_SAFE + 1., f64::NAN] {
            assert_eq!(recovered(true, true, 5., 10., 6., bytes), 0.);
        }
        assert_eq!(recovered(true, false, 5., 10., 6., 2.), 0.);
    }
    #[test]
    fn summary_and_history_overlap() {
        assert_eq!(deduction(100., 150., 20., 4., 20.), 24.);
        assert_eq!(deduction(100., 150., 20., 4., 24.), 28.);
        assert_eq!(deduction(100., 121., 20., 4., 24.), 21.);
        assert_eq!(deduction(120., 100., 20., 4., 24.), 0.);
    }
}
