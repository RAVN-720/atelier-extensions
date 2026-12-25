//! Validate the exact standard Base64 representation, including zero pad
//! bits. The host decodes only after this check and still validates the PNG.
const MAX: usize = 20 * 1024 * 1024;
const UNITS: usize = 8192;
#[no_mangle]
pub extern "C" fn limit() -> usize {
    MAX
}
#[no_mangle]
pub extern "C" fn capacity() -> usize {
    UNITS
}
#[no_mangle]
pub extern "C" fn encoded_limit() -> usize {
    MAX.div_ceil(3) * 4
}
fn digit(unit: u16) -> Option<u16> {
    Some(match unit {
        65..=90 => unit - 65,
        97..=122 => unit - 97 + 26,
        48..=57 => unit - 48 + 52,
        43 => 62,
        47 => 63,
        _ => return None,
    })
}
// Blocks start on a four-character boundary. Only the last may be padded.
fn valid(text: &[u16], total: usize, last: bool) -> bool {
    if text.is_empty()
        || text.len() > total
        || text.len() % 4 != 0
        || total % 4 != 0
        || total > encoded_limit()
    {
        return false;
    }
    let padding = match text {
        [.., 61, 61] if last => 2,
        [.., 61] if last => 1,
        _ => 0,
    };
    if last && total / 4 * 3 - padding > MAX {
        return false;
    }
    let data = &text[..text.len() - padding];
    let bits = match padding {
        2 => 15,
        1 => 3,
        _ => 0,
    };
    digit(*data.last().unwrap()).is_some_and(|x| x & bits == 0)
        && data.iter().all(|&unit| digit(unit).is_some())
}
#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static BLOCK:RefCell<[u16;UNITS]>=const{RefCell::new([0;UNITS])};}
    #[no_mangle]
    pub extern "C" fn scratch() -> *mut u16 {
        BLOCK.with_borrow_mut(|b| b.as_mut_ptr())
    }
    #[no_mangle]
    pub extern "C" fn check(n: usize, total: usize, last: bool) -> bool {
        BLOCK.with_borrow(|block| n <= UNITS && valid(&block[..n], total, last))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn check(s: &str) -> bool {
        let text: Vec<_> = s.encode_utf16().collect();
        valid(&text, text.len(), true)
    }
    #[test]
    fn canonical() {
        for s in ["AA==", "AQ==", "//8=", "TQ==", "TG8=", "aGVsbG8=", "+/zz"] {
            assert!(check(s));
        }
        for s in [
            "", "AA", "AA\n=", "A===", "AB==", "AAB=", "AA=A", "AA==AAAA", "_+//", "ŁAAA",
        ] {
            assert!(!check(s));
        }
    }
    #[test]
    fn padding_and_size() {
        let end = encoded_limit();
        assert!(valid(&[65, 65, 65, 61], end, true));
        assert!(!valid(&[65, 65, 65, 65], end, true));
        assert!(!valid(&[65, 65, 65, 61], end, false));
        assert!(valid(&[65; UNITS], end, false));
    }
}
