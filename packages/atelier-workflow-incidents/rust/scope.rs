//! Exclusion precedence is shared by discovery and replay. Paths, identity,
//! provenance and the actual authorization fence are verified by the host.
#[no_mangle]
pub extern "C" fn source_reason(recovery: bool, system: bool, owner: bool, explicit: bool) -> u32 {
    if recovery {
        1
    } else if system {
        2
    } else if owner {
        3
    } else if explicit {
        4
    } else {
        0
    }
}
#[no_mangle]
pub extern "C" fn native_reason(subagent: bool, source: bool, parent: bool, helper: bool) -> u32 {
    if subagent || source || parent {
        1
    } else if helper {
        2
    } else {
        0
    }
}
#[no_mangle]
pub extern "C" fn proves_scope(identity: bool, pinned: bool, matches: bool) -> bool {
    identity && (!pinned || matches)
}
#[no_mangle]
pub extern "C" fn eligible(excluded: bool, ended: f64, since: f64, explicit: bool) -> bool {
    !(excluded || ended < since || explicit)
}
#[no_mangle]
pub extern "C" fn native_since(since: f64, native: f64) -> f64 {
    if since.is_nan() || native.is_nan() {
        f64::NAN
    } else {
        since.max(native)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provenance() {
        for bits in 0..16 {
            let b = |i: u32| bits & (1u32 << i) != 0;
            assert_eq!(
                source_reason(b(0), b(1), b(2), b(3)),
                (0..4).find(|i| b(*i)).map_or(0, |i| i + 1)
            );
            assert_eq!(
                native_reason(b(0), b(1), b(2), b(3)),
                if bits & 7 != 0 {
                    1
                } else if bits == 8 {
                    2
                } else {
                    0
                }
            );
            assert_eq!(
                proves_scope(b(0), b(1), b(2)),
                matches!(bits & 7, 1 | 5 | 7)
            );
        }
    }
    #[test]
    fn boundaries() {
        assert!(eligible(false, 20., 20., false));
        assert!(!eligible(true, 20., 20., false));
        assert!(!eligible(false, 19., 20., false));
        assert!(!eligible(false, 20., 20., true));
        assert_eq!(native_since(1., 3.), 3.);
        assert_eq!(native_since(9., 3.), 9.);
        assert!(native_since(9., f64::NAN).is_nan());
    }
}
