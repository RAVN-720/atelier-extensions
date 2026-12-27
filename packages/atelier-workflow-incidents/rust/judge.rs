//! Estimate on UTF-16 code units, including lone surrogates, as JavaScript does.
//! Text stays on the host. Count each region through one fixed, wiped window.
mod chat;
mod events;
mod scan;
mod scope;
const WINDOW: usize = 4096;
const MARKER: &str = "\n…[evidence clipped to fit the judge request]…\n";
fn wide(c: u16) -> bool {
    matches!(c,0x2e80..=0x9fff|0xac00..=0xd7af|0xf900..=0xfaff|0xff00..=0xffef)
}
fn tokens(len: usize, cjk: usize) -> usize {
    cjk + (len - cjk).div_ceil(4)
}

fn estimate(len: usize, read: impl Fn(usize, usize) -> usize) -> usize {
    tokens(len, read(0, len))
}

// Count both retained ranges together so rounding occurs only once. Recreate
// the original 90% reduction without building every trial string.
fn fit(len: usize, budget: usize, read: impl Fn(usize, usize) -> usize) -> usize {
    let full = estimate(len, &read);
    if full <= budget {
        return len;
    }
    let mut keep = (len as f64 * budget as f64 / full as f64) as usize;
    let marker = MARKER.encode_utf16().count();
    while keep > 0 {
        let left = keep / 2;
        let right = keep - left;
        let cjk = read(0, left) + read(len - right, right);
        if tokens(keep + marker, cjk) <= budget {
            break;
        }
        keep = (keep as f64 * 0.9) as usize;
    }
    keep
}

#[no_mangle]
pub extern "C" fn allow_candidate(count: usize, total: usize, extra: usize) -> bool {
    count < 40 && total.saturating_add(extra) <= 6000
}
#[no_mangle]
pub extern "C" fn request_budget() -> usize {
    18000
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "judge")]
extern "C" {
    fn fill(offset: usize, length: usize, ptr: *mut u16);
}
// The host does not retain the scratch view. Wipe the complete window even
// when malformed input ends the scan early.
#[cfg(target_arch = "wasm32")]
fn windows(mut offset: usize, mut length: usize, mut visit: impl FnMut(&[u16]) -> bool) {
    let mut buffer = [0u16; WINDOW];
    while length > 0 {
        let n = length.min(WINDOW);
        unsafe { fill(offset, n, buffer.as_mut_ptr()) };
        if !visit(&buffer[..n]) {
            break;
        }
        offset += n;
        length -= n;
    }
    for unit in &mut buffer {
        unsafe { std::ptr::write_volatile(unit, 0) }
    }
}

#[cfg(target_arch = "wasm32")]
fn count(offset: usize, length: usize) -> usize {
    let mut count = 0;
    windows(offset, length, |chunk| {
        count += chunk.iter().filter(|&&c| wide(c)).count();
        true
    });
    count
}

