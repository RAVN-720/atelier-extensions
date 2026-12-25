//! Shared bounds for each owner sweep. Live authorization, opt-in, admission
//! and persistence are checked by the host.
#[no_mangle]
pub extern "C" fn owner_limit(index: usize) -> u32 {
    [9, 8 * 60 + 30, 4, 150, 200, 40, 8]
        .get(index)
        .copied()
        .unwrap_or_default()
}

/// The query gives precedence to the configured project if supplied. Without
/// that identity the name must be unique. Two matches prove ambiguity.
#[no_mangle]
pub extern "C" fn project_match(count: usize, preferred: bool) -> bool {
    count == 1 || (count > 1 && preferred)
}

#[no_mangle]
pub extern "C" fn monitor_timeout(value: f64, min: f64, max: f64) -> bool {
    value.abs() <= 9_007_199_254_740_991. && value.trunc() == value && !(value < min || value > max)
}

#[no_mangle]
pub extern "C" fn review_due(hour: f64, project: bool) -> bool {
    !project && hour >= owner_limit(0) as f64
}
#[no_mangle]
pub extern "C" fn sample_due(minute: f64) -> bool {
    minute >= owner_limit(1) as f64
}
#[no_mangle]
pub extern "C" fn backoff(now: f64, failed: f64, delay: f64) -> bool {
    failed != 0. && now - failed < delay
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preferred_identity_is_the_only_tiebreaker() {
        assert!(!project_match(0, true));
        assert!(project_match(1, false));
        assert!(!project_match(2, false));
        assert!(project_match(2, true));
    }
    #[test]
    fn timeout_respects_the_host_version() {
        assert!(!monitor_timeout(0., 1., 360.));
        assert!(monitor_timeout(0., 0., 360.));
        assert!(monitor_timeout(360., 1., 360.));
        assert!(!monitor_timeout(1.5, 1., 360.));
        assert!(!monitor_timeout(9007199254740992., 0., f64::INFINITY));
        assert!(!monitor_timeout(f64::NAN, 0., 360.));
    }
    #[test]
    fn review_and_backoff_boundaries() {
        assert!(!review_due(8., false));
        assert!(!review_due(9., true));
        assert!(review_due(9., false));
        assert!(!sample_due(509.));
        assert!(sample_due(510.));
        assert!(backoff(99., 90., 10.));
        assert!(!backoff(100., 90., 10.));
        assert!(!backoff(1., 0., 10.));
    }
}
