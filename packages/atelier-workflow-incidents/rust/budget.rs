//! One quarter-token unit per UTF-16 unit, four for wide characters.
//! Candidates round each field separately. The complete request rounds once.
use super::{allow_candidate, request_budget};

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn weight(length: usize) -> usize {
    length + 3 * super::count(0, length)
}

#[no_mangle]
pub extern "C" fn candidate(count: usize, total: usize, item: usize, identity: usize) -> i32 {
    let extra = item.div_ceil(4) + identity.div_ceil(4);
    if allow_candidate(count, total, extra) {
        (total + extra) as i32
    } else {
        -1
    }
}

#[no_mangle]
pub extern "C" fn remaining(base: usize, count: usize, weight: usize) -> usize {
    // Each item adds ,"i0": (another digit from i10) and a separator
    // between consecutive identities. No more than forty items are admitted.
    let punctuation = 6 * count + count.saturating_sub(10) + count.saturating_sub(1);
    request_budget().saturating_sub((base + weight + punctuation).div_ceil(4))
}

#[no_mangle]
pub extern "C" fn assessment(verdict: i32, avoidable: bool, attempts: f64) -> u32 {
    if avoidable || matches!(verdict, 0 | 1) {
        2 // assess and attach a signal
    } else if verdict == 3 && attempts < 3. {
        0 // retry unknown
    } else {
        1 // assessed
    }
}

#[no_mangle]
pub extern "C" fn retry_delay(attempts: f64, capped: bool) -> u32 {
    let attempts = attempts as u32;
    let (start, exponent) = if capped {
        (1_800_000, attempts.saturating_sub(1).min(4))
    } else {
        (30_000, attempts.min(10))
    };
    (start << exponent).min(21_600_000)
}

#[test]
fn exact_fragment_costs() {
    assert_eq!(candidate(0, 0, 1, 1), 2);
    assert_eq!(candidate(39, 5998, 1, 1), 6000);
    assert_eq!(candidate(39, 5999, 1, 1), -1);
    assert_eq!(candidate(40, 0, 1, 1), -1);
    for n in 0..=40 {
        let syntax = (0..n)
            .map(|i| format!(r#","i{i}":"#).len() + usize::from(i != 0))
            .sum::<usize>();
        for extra in 0..4 {
            assert_eq!(
                remaining(11, n, extra),
                request_budget() - (11 + syntax + extra).div_ceil(4)
            );
        }
    }
    assert_eq!(remaining(999_999, 40, 0), 0);
}

#[test]
fn assessment_policy() {
    assert_eq!(assessment(3, false, 2.), 0);
    assert_eq!(assessment(3, false, 3.), 1);
    assert_eq!(assessment(3, true, 1.), 2);
    assert_eq!(assessment(2, true, 1.), 2);
    assert_eq!(assessment(1, false, 1.), 2);
    assert_eq!(retry_delay(1., false), 60_000);
    assert_eq!(retry_delay(1., true), 1_800_000);
    for capped in [true, false] {
        assert_eq!(retry_delay(22., capped), 21_600_000);
    }
}
