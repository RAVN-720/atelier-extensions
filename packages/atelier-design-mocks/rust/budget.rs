//! Numeric limits shared by proposals, direct uploads and previews.
//! Byte buffers, decoding and approval remain in the host.
#![cfg_attr(target_arch = "wasm32", no_std)]
const IMAGE: u32 = 10 * 1024 * 1024;
const COUNT: u32 = 8;
const ROWS: u32 = 64;
const FORM: u32 = 7 * 1024 * 1024;
const PREVIEW: u32 = 160 * 1024;
#[no_mangle]
pub extern "C" fn image_limit() -> u32 {
    IMAGE
}
#[no_mangle]
pub extern "C" fn preview_limit() -> u32 {
    PREVIEW
}
#[no_mangle]
pub extern "C" fn next_count(total: u32, length: u32) -> u32 {
    let sum = total.saturating_add(length);
    if length > 0 && sum <= COUNT {
        sum
    } else {
        0
    }
}
#[no_mangle]
pub extern "C" fn capacity(current: u32, adding: u32) -> bool {
    current.saturating_add(adding) <= ROWS
}
#[no_mangle]
pub extern "C" fn dimensions(width: f64, height: f64) -> bool {
    width.is_finite()
        && height.is_finite()
        && width > 0.
        && height > 0.
        && width * height <= 40_000_000.
}
#[no_mangle]
pub extern "C" fn encoded(bytes: u32) -> u32 {
    bytes.div_ceil(3).saturating_mul(4)
}
#[no_mangle]
pub extern "C" fn share(total: u32, count: u32) -> u32 {
    if total <= FORM || count == 0 || count > COUNT {
        0
    } else {
        (FORM * 3) / (count * 4)
    }
}
#[no_mangle]
pub extern "C" fn cacheable(bytes: u32) -> bool {
    bytes <= PREVIEW
}
#[cfg(all(target_arch = "wasm32", not(test)))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limits() {
        assert_eq!(next_count(7, 1), 8);
        assert_eq!(next_count(7, 2), 0);
        assert_eq!(next_count(1, u32::MAX), 0);
        assert!(capacity(63, 1));
        assert!(!capacity(63, 2));
    }
    #[test]
    fn sizes() {
        assert_eq!(encoded(1), 4);
        assert_eq!(encoded(2), 4);
        assert_eq!(encoded(3), 4);
        assert_eq!(encoded(4), 8);
        assert_eq!(share(FORM, 2), 0);
        assert_eq!(share(FORM + 1, 8), 688128);
        assert!(cacheable(PREVIEW));
        assert!(!cacheable(PREVIEW + 1));
    }
    #[test]
    fn pixels() {
        assert!(dimensions(8000., 5000.));
        assert!(!dimensions(8001., 5000.));
        assert!(!dimensions(-1., 1.));
        assert!(!dimensions(f64::NAN, 1.));
    }
}
// Count the same alphabet as the host decoder, including URL-safe symbols.
// A negative result marks the end of the stream (padding or oversize).
const CHUNK: usize = 16384;
static mut CHARS: [u8; CHUNK] = [0; CHUNK];
#[no_mangle]
pub extern "C" fn input_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(CHARS).cast()
}
#[no_mangle]
pub extern "C" fn input_limit() -> usize {
    CHUNK
}

fn count(mut digits: i32, data: &[u8]) -> i32 {
    for &byte in data {
        match byte {
            b'=' => return !digits,
            _ if sextet(byte).is_some() => {
                digits += 1;
                if digits > (IMAGE * 4 / 3 + 1) as i32 {
                    return !digits;
                }
            }
            _ => {}
        }
    }
    digits
}

#[no_mangle]
pub extern "C" fn count_digits(digits: i32, len: usize) -> i32 {
    if digits < 0 || digits > (IMAGE * 4 / 3 + 1) as i32 || len > CHUNK {
        return -1;
    }
    // The import-free instance has a single synchronous caller. Its scratch
    // space is never exposed to image decoders or asynchronous operations.
    count(digits, unsafe {
        core::slice::from_raw_parts(input_ptr(), len)
    })
}

#[no_mangle]
pub extern "C" fn image_size(digits: i32) -> u32 {
    let n = if digits < 0 { !digits } else { digits } as u32;
    let size = n.saturating_mul(3) / 4;
    if size > IMAGE {
        0
    } else {
        size
    }
}

#[test]
fn ignored_bytes_padding_and_partial_quartets() {
    assert_eq!(image_size(count(0, b"=AAAA")), 0);
    assert_eq!(image_size(count(0, b"Zg")), 1);
    assert_eq!(image_size(count(0, b"a+/_-\n#x==rest")), 4);
    for i in 0..8 {
        let digits = encoded(IMAGE) as i32 - 4 + i;
        let n = (digits as u32) * 3 / 4;
        assert_eq!(image_size(digits), if n > IMAGE { 0 } else { n });
        assert_eq!(image_size(!digits), image_size(digits));
    }
    assert_eq!(image_size(count((IMAGE * 4 / 3) as i32, b"XY")), 0);
}
#[path = "../../../tools/image-base64.rs"]
mod base64;
use base64::{decode, sextet};
#[no_mangle]
pub extern "C" fn decode_chunk(carry: u32, len: usize) -> u32 {
    if len > CHUNK {
        return 0;
    }
    // Same exclusive synchronous scratch space as the length pass.
    decode(
        unsafe { core::slice::from_raw_parts_mut(input_ptr(), len) },
        carry,
    )
}

// Inputs are host values and lengths, never user text or image contents.
#[no_mangle]
pub extern "C" fn field(
    missing: bool,
    is_text: bool,
    optional: bool,
    length: usize,
    limit: usize,
    control: bool,
) -> u32 {
    if missing || (is_text && optional && length == 0) {
        return if optional { 0 } else { 1 };
    }
    if !is_text || length == 0 || length > limit || control {
        2
    } else {
        3
    }
}

#[no_mangle]
pub extern "C" fn preview_capacity(n: usize) -> bool {
    n <= CACHE_ENTRIES
}

#[no_mangle]
pub extern "C" fn detach(length: u32, allocation: f64) -> bool {
    cacheable(length) && allocation > PREVIEW as f64
}

#[no_mangle]
pub extern "C" fn resize_step(preview: bool, index: usize) -> u32 {
    let sizes = if preview {
        [960, 720, 480, 0]
    } else {
        [2400, 1800, 1400, 1000]
    };
    sizes.get(index).copied().unwrap_or_default()
}
#[test]
fn policy_limits() {
    assert_eq!(field(true, false, true, 0, 160, false), 0);
    assert_eq!(field(true, false, false, 0, 160, false), 1);
    assert_eq!(field(false, true, false, 0, 160, false), 2);
    assert_eq!(field(false, true, true, 160, 160, false), 3);
    assert_eq!(field(false, true, true, 160, 160, true), 2);
    assert!(preview_capacity(48));
    assert!(!preview_capacity(49));
    assert!(detach(50, 200000.));
    assert!(!detach(PREVIEW + 1, 200000.));
    assert_eq!(resize_step(true, 2), 480);
    assert_eq!(resize_step(true, 3), 0);
    assert_eq!(resize_step(false, 3), 1000);
}

const CACHE_ENTRIES: usize = 48;

// The iframe uses static limits and the shared Rust read transitions.
// Restrict history to previews even if the host returns an original.
#[cfg(not(any(test, target_arch = "wasm32")))]
fn main() {
    println!(
        r#"{{"tasks":32,"images":{},"encodedPreview":{}}}"#,
        CACHE_ENTRIES,
        encoded(PREVIEW)
    );
}
