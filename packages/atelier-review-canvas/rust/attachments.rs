//! One scratch block, reused for the duration of a synchronous file write.
//! The host verifies image ownership and supplies standard base64. Reject an
//! unfamiliar encoding before writing this block so older host formats can
//! use the original Node decoding behavior from this quartet boundary.
use std::cell::RefCell;
const CHUNK: usize = 65536;
thread_local! { static INPUT: RefCell<Vec<u8>> = const {RefCell::new(Vec::new())}; }
const INVALID: u8 = 255;
const TABLE: [u8; 256] = {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut table = [INVALID; 256];
    let mut n = 0;
    while n < 64 {
        table[alphabet[n] as usize] = n as u8;
        n += 1;
    }
    table
};

fn decode(bytes: &mut [u8], last: bool) -> Option<usize> {
    if bytes.len() % 4 != 0 {
        return None;
    }
    let mut padding = 0;
    if last {
        for byte in bytes.iter_mut().rev().take(2) {
            if *byte != b'=' {
                break;
            }
            *byte = b'A';
            padding += 1;
        }
    }
    let mut at = 0;
    let mut out = 0;
    while at < bytes.len() {
        let a = TABLE[bytes[at] as usize];
        let b = TABLE[bytes[at + 1] as usize];
        let c = TABLE[bytes[at + 2] as usize];
        let d = TABLE[bytes[at + 3] as usize];
        if a | b | c | d == INVALID {
            return None;
        }
        bytes[out] = (a << 2) | (b >> 4);
        bytes[out + 1] = (b << 4) | (c >> 2);
        bytes[out + 2] = (c << 6) | d;
        at += 4;
        out += 3;
    }
    Some(out - padding)
}

#[no_mangle]
pub extern "C" fn attachment_size() -> usize {
    CHUNK
}
#[no_mangle]
pub extern "C" fn attachment_input() -> *mut u8 {
    INPUT.with_borrow_mut(|data| {
        data.resize(CHUNK, 0);
        data.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn attachment_decode(size: usize, last: bool) -> i32 {
    INPUT.with_borrow_mut(|data| {
        data.get_mut(..size)
            .and_then(|bytes| decode(bytes, last))
            .map_or(-1, |len| len as i32)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn padding_belongs_only_at_the_end() {
        for (chunk, expected) in [
            ("YQ==", "a"),
            ("YWI=", "ab"),
            ("YWJj", "abc"),
            ("YWJjZGU=", "abcde"),
        ] {
            let mut bytes = chunk.as_bytes().to_vec();
            let len = decode(&mut bytes, true).unwrap();
            assert_eq!(&bytes[..len], expected.as_bytes());
        }
        for bad in ["a", "YQ=A", "=WJj", "YQ==YWJj", "?WJj"] {
            assert_eq!(decode(&mut bad.as_bytes().to_vec(), true), None);
        }
        assert_eq!(decode(&mut b"YQ==".to_vec(), false), None);
        assert_eq!(attachment_decode(CHUNK + 1, true), -1);
    }
}
