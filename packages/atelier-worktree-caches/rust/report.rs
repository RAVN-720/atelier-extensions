//! Validate the child report. This module has no authority to prune files.
#![no_std]
mod stream;
const MAX_SAFE: f64 = 9007199254740991.;
fn integer(n: f64) -> bool {
    n.abs() <= MAX_SAFE && (n as i64) as f64 == n
}
#[no_mangle]
pub extern "C" fn count(n: f64, min: f64) -> bool {
    integer(n) && n >= min
}
#[no_mangle]
pub extern "C" fn owner_age() -> f64 {
    600_000.
}
#[no_mangle]
pub extern "C" fn fresh(generated: f64, now: f64) -> bool {
    integer(generated) && generated <= now && now - generated < owner_age()
}
#[no_mangle]
pub extern "C" fn volume(before: f64, after: f64, delta: f64) -> bool {
    count(before, 0.) && count(after, 0.) && integer(delta) && after - before == delta
}
// Modes 0, 1, 2 are off, preview and apply respectively.
#[no_mangle]
pub extern "C" fn pressure(
    mode: u32,
    early: bool,
    dry: bool,
    disabled: bool,
    queued: f64,
    considered: f64,
    planned: f64,
    deleted: f64,
    failed: f64,
    deferred: f64,
    allocated: f64,
    freed: f64,
    all_deleted: f64,
    all_planned: f64,
) -> bool {
    if mode > 2 || (mode != 0 && (!early || (mode == 1) != dry)) {
        return false;
    }
    if ![considered, planned, deleted, failed, deferred, allocated]
        .iter()
        .all(|&n| count(n, 0.))
    {
        return false;
    }
    considered <= queued
        && planned <= considered
        && deleted <= planned
        && failed + deleted <= considered
        && deleted <= all_deleted
        && allocated <= freed
        && (mode != 0 || (considered == 0. && deferred == 0. && disabled))
        && (mode == 2 || (deleted == 0. && allocated == 0.))
        && (!dry || planned <= all_planned)
}
#[no_mangle]
pub extern "C" fn consistent(
    has_dry: bool,
    dry: bool,
    expected_dry: bool,
    deleted: f64,
    freed: f64,
    cache_only: bool,
    removal: bool,
    planned_trees: f64,
    removed_trees: f64,
) -> bool {
    (!has_dry || dry == expected_dry)
        && (!dry || (deleted == 0. && freed == 0.))
        && (!cache_only || (removal && planned_trees == 0. && removed_trees == 0.))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_counts() {
        assert!(count(3., 3.));
        assert!(!count(2.5, 2.));
        assert!(!count(f64::NAN, 0.));
        assert!(volume(100., 95., -5.));
        assert!(!volume(100., 95., 5.));
        assert!(!volume(0., MAX_SAFE + 1., MAX_SAFE + 1.));
    }
    #[test]
    fn freshness_window() {
        assert!(fresh(1., 600000.));
        assert!(!fresh(0., 600000.));
        assert!(!fresh(1., 0.));
    }
    #[test]
    fn modes_and_totals() {
        let valid = |mode, early, dry, deleted, failed| {
            pressure(
                mode, early, dry, false, 4., 3., 2., deleted, failed, 1., 0., 12., 2., 3.,
            )
        };
        assert!(valid(1, true, true, 0., 0.));
        assert!(!valid(1, true, true, 1., 0.));
        assert!(!valid(1, false, true, 0., 0.));
        assert!(!valid(2, true, true, 0., 0.));
        assert!(valid(2, true, false, 2., 1.));
        assert!(!valid(2, true, false, 2., 2.));
    }
    #[test]
    fn no_deletions_in_preview() {
        assert!(!consistent(true, true, true, 1., 0., false, true, 1., 1.));
        assert!(!consistent(true, false, false, 0., 0., true, true, 1., 0.));
        assert!(consistent(true, true, true, 0., 0., true, true, 0., 0.));
    }
}
#[cfg(all(target_arch = "wasm32", not(test)))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

// Presentation only. Never pass paths, owner manifests or diagnostics to
// Wasm. Keep the task list bounded independently of the number of blockers.
const CODES: &str = concat!(
    "cleanup-busy owners-invalid owners-stale inspection-failed process-scan-failed caller-excluded no-candidates ",
    "disabled ordinary-incomplete invalid-volume below-threshold relief budget process-expired refresh-error ",
    "partial-failure walk-limit target-cap completed proof-rejected\n",
    "uncommitted-changes untracked-files unpushed-commits not-merged hidden-index-flags stash\n",
    "outputs-evidence protected-content nested-repository git-in-progress worktree-refs"
);
#[no_mangle]
pub extern "C" fn codes_ptr() -> *const u8 {
    CODES.as_ptr()
}
#[no_mangle]
pub extern "C" fn codes_len() -> usize {
    CODES.len()
}

#[no_mangle]
pub extern "C" fn blocked(finished: bool, removal: bool, retire: bool) -> bool {
    finished && (removal || retire)
}
#[no_mangle]
pub extern "C" fn task_limit() -> usize {
    20
}

