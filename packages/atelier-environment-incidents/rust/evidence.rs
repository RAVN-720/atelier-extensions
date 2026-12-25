//! Evidence stays on the host. Request only the pattern matches needed for
//! this verdict, in priority order. No transcript crosses the Wasm boundary.
#[repr(u32)]
#[derive(Clone, Copy)]
enum Fact {
    Empty,
    Wait,
    Blocker,
    Prose,
    Diagnostic,
    Search,
    NoSpace,
    UnknownExit,
    Test,
    Memory,
    Disk,
    Rate,
    Provider,
    Dependency,
    Cwd,
    ScopedCommand,
    Permission,
    Service,
}
#[repr(u32)]
#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Missing,
    Stale,
    Recovered,
    Success,
    Waiting,
    ProseOnly,
    Historical,
    Usage,
    Exit,
    Mixed,
    UnknownProvider,
    UnknownDependency,
    UnknownPermission,
    UnverifiedService,
    Unconfirmed,
    MemoryPressure,
    DiskSpace,
    RateLimit,
    MissingDependency,
    PermissionDenied,
}
fn assess(
    version: bool,
    observed: f64,
    now: f64,
    recovered: bool,
    success: bool,
    test: impl Fn(Fact) -> bool,
) -> Outcome {
    use Fact::*;
    use Outcome::*;
    if !version {
        return Missing;
    }
    if !observed.is_finite() || observed > now + 5000. || now - observed > 900_000. {
        return Stale;
    }
    if recovered {
        return Recovered;
    }
    if success {
        return Success;
    }
    if test(Empty) || test(Wait) && !test(Blocker) {
        return Waiting;
    }
    if test(Prose) {
        return ProseOnly;
    }
    if test(Diagnostic) {
        return Historical;
    }
    if test(Search) && !test(NoSpace) {
        return Usage;
    }
    if test(UnknownExit) {
        return Exit;
    }
    if test(Test) {
        return Mixed;
    }
    if test(Memory) {
        return MemoryPressure;
    }
    if test(Disk) {
        return DiskSpace;
    }
    if test(Rate) {
        return if test(Provider) {
            RateLimit
        } else {
            UnknownProvider
        };
    }
    if test(Dependency) {
        return if test(Cwd) && test(ScopedCommand) {
            MissingDependency
        } else {
            UnknownDependency
        };
    }
    if test(Permission) {
        return if test(Cwd) {
            PermissionDenied
        } else {
            UnknownPermission
        };
    }
    if test(Service) {
        return UnverifiedService;
    }
    Unconfirmed
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "evidence")]
extern "C" {
    fn matches(index: u32) -> i32;
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn gate(
    version: bool,
    observed: f64,
    now: f64,
    recovered: bool,
    success: bool,
) -> u32 {
    assess(version, observed, now, recovered, success, |fact| unsafe {
        matches(fact as u32) != 0
    }) as u32
}

#[no_mangle]
pub extern "C" fn at_capacity(recent: u32, open: u32) -> bool {
    recent >= 3 || open >= 2
}

#[cfg(test)]
mod tests {
    use super::*;
    use Fact::*;
    use Outcome::*;
    #[test]
    fn ignores_stale_and_successful_rows_without_scanning() {
        for (at, recovered, success, expected) in [
            (f64::NAN, false, false, Stale),
            (-900001., true, true, Stale),
            (5001., false, false, Stale),
            (5000., true, true, Recovered),
            (-900000., false, true, Success),
        ] {
            assert_eq!(
                assess(true, at, 0., recovered, success, |_| panic!()),
                expected
            );
        }
    }
    fn evaluate(facts: &[Fact]) -> Outcome {
        assess(true, 0., 0., false, false, |f| {
            facts.iter().any(|candidate| *candidate as u32 == f as u32)
        })
    }
    #[test]
    fn diagnostics_and_mixed_failures_never_create_repairs() {
        assert_eq!(evaluate(&[Wait, Disk]), Waiting);
        assert_eq!(evaluate(&[Wait, Blocker, Disk]), DiskSpace);
        assert_eq!(evaluate(&[Diagnostic, Disk]), Historical);
        assert_eq!(evaluate(&[Search, NoSpace, Disk]), DiskSpace);
        assert_eq!(evaluate(&[Test, Memory, Disk]), Mixed);
        assert_eq!(evaluate(&[Memory, Disk]), MemoryPressure);
    }
    #[test]
    fn enforces_scope_and_circuit() {
        assert_eq!(evaluate(&[Rate, Dependency, Cwd]), UnknownProvider);
        assert_eq!(evaluate(&[Rate, Provider]), RateLimit);
        assert_eq!(evaluate(&[Dependency, Cwd]), UnknownDependency);
        assert_eq!(
            evaluate(&[Dependency, Cwd, ScopedCommand]),
            MissingDependency
        );
        assert_eq!(evaluate(&[Permission]), UnknownPermission);
        assert!(at_capacity(3, 0) && at_capacity(0, 2) && !at_capacity(2, 1));
    }
}

// The host never sends command text through the observer ABI.
// 0 skip, 1 inspect command output, 2 inspect message text.
#[no_mangle]
pub extern "C" fn inspect(kind: i32, pending: bool) -> u32 {
    if pending {
        return 0;
    }
    match kind {
        0 | 1 => 1,
        2 | 3 => 2,
        _ => 0,
    }
}
#[no_mangle]
pub extern "C" fn finish(completed: bool, next: f64, size: f64) -> bool {
    completed && next >= size
}
#[no_mangle]
pub extern "C" fn retry_at(now: f64) -> f64 {
    now + 60_000.
}
#[no_mangle]
pub extern "C" fn more(count: u32, stopped: bool) -> bool {
    !stopped && count < 8
}

#[test]
fn observer_boundaries() {
    for kind in -1..=4 {
        assert_eq!(inspect(kind, true), 0)
    }
    assert_eq!(inspect(-1, false), 0);
    assert_eq!(inspect(0, false), 1);
    assert_eq!(inspect(1, false), 1);
    assert_eq!(inspect(2, false), 2);
    assert_eq!(inspect(3, false), 2);
    assert_eq!(inspect(4, false), 0);
    assert!(!finish(false, 5., 5.));
    assert!(!finish(true, 4., 5.));
    assert!(finish(true, 5., 5.));
    assert!(more(7, false));
    assert!(!more(7, true));
    assert!(!more(8, false));
    assert_eq!(retry_at(1.), 60_001.)
}