// A choice is exactly "i" followed by one or more ASCII digits. Permit
// arbitrarily many leading zeroes without allocating a capture string.
fn advance(mut value: usize, digits: &[u16], limit: usize) -> Option<usize> {
    for &unit in digits {
        let digit = unit.checked_sub(b'0' as u16)?;
        if digit > 9 {
            return None;
        }
        value = value.checked_mul(10)?.checked_add(digit as usize)?;
        if value >= limit {
            return None;
        }
    }
    Some(value)
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn candidate_index(len: usize, limit: usize) -> i32 {
    if len < 2 || limit == 0 {
        return -1;
    }
    let mut initial = true;
    let mut value = Some(0);
    windows(0, len, |chunk| {
        let digits = if initial {
            initial = false;
            if chunk[0] != b'i' as u16 {
                value = None;
                return false;
            }
            &chunk[1..]
        } else {
            chunk
        };
        value = value.and_then(|v| advance(v, digits, limit));
        value.is_some()
    });
    value.map_or(-1, |v| v as i32)
}

#[test]
fn candidate_digits_are_bounded_across_windows() {
    assert_eq!(advance(0, &[48; WINDOW], 1), Some(0));
    assert_eq!(advance(3, &[57], 40), Some(39));
    assert_eq!(advance(4, &[48], 40), None);
    assert_eq!(advance(0, &[0xff11], 40), None);
    assert_eq!(advance(0, &[49, 10], 40), None);
    assert_eq!(advance(usize::MAX, &[48], usize::MAX), None);
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn estimate_tokens(len: usize) -> usize {
    estimate(len, count)
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn fit_evidence(len: usize, budget: usize) -> usize {
    fit(len, budget, count)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges_and_rounding() {
        assert_eq!(
            (0..=u16::MAX).filter(|c| wide(*c)).count(),
            0xa000 - 0x2e80 + 0xd7b0 - 0xac00 + 0xfb00 - 0xf900 + 0xfff0 - 0xff00
        );
        assert_eq!(tokens(7, 2), 4);
        assert!(!wide(0xd800));
        assert!(!MARKER.encode_utf16().any(wide));
    }
    #[test]
    fn keeps_both_ends() {
        let text: Vec<_> = ("漢".repeat(WINDOW) + &"abc".repeat(9000) + "尾")
            .encode_utf16()
            .collect();
        let read =
            |start: usize, n: usize| text[start..start + n].iter().filter(|&&c| wide(c)).count();
        assert_eq!(fit(text.len(), 0, read), 0);
        assert_eq!(fit(text.len(), request_budget(), read), text.len());
        let n = fit(text.len(), 2000, read);
        let kept = [
            &text[..n / 2],
            &MARKER.encode_utf16().collect::<Vec<_>>(),
            &text[text.len() - n.div_ceil(2)..],
        ]
        .concat();
        assert!(tokens(kept.len(), kept.iter().filter(|&&c| wide(c)).count()) <= 2000);
        assert_eq!(kept.last(), text.last());
    }
    #[test]
    fn bounded_candidates() {
        assert!(allow_candidate(39, 5500, 500));
        assert!(!allow_candidate(40, 0, 1));
        assert!(!allow_candidate(39, 5500, 501));
        assert!(!allow_candidate(0, usize::MAX, 2));
    }
}

/// Compute the exact UTF-16 suffix of previous + newline + redacted input.
/// The host copies only that region so a tiny cursor cannot pin a large row.
#[no_mangle]
pub extern "C" fn skip_units(previous: usize, incoming: usize, history: bool) -> usize {
    previous
        .saturating_add(1)
        .saturating_add(incoming)
        .saturating_sub(if history { 8000 } else { 24000 })
}

#[test]
fn tail_crosses_the_separator_at_exact_boundaries() {
    assert_eq!(skip_units(1, 23998, false), 0);
    assert_eq!(skip_units(2, 23999, false), 2);
    assert_eq!(skip_units(3, 24000, false), 4);
    assert_eq!(skip_units(0, 9000, true), 1001);
}

#[no_mangle]
pub extern "C" fn candidate_field_chars() -> usize {
    600
}

// Verdict order at the ABI is environment, workflow, none, unknown.
// Negative results specify invalid verdict, match, or ask in validation order.
#[no_mangle]
pub extern "C" fn classify(
    verdict: i32,
    matched: bool,
    uncertain: bool,
    fresh: bool,
    asked: bool,
    valid_ask: bool,
) -> i32 {
    match verdict {
        0..=3 if !(matched || fresh || uncertain) => -2,
        0..=3 if asked && !valid_ask => -3,
        0 | 1 if uncertain => 3,
        0..=3 => verdict,
        _ => -1,
    }
}

#[test]
fn ambiguous_positive_abstains_only_after_validation() {
    for verdict in -1..=4 {
        let valid = (0..=3).contains(&verdict);
        assert_eq!(
            classify(verdict, false, false, false, true, false),
            if valid { -2 } else { -1 }
        );
        assert_eq!(
            classify(verdict, false, true, false, true, false),
            if valid { -3 } else { -1 }
        );
        assert_eq!(
            classify(verdict, false, true, false, false, false),
            match verdict {
                0 | 1 => 3,
                2 | 3 => verdict,
                _ => -1,
            }
        );
        assert_eq!(
            classify(verdict, true, false, false, true, true),
            if valid { verdict } else { -1 }
        );
    }
}
