//! Scan every possible JSON opening in a single reverse pass. Each closing
//! bracket stores a link to the remaining unmatched closers on its right.
//! A quote can jump back to the saved links after its next unescaped quote,
//! even when scanning an opening inside prose or a malformed JSON string.
//! The host parses candidates in the original order and keeps valid JSON.
const LINK: u32 = 1 << 31;
const SQUARE: u32 = 91;
const CURLY: u32 = 123;
const QUOTE: u32 = 34;
const SLASH: u32 = 92;

fn scan(text: &mut [u32], open: u32) {
    // The high bit marks a link. A nonzero head encodes a one-based
    // position and the kind of closing bracket expected at that position.
    assert!(text.len() < (LINK as usize >> 1));
    let mut head = 0;
    let mut after_quote = 0;
    for i in (0..text.len()).rev() {
        let ch = text[i];
        text[i] = 0;
        match ch {
            93 | 125 => {
                text[i] = head | LINK;
                head = (((i + 1) as u32) << 1) | u32::from(ch == 125);
            }
            SQUARE | CURLY => {
                if head == 0 || (head & 1) != u32::from(ch == CURLY) {
                    head = 0;
                    continue;
                }
                let end = head >> 1;
                if ch == open {
                    text[i] = end
                }
                head = text[end as usize - 1] & !LINK;
            }
            QUOTE => {
                let saved = head;
                head = after_quote;
                let mut j = i;
                while j > 0 && text[j - 1] == SLASH {
                    j -= 1;
                }
                if (i - j) % 2 == 0 {
                    after_quote = saved
                }
            }
            _ => {}
        }
    }
}

#[cfg(target_arch = "wasm32")]
thread_local! { static ROW:std::cell::RefCell<Vec<u32>>=const{std::cell::RefCell::new(Vec::new())}; }

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u32 {
    ROW.with(|row| {
        let mut row = row.borrow_mut();
        row.resize(len, 0);
        row.as_mut_ptr()
    })
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn index(len: usize, open: u32) {
    ROW.with(|row| scan(&mut row.borrow_mut()[..len], open))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn candidates(text: &str, open: u32) -> Vec<(usize, u32)> {
        let mut row: Vec<_> = text.encode_utf16().map(u32::from).collect();
        scan(&mut row, open);
        row.into_iter()
            .enumerate()
            .filter(|&(_, v)| v > 0 && v < LINK)
            .collect()
    }
    #[test]
    fn quotes_and_nested_values() {
        assert_eq!(candidates(r#"["]"]"#, SQUARE), [(0, 5)]);
        assert_eq!(candidates(r#"["\"]"]"#, SQUARE), [(0, 7)]);
        assert_eq!(candidates("🚀[{}[]]", SQUARE), [(2, 8), (5, 7)]);
        assert_eq!(candidates("🚀[{}[]]", CURLY), [(3, 5)]);
    }
    #[test]
    fn local_errors_do_not_consume_later_candidates() {
        assert_eq!(candidates("[{] [1] [", SQUARE), [(4, 7)]);
        assert_eq!(candidates("[\"[1]", SQUARE), [(2, 5)]);
        assert_eq!(candidates("[\"{}\"]", CURLY), [(2, 4)]);
    }
    #[test]
    fn deep_and_incomplete_without_recursion() {
        let prefix = "[".repeat(150_000);
        assert!(candidates(&prefix, SQUARE).is_empty());
        assert_eq!(
            candidates(&(prefix + &"]".repeat(150_000)), SQUARE).len(),
            150_000
        );
    }
}
