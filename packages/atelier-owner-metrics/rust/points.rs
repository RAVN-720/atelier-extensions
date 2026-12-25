//! Fold one stage at a time. Only the caller sees the commit and repository names.
const HEAD: u32 = 1;
const DEV: u32 = 2;
const DEPLOYMENT: u32 = 4;
const VERIFIED: u32 = 8;
// Actions, transient for the current row.
const RESET: u32 = 16;
const SUCCESS: u32 = 32;

/// A first Dev commit supersedes any earlier reported commit, even the same SHA.
/// From that stage on, merge and push SHAs can never move the delivery boundary.
/// Deployment presence is global, but success belongs only to this delivery.
#[no_mangle]
pub extern "C" fn delivery_stage(
    previous: u32,
    commit: bool,
    dev: bool,
    changed: bool,
    deployment: bool,
    completed: bool,
    deployed: bool,
    merged: bool,
) -> u32 {
    let mut state = previous & (HEAD | DEV | DEPLOYMENT | VERIFIED);
    if deployment {
        state |= DEPLOYMENT;
    }
    if commit
        && (dev || state & DEV == 0)
        && (changed || state & HEAD == 0 || dev && state & DEV == 0)
    {
        state = (state & DEPLOYMENT) | HEAD | RESET;
        if dev {
            state |= DEV;
        }
    }
    if completed && state & HEAD != 0 && (if deployment { deployed } else { merged }) {
        state |= SUCCESS;
        if deployment {
            state |= VERIFIED;
        }
    }
    state
}

#[no_mangle]
pub extern "C" fn delivery_time(state: u32, latest: f64, mainline: bool, completion: f64) -> f64 {
    if state & HEAD == 0 {
        return completion;
    }
    if !latest.is_nan() && (state & DEPLOYMENT == 0 || state & VERIFIED != 0) {
        return latest;
    }
    if mainline {
        completion
    } else {
        f64::NAN
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn release_evidence_resets_at_first_dev_even_for_identical_sha() {
        let merged = delivery_stage(0, true, false, true, false, true, false, true);
        assert_eq!(delivery_time(merged, 10., false, 5.), 10.);
        let dev = delivery_stage(merged, true, true, false, false, true, false, false);
        assert_eq!(dev, HEAD | DEV | RESET);
        assert!(delivery_time(dev, f64::NAN, false, 5.).is_nan());
        let pushed = delivery_stage(dev, true, false, true, false, true, false, true);
        assert_eq!(pushed, HEAD | DEV | SUCCESS);
        assert_eq!(
            delivery_stage(pushed, true, true, false, false, false, false, false),
            HEAD | DEV
        );
    }
    #[test]
    fn deployment_presence_is_global_but_proof_is_local() {
        let ok = delivery_stage(0, true, true, true, true, true, true, false);
        let later = delivery_stage(ok, false, false, false, false, true, false, true);
        assert_eq!(delivery_time(later, 30., false, 5.), 30.);
        let new = delivery_stage(later, true, true, true, false, true, false, true);
        assert!(delivery_time(new, 40., false, 5.).is_nan());
        assert_eq!(delivery_time(new, 40., true, 5.), 5.);
        assert_eq!(delivery_time(0, f64::NAN, false, 42.), 42.);
    }
}
