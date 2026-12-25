//! Validate the exact standard Base64 representation, including zero pad
//! bits. Decode bounded blocks. The host still validates the PNG.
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
pub(crate) fn decode(text: &[u16], total: usize, last: bool, output: &mut [u8]) -> Option<usize> {
    if text.is_empty()
        || text.len() > total
        || text.len() % 4 != 0
        || total % 4 != 0
        || total > encoded_limit()
    {
        return None;
    }
    let padding = match text {
        [.., 61, 61] if last => 2,
        [.., 61] if last => 1,
        _ => 0,
    };
    if last && total / 4 * 3 - padding > MAX {
        return None;
    }
    let size = text.len() / 4 * 3 - padding;
    if size > output.len() {
        return None;
    }
    let mut out = output[..size].iter_mut();
    for (index, quad) in text.chunks_exact(4).enumerate() {
        let tail = if index * 4 + 4 == text.len() {
            padding
        } else {
            0
        };
        let a = digit(quad[0])? as u8;
        let b = digit(quad[1])? as u8;
        *out.next()? = a << 2 | b >> 4;
        if tail == 2 {
            if b & 15 != 0 {
                return None;
            }
            break;
        }
        let c = digit(quad[2])? as u8;
        *out.next()? = b << 4 | c >> 2;
        if tail == 1 {
            if c & 3 != 0 {
                return None;
            }
            break;
        }
        let d = digit(quad[3])? as u8;
        *out.next()? = c << 6 | d;
    }
    Some(size)
}

#[no_mangle]
pub extern "C" fn decoded_size(total: usize, padding: usize) -> usize {
    if total == 0 || total % 4 != 0 || total > encoded_limit() || padding > 2 {
        return 0;
    }
    let n = total / 4 * 3 - padding;
    if n > MAX {
        0
    } else {
        n
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static BLOCK:RefCell<[u16;UNITS]>=const{RefCell::new([0;UNITS])};}
    thread_local! {static BYTES:RefCell<[u8;UNITS/4*3]>=const{RefCell::new([0;UNITS/4*3])};}
    #[no_mangle]
    pub extern "C" fn output() -> *const u8 {
        BYTES.with_borrow(|b| b.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn scratch() -> *mut u16 {
        BLOCK.with_borrow_mut(|b| b.as_mut_ptr())
    }
    #[no_mangle]
    pub extern "C" fn chunk(n: usize, total: usize, last: bool) -> usize {
        if n > UNITS {
            return 0;
        }
        BLOCK.with_borrow(|block| {
            BYTES.with_borrow_mut(|bytes| decode(&block[..n], total, last, bytes).unwrap_or(0))
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn valid(text: &[u16], total: usize, last: bool) -> bool {
        decode(text, total, last, &mut [0; UNITS]).is_some()
    }

    #[test]
    fn bytes_and_limits() {
        for (s, want) in [
            ("TQ==", &b"M"[..]),
            ("aGVsbG8=", b"hello"),
            ("//8=", &[255, 255]),
            ("+/zz", &[251, 252, 243]),
        ] {
            let input: Vec<_> = s.encode_utf16().collect();
            let mut buf = [0; 7];
            let n = decode(&input, input.len(), true, &mut buf).unwrap();
            assert_eq!(&buf[..n], want);
        }
        assert_eq!(decoded_size(encoded_limit(), 1), MAX);
        assert_eq!(decoded_size(encoded_limit(), 0), 0);
        assert_eq!(decoded_size(3, 0), 0);
        assert_eq!(decoded_size(0, 0), 0);
    }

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