#[no_mangle]
pub extern "C" fn exact_report(
    success: bool,
    reason: bool,
    deleted: f64,
    deleted_count: f64,
    planned: f64,
    planned_count: f64,
    failed: f64,
    failed_count: f64,
) -> bool {
    success
        && !reason
        && deleted == deleted_count
        && planned == planned_count
        && failed == 0.
        && failed_count == 0.
}

// Both parts must be exact. Only bounded, fully accounted discovery
// failures are compatible with complete evidence of a partial sweep.
#[no_mangle]
pub extern "C" fn evidence(
    relay: bool,
    time: bool,
    mode: bool,
    disabled: bool,
    cache_only: i32,
    pairs: f64,
    caches: bool,
    removal: bool,
    deferred: f64,
    pressure_failed: f64,
    reason: i32,
    pressure_deferred: f64,
    only_discovery: bool,
    total: f64,
    errors: f64,
    digests: f64,
    incomplete: i32,
) -> bool {
    let code = if reason < 0 {
        None
    } else {
        CODES
            .lines()
            .next()
            .and_then(|s| s.split_ascii_whitespace().nth(reason as usize))
    };
    relay
        && time
        && mode
        && !disabled
        && count(pairs, 0.)
        && (cache_only == 1 || (cache_only == 0 && pairs == 0.))
        && caches
        && removal
        && deferred == 0.
        && pressure_failed == 0.
        && !matches!(code, None | Some("disabled"))
        && (pressure_deferred == 0.
            || matches!(
                code,
                Some("below-threshold" | "relief" | "ordinary-incomplete")
            ))
        && only_discovery
        && total == errors
        && total == digests
        && incomplete == i32::from(total > 0.)
}

#[test]
fn report_evidence_and_task_cap() {
    let valid = |reason, errors, digests, incomplete| {
        evidence(
            true, true, true, false, 1, 1., true, true, 0., 0., reason, 1., true, errors, errors,
            digests, incomplete,
        )
    };
    assert!(valid(10, 1., 1., 1));
    assert!(!valid(10, 1., 1., 0));
    assert!(!valid(10, 2., 1., 1));
    assert!(!valid(7, 0., 0., 0));
    assert!(!valid(-1, 0., 0., 0));
    assert!(valid(8, 0., 0., 0));
    assert!(!valid(12, 0., 0., 0));
    assert!(exact_report(true, false, 10., 10., 0., 0., 0., 0.));
    assert!(!exact_report(true, false, 10., 11., 0., 0., 0., 0.));
    assert!(blocked(true, true, false));
    assert!(!blocked(false, true, true));
    assert_eq!(task_limit(), 20);
}

#[no_mangle]
pub extern "C" fn child_timeout() -> f64 {
    30. * 60_000.
}
#[no_mangle]
pub extern "C" fn request_timeout() -> f64 {
    90_000.
}

#[no_mangle]
pub extern "C" fn refresh_deadline(at: f64, started: f64, previous: f64) -> f64 {
    (at + request_timeout())
        .min(started + 15. * 60_000.)
        .min(started + child_timeout())
        .min(previous + owner_age())
}
#[no_mangle]
pub extern "C" fn refresh_allowed(generated: f64, now: f64, deadline: f64, bytes: f64) -> bool {
    bytes <= 16. * 1024. * 1024. && now < deadline && fresh(generated, now)
}

#[test]
fn refresh_bounds() {
    assert_eq!(refresh_deadline(100., 0., 0.), 90100.);
    assert_eq!(refresh_deadline(599_999., 0., 0.), 600_000.);
    assert_eq!(refresh_deadline(880_000., 0., 879_999.), 900_000.);
    assert!(refresh_allowed(0., 599_999., 600_000., 16_777_216.));
    assert!(!refresh_allowed(0., 599_999., 600_000., 16_777_217.));
    assert!(!refresh_allowed(1., 599_999., 599_999., 0.));
    assert!(!refresh_allowed(0., 600_000., 900_000., 1.));
}

// Match only the next authorized line. The host skips unrelated tails
// with indexOf and keeps only a matched byte count between chunks.
const PREFIX: &[u8] = b"ATELIER_REFRESH_OWNERS_";
const SKIP: i32 = -1;
const REJECT: i32 = -2;
const EOF: u32 = 65536;

#[no_mangle]
pub extern "C" fn control_step(
    state: usize,
    unit: u32,
    completion: bool,
    requested: u32,
    sent: u32,
) -> i32 {
    let reserved = state >= PREFIX.len();
    let suffix: &[u8] = match (completion, requested) {
        (false, 0) => b"V1",
        (true, 0) => b"V2 1",
        (true, 1) => b"V2 2",
        _ => b"",
    };
    if unit == 10 || unit == EOF {
        if !reserved {
            return 0;
        }
        return if unit == 10
            && sent == requested
            && !suffix.is_empty()
            && state == PREFIX.len() + suffix.len()
        {
            // -3 and -4 mean issue request 1 and 2 respectively.
            -3 - requested as i32
        } else {
            REJECT
        };
    }
    let expected = if reserved {
        suffix.get(state - PREFIX.len())
    } else {
        PREFIX.get(state)
    };
    if expected.is_some_and(|&byte| byte as u32 == unit) {
        state as i32 + 1
    } else if reserved {
        REJECT
    } else {
        SKIP
    }
}
