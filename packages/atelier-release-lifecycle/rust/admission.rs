//! Persisted counters supplied by the host apply across process restarts.
//! The caller counts only reservations strictly inside each rolling window.
#[no_mangle]
pub extern "C" fn request_allowed(
    model: bool,
    write: bool,
    models: f64,
    remote: f64,
    recent: f64,
    scoped: f64,
    writes: f64,
) -> bool {
    if model {
        models < 6.0
    } else {
        remote < 300.0 && recent < 60.0 && scoped < 120.0 && (!write || writes < 30.0)
    }
}

#[no_mangle]
pub extern "C" fn runner_allowed(occupied: usize, same_task: bool) -> bool {
    occupied < 2 && !same_task
}

#[test]
fn quotas_and_independent_budgets() {
    for models in [5, 6] {
        for remote in [299, 300] {
            for recent in [59, 60] {
                for scoped in [119, 120] {
                    for writes in [29, 30] {
                        let allowed = |model, write| {
                            request_allowed(
                                model,
                                write,
                                models as f64,
                                remote as f64,
                                recent as f64,
                                scoped as f64,
                                writes as f64,
                            )
                        };
                        assert_eq!(allowed(true, false), models == 5);
                        let read = remote == 299 && recent == 59 && scoped == 119;
                        assert_eq!(allowed(false, false), read);
                        assert_eq!(allowed(false, true), read && writes == 29);
                    }
                }
            }
        }
    }
    assert!(runner_allowed(1, false));
    assert!(!runner_allowed(2, false));
    assert!(!runner_allowed(1, true));
}

// A lease snapshot is two bits. Never discard expired rows: the host's
// runner may still be alive. A live runner of this task blocks both slots.
#[no_mangle]
pub extern "C" fn lease_flags(same: bool, until: f64, now: f64) -> u32 {
    u32::from(until > now) | (u32::from(same) << 1)
}
#[no_mangle]
pub extern "C" fn lease_fold(occupied: usize, flags: u32, alive: bool) -> usize {
    if !alive && flags & 1 == 0 {
        return occupied;
    }
    if runner_allowed(occupied + 1, flags & 2 != 0) {
        occupied + 1
    } else {
        2
    }
}
#[test]
fn lease_snapshot_matches_occupancy_and_task_exclusion() {
    for mut bits in 0usize..8usize.pow(4) {
        let (mut occupied, mut same, mut state) = (0, false, 0);
        for _ in 0..4 {
            let alive = bits & 1 != 0;
            let owner = bits & 2 != 0;
            let now = 100.;
            let until = if bits & 4 != 0 { 101. } else { 100. };
            state = lease_fold(state, lease_flags(owner, until, now), alive);
            if alive || until > now {
                occupied += 1;
                same |= owner;
            }
            bits >>= 3;
        }
        assert_eq!(runner_allowed(state, false), occupied < 2 && !same);
    }
}

// The caller retains the evidence strings and check names. Carry only a
// scalar verdict between checks, including across nested host calls.
const INVALID: u32 = 0;
const NON_PASS: u32 = 1;
const PASS: u32 = 2;
const CONFLICT: u32 = 3;

#[no_mangle]
pub extern "C" fn round_begin(status: u32, checks: usize, replay: bool) -> u32 {
    if !(1..=100).contains(&checks) {
        return INVALID;
    }
    match status {
        0 => PASS,
        1 | 2 if !replay => NON_PASS,
        _ => INVALID,
    }
}

#[no_mangle]
pub extern "C" fn round_check(state: u32, status: u32, references: usize) -> u32 {
    if status > 2 || !(1..=100).contains(&references) {
        return INVALID;
    }
    match state {
        PASS if status != 0 => CONFLICT,
        PASS | NON_PASS | CONFLICT => state,
        _ => INVALID,
    }
}

#[cfg(test)]
#[test]
fn round_verdict_requires_complete_checks_before_reporting_conflicts() {
    for n in [0, 101, usize::MAX] {
        assert_eq!(round_begin(0, n, false), INVALID);
        assert_eq!(round_check(PASS, 0, n), INVALID);
    }
    for n in [1, 100] {
        assert_eq!(round_begin(0, n, true), PASS);
        assert_eq!(round_begin(3, n, false), INVALID);
        for status in [1, 2] {
            assert_eq!(round_begin(status, n, true), INVALID);
            assert_eq!(round_begin(status, n, false), NON_PASS);
            assert_eq!(round_check(NON_PASS, status, n), NON_PASS);
            let conflict = round_check(PASS, status, n);
            assert_eq!(conflict, CONFLICT);
            assert_eq!(round_check(conflict, 0, n), CONFLICT);
            assert_eq!(round_check(conflict, 3, n), INVALID);
        }
    }
}
