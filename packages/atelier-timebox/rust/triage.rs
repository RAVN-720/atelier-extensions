//! Classification, deadlines and estimate learning for the compatible host.
const DAY: f64 = 86_400_000.;

#[no_mangle]
pub extern "C" fn triage_limit(key: u32) -> f64 {
    [5., 2., 7. * DAY, DAY, 3., 10., 0.85]
        .get(key as usize)
        .copied()
        .unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn blocking(
    stage: bool,
    visit: bool,
    running: bool,
    awaiting: bool,
    same: bool,
) -> bool {
    if stage {
        visit && running
    } else {
        awaiting && same
    }
}
#[no_mangle]
pub extern "C" fn morning(blocking: bool, elapsed: f64) -> bool {
    blocking || elapsed >= triage_limit(3)
}
#[no_mangle]
pub extern "C" fn ask_again(at: f64, last_failure: f64, pending: u32) -> bool {
    pending < 10 && !(at - last_failure < 30. * 60_000.)
}

/// Decision codes are mapped to the host's localized reasons. Manual overrides
/// always win. Only an unresolved case may call the decision provider.
#[no_mangle]
pub extern "C" fn classify(
    manual: u32,
    steering: f64,
    focus: f64,
    fragment: f64,
    workflow: bool,
    automated: bool,
    chat: bool,
) -> u32 {
    if manual == 1 || manual == 2 {
        return manual;
    }
    if steering >= triage_limit(0) {
        return 3;
    }
    if focus >= triage_limit(1) && fragment == 0. {
        return 4;
    }
    if fragment >= triage_limit(1) && focus == 0. {
        return 5;
    }
    if workflow {
        return if automated { 5 } else { 6 };
    }
    if chat {
        0
    } else {
        7
    }
}

pub fn stage_kind(name: &[u16]) -> u32 {
    let has = |term: &str| {
        let word: Vec<u16> = term.encode_utf16().collect();
        name.windows(word.len()).any(|part| {
            part.iter().zip(&word).all(|(&a, &b)| {
                let folded = if (65..=90).contains(&a) { a + 32 } else { a };
                folded == b
            })
        })
    };
    if ["uat", "驗收", "驗證", "試用", "verify"]
        .iter()
        .any(|s| has(s))
    {
        1
    } else if ["review", "審查", "審核", "檢查", "看過"]
        .iter()
        .any(|s| has(s))
    {
        2
    } else {
        0
    }
}

pub fn learned(raw: &[f64]) -> Option<Vec<f64>> {
    if raw.len() % 2 != 0 {
        return None;
    }
    let mut values = [0.; 10];
    let mut n = 0;
    for pair in raw.chunks_exact(2).take(values.len()) {
        if pair[0] > 0. && pair[1] >= 0. {
            values[n] = pair[1] / pair[0];
            n += 1;
        }
    }
    if n < triage_limit(4) as usize {
        return Some(vec![-1.]);
    }
    values[..n].sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = n / 2;
    let ratio = if n % 2 == 1 {
        values[mid]
    } else {
        (values[mid - 1] + values[mid]) / 2.
    };
    Some(vec![if ratio > triage_limit(6) { -1. } else { ratio }])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn honors_manual_and_mixed_overrides() {
        assert_eq!(classify(2, 20., 10., 0., false, false, false), 2);
        assert_eq!(classify(0, 5., 0., 10., true, true, false), 3);
        assert_eq!(classify(0, 0., 2., 1., false, false, true), 0);
        assert_eq!(classify(0, 0., 2., 0., true, true, false), 4);
        assert_eq!(classify(0, 0., 0., 2., true, false, false), 5);
        assert!(!ask_again(0., f64::NAN, 10));
        assert!(ask_again(1_800_000., 0., 9));
        assert!(!ask_again(1_799_999., 0., 1));
    }
    #[test]
    fn stage_priority_and_due_boundaries() {
        for (name, want) in [
            ("ReView — VeRiFy", 1),
            ("試用", 1),
            ("檢查", 2),
            ("approve", 0),
        ] {
            assert_eq!(stage_kind(&name.encode_utf16().collect::<Vec<_>>()), want);
        }
        assert!(blocking(false, false, false, true, true));
        assert!(!blocking(true, true, false, true, true));
        assert!(morning(true, -1.));
        assert!(morning(false, DAY));
        assert!(!morning(false, DAY - 1.));
    }
    #[test]
    fn ignores_invalid_and_old_durations() {
        assert_eq!(learned(&[0., 2., 10., 4., 10., 6.]), Some(vec![-1.]));
        assert_eq!(
            learned(&[10., 9., 10., 7., 10., 8., 10., 8.]),
            Some(vec![0.8])
        );
        assert_eq!(learned(&[1., 1.].repeat(12)), Some(vec![-1.]));
    }
}
