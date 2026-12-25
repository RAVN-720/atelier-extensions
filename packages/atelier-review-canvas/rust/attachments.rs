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

// Only remember requested subjects, scoped to one current-revision snapshot.
// Zero is missing. A page or section takes precedence over all later matches.
thread_local! {static PAGES:RefCell<Vec<u32>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn anchor_match(slot: usize, page: u32) -> bool {
    PAGES.with_borrow_mut(|pages| {
        if slot >= pages.len() {
            pages.resize(slot + 1, 0);
        }
        if pages[slot] != 0 {
            return false;
        }
        pages[slot] = page;
        true
    })
}
#[no_mangle]
pub extern "C" fn anchor_page(slot: usize) -> u32 {
    PAGES.with_borrow(|pages| pages.get(slot).copied().unwrap_or(0))
}
#[no_mangle]
pub extern "C" fn needs_index(pages: u32, threads: u32) -> bool {
    pages > 1 && threads > 1
}
#[test]
fn overlapping_section_and_page_keep_the_first_page() {
    assert!(!needs_index(1, 10));
    assert!(needs_index(10, 2));
    assert!(anchor_match(3, 1));
    assert!(!anchor_match(3, 2));
    assert_eq!(anchor_page(3), 1);
    assert_eq!(anchor_page(0), 0);
    assert_eq!(anchor_page(5), 0);
}
