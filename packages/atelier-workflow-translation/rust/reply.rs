//! Reply fields use the host's UTF-16 offsets, including lone surrogates.
//! Only the current field crosses the ABI. The adapter wipes it after each call.
use std::cell::RefCell;
thread_local! { static FIELD: RefCell<Vec<u16>> = const {RefCell::new(Vec::new())}; }

#[no_mangle]
pub extern "C" fn reserve_field(n: usize) -> *mut u16 {
    FIELD.with_borrow_mut(|v| {
        v.resize(n, 0);
        v.as_mut_ptr()
    })
}

fn whitespace(c: u16) -> bool {
    matches!(c, 9..=13 | 32 | 160 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

// A run of whitespace containing LF becomes one space. Other internal
// whitespace, including a lone CR, is part of the original translation.
fn normalize(v: &mut [u16]) -> usize {
    let mut written = 0;
    let mut spaces = 0;
    let mut lf = false;
    for i in 0..v.len() {
        let c = v[i];
        if whitespace(c) {
            lf |= c == 10;
            continue;
        }
        if written != 0 && spaces != i {
            if lf {
                v[written] = 32;
                written += 1;
            } else {
                v.copy_within(spaces..i, written);
                written += i - spaces;
            }
        }
        v[written] = c;
        written += 1;
        lf = false;
        spaces = i + 1;
    }
    written
}
#[no_mangle]
pub extern "C" fn normalize_reply() -> usize {
    FIELD.with_borrow_mut(|v| normalize(v))
}

fn row_id(v: &[u16]) -> Option<u32> {
    let (&prefix, digits) = v.split_first()?;
    if prefix != b't' as u16 || digits.is_empty() {
        return None;
    }
    digits.iter().try_fold(0u32, |n, &c| {
        let d = c.checked_sub(48)?;
        if d > 9 {
            return None;
        }
        n.checked_mul(10)?.checked_add(d as u32)
    })
}

#[no_mangle]
pub extern "C" fn reply_index() -> f64 {
    FIELD.with_borrow(|v| row_id(v).map_or(-1., f64::from))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decimal_indices_require_a_complete_id() {
        for (s, expected) in [
            ("t", None),
            ("T1", None),
            ("t00012", Some(12)),
            ("t1\n", None),
            ("t4294967296", None),
            ("t２", None),
        ] {
            assert_eq!(row_id(&s.encode_utf16().collect::<Vec<_>>()), expected);
        }
    }
    #[test]
    fn only_linefeeds_collapse_runs() {
        let mut v = vec![0xfeff, 65, 9, 13, 66, 10, 0x3000, 0xd800, 32, 0x85, 0x2028];
        let n = normalize(&mut v);
        assert_eq!(&v[..n], &[65, 9, 13, 66, 32, 0xd800, 32, 0x85]);
        assert_eq!(normalize(&mut [32, 10, 0xfeff]), 0);
    }
}
