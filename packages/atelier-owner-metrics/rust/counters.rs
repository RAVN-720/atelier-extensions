//! Scoreboard policy. The host resolves timestamps, provenance and SQL cursors.
#[no_mangle]
pub extern "C" fn counter_rule(index: u32) -> f64 {
    [7., 14., 20., 0.3, 2., 12. * 3_600_000.]
        .get(index as usize)
        .copied()
        .unwrap_or(f64::NAN)
}

#[no_mangle]
pub extern "C" fn stage_flags(failed: bool, awaiting: bool, removed: bool, attempt: f64) -> u32 {
    u32::from(failed && !awaiting && !removed) | (u32::from(attempt > 1.) << 1)
}

#[no_mangle]
pub extern "C" fn counter_days(days: f64) -> f64 {
    days.trunc().clamp(1., 90.)
}

/// 0 = insufficient data, 1 = ineffective, 2 = effective, -1 = regressed.
/// Keep the order of operations of the original Poisson approximation.
#[no_mangle]
pub extern "C" fn counter_decision(a: f64, n: f64, b: f64, m: f64) -> i32 {
    let min = counter_rule(2);
    if !(n > 0. && m > 0. && a + n >= min && b + m >= min) {
        return 0;
    }
    let (r1, r2) = (a / n, b / m);
    let se = (a / (n * n) + b / (m * m)).sqrt();
    let significant = (r1 - r2).abs() >= counter_rule(4) * se && r1 != r2;
    if significant && r2 > r1 && (r1 == 0. || (r2 - r1) / r1 >= counter_rule(3)) {
        -1
    } else if significant && r2 < r1 && (r1 - r2) / r1 >= counter_rule(3) {
        2
    } else {
        1
    }
}

// Both the KPI and the legacy counter use the same readiness ordering.
#[no_mangle]
pub extern "C" fn window_action(
    changed: bool,
    now: f64,
    ready: f64,
    sufficient: bool,
    extended: bool,
) -> u32 {
    if changed {
        1
    } else if now < ready {
        2
    } else if sufficient {
        3
    } else if extended {
        4
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn flags_distinguish_retries_from_failures() {
        assert_eq!(stage_flags(true, true, false, 3.), 2);
        assert_eq!(stage_flags(true, false, true, 1.), 0);
        assert_eq!(stage_flags(true, false, false, 2.), 3);
    }
    #[test]
    fn verdict_distinguishes_empty_and_unchanged() {
        assert_eq!(counter_decision(20., 0., 30., 40.), 0);
        assert_eq!(counter_decision(0., 19., 0., 20.), 0);
        assert_eq!(counter_decision(0., 20., 0., 20.), 1);
        assert_eq!(counter_decision(0., 20., 4., 20.), -1);
        assert_eq!(counter_decision(4., 20., 0., 20.), 2);
        assert_eq!(counter_decision(100., 200., 71., 200.), 1);
        assert_eq!(counter_decision(100., 200., 70., 200.), 2);
    }
    #[test]
    fn incompatible_commit_precedes_readiness_and_extension() {
        assert_eq!(window_action(true, 1., 2., true, false), 1);
        assert_eq!(window_action(false, 1., 2., true, false), 2);
        assert_eq!(window_action(false, 2., 2., true, false), 3);
        assert_eq!(window_action(false, 3., 2., false, false), 0);
        assert_eq!(window_action(false, 3., 2., false, true), 4);
    }
}
