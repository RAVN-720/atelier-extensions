//! Original intake ledger. Only scalar assessments and settlement facts
//! enter this policy. The host binds task identity and writes the receipt.
#[no_mangle]
pub extern "C" fn dimension(x: f64) -> f64 {
    if x.is_nan() {
        return x;
    }
    if x < 0.5 {
        0.
    } else if x < 1.5 {
        1.
    } else {
        2.
    }
}
#[no_mangle]
pub extern "C" fn intake_points(
    effort: f64,
    uncertainty: f64,
    scope: f64,
    verification: f64,
) -> f64 {
    1. + dimension(effort) + dimension(uncertainty) + dimension(scope) + dimension(verification)
}
#[no_mangle]
pub extern "C" fn intake_credit(points: f64, rework: f64, reopens: f64) -> f64 {
    points / (1. + 0.5 * (rework + reopens))
}
#[no_mangle]
pub extern "C" fn next_attempt(now: f64, attempts: f64) -> f64 {
    now + 600_000. * attempts
}

const KEEP: u32 = 0;
const CANCEL: u32 = 1;
const RESTORE: u32 = 2;
const REOPEN: u32 = 3;
const CREDIT: u32 = 4;
const RECREDIT: u32 = 5;
#[no_mangle]
pub extern "C" fn ledger_action(
    canceled: bool,
    done: bool,
    was_canceled: bool,
    credited: bool,
    assessed: bool,
    changed: bool,
) -> u32 {
    if canceled {
        return if was_canceled { KEEP } else { CANCEL };
    }
    // Canceled tasks retain the frozen assessment and reopen count.
    if was_canceled {
        return if done && assessed { CREDIT } else { RESTORE };
    }
    if !assessed {
        return KEEP;
    }
    if credited {
        if !done {
            return REOPEN;
        }
        return if changed { RECREDIT } else { KEEP };
    }
    if done {
        CREDIT
    } else {
        KEEP
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clamp_then_sum() {
        assert_eq!(intake_points(-0.5, 0.49999999999999994, 0.5, 1.5), 4.);
        assert_eq!(intake_points(2., 4., 4., 3.), 9.);
        assert!(dimension(f64::NAN).is_nan());
        assert_eq!(intake_credit(9., 2., 2.), 3.);
        assert_eq!(next_attempt(100., 3.), 1_800_100.);
    }
    #[test]
    fn only_repeat_completion_adds_another_reopen() {
        for (cancel, done, was_canceled, credited, scored, changed, result) in [
            (true, false, false, true, true, true, CANCEL),
            (true, false, true, false, true, true, KEEP),
            (false, true, true, false, true, true, CREDIT),
            (false, true, true, false, false, true, RESTORE),
            (false, false, false, true, true, true, REOPEN),
            (false, true, false, true, true, true, RECREDIT),
            (false, true, false, true, true, false, KEEP),
            (false, true, false, false, true, true, CREDIT),
            (false, true, false, false, false, true, KEEP),
        ] {
            assert_eq!(
                ledger_action(cancel, done, was_canceled, credited, scored, changed),
                result
            )
        }
    }
}
