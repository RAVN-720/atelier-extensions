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
pub extern "C" fn attaches_signal(verdict: i32, avoidable: bool) -> bool {
    avoidable || matches!(verdict, 0 | 1)
}

/// Ends before this moment are backlog: never judged and never a new signal.
#[no_mangle]
pub extern "C" fn stale_before(now: f64) -> f64 {
    now - 259_200_000.
}

#[no_mangle]
pub extern "C" fn retry_delay(attempts: f64) -> u32 {
    (30_000 << (attempts as u32).min(10)).min(21_600_000)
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
    for verdict in -1..4 {
        assert!(attaches_signal(verdict, true));
        assert_eq!(attaches_signal(verdict, false), matches!(verdict, 0 | 1));
    }
    assert_eq!(stale_before(259_200_001.), 1.);
    assert_eq!(retry_delay(1.), 60_000);
    assert_eq!(retry_delay(22.), 21_600_000);
}
