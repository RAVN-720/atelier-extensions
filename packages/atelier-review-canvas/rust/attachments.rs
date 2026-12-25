//! A shared scratch block is safe only during each synchronous file write.
//! The host owns the carry for each attachment, including across yields.
#[path = "../../../tools/image-base64.rs"]
mod base64;
use std::cell::RefCell;
const CHUNK: usize = 65536;
thread_local! { static INPUT: RefCell<Vec<u8>> = const {RefCell::new(Vec::new())}; }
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
pub extern "C" fn attachment_decode(size: usize, carry: u32) -> u32 {
    INPUT.with_borrow_mut(|data| base64::decode(&mut data[..size], carry))
}

#[test]
fn padding_stops_the_stream_even_inside_a_block() {
    for (chunk, expected) in [
        ("YQ==", "a"),
        ("YWI=", "ab"),
        ("YWJj", "abc"),
        ("YWJjZGU=", "abcde"),
        ("YQ=A", "a"),
        ("YQ==YWJj", "a"),
        ("Y W\nJj", "abc"),
        ("YQ", "a"),
    ] {
        let mut bytes = chunk.as_bytes().to_vec();
        let result = base64::decode(&mut bytes, 0);
        assert_eq!(&bytes[..(result >> 16) as usize], expected.as_bytes());
        assert_eq!(result & 0x8000 != 0, chunk.contains('='));
    }
}
