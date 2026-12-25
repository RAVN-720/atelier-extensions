//! Parse canvas message addresses in order, excluding code and email addresses.
//! Masking a span with spaces keeps the same word boundaries as one replacement
//! space, including inline spans that cross a multi-line fence.
use std::{cell::RefCell, collections::BTreeSet};

fn mask(body: &mut [u8]) {
    let mut i = 0;
    while i < body.len() {
        if body[i..].starts_with(b"```") {
            let start = i;
            i += 3;
            while i < body.len() && !body[i..].starts_with(b"```") {
                i += 1;
            }
            i = (i + 3).min(body.len());
            body[start..i].fill(b' ');
        } else {
            i += 1;
        }
    }
    let mut quote = None;
    for i in 0..body.len() {
        match body[i] {
            b'\n' => quote = None,
            b'`' => {
                if let Some(start) = quote.take() {
                    body[start..=i].fill(b' ');
                } else {
                    quote = Some(i);
                }
            }
            _ => {}
        }
    }
}

fn lead(c: char) -> bool {
    matches!(c, '(' | '（' | '，' | ',' | '。' | ':' | '：') || super::whitespace(c)
}

fn parse(body: &mut [u8]) -> usize {
    if body.contains(&b'`') {
        mask(body);
    }
    body.make_ascii_lowercase();
    let Ok(text) = std::str::from_utf8(body) else {
        return 0;
    };
    let mut seen = BTreeSet::new();
    let mut ranges = Vec::new();
    for (at, _) in text.match_indices('@') {
        if at > 0 && !text[..at].ends_with(lead) {
            continue;
        }
        let start = at + 1;
        let n = body[start..]
            .iter()
            .take(25)
            .take_while(|&&c| c.is_ascii_alphanumeric() || c == b'-')
            .count();
        if (2..=24).contains(&n) && seen.insert(&body[start..start + n]) {
            ranges.push(start..start + n);
        }
    }
    drop(seen);
    // A comma replaces each subsequent @, so output never overtakes input.
    let mut length = 0;
    for range in ranges {
        if length != 0 {
            body[length] = b',';
            length += 1;
        }
        let n = range.len();
        body.copy_within(range, length);
        length += n;
    }
    length
}

thread_local! { static INPUT: RefCell<Vec<u8>> = const {RefCell::new(Vec::new())}; }

#[no_mangle]
pub extern "C" fn mention_input(size: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|body| {
        body.resize(size, 0);
        body.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn mentions() -> usize {
    INPUT.with_borrow_mut(|body| parse(body))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn handles(s: &str) -> String {
        let mut body = s.as_bytes().to_vec();
        let n = parse(&mut body);
        String::from_utf8(body[..n].to_vec()).unwrap()
    }
    #[test]
    fn delimiters_and_lengths() {
        assert_eq!(
            handles("@AB x@no @ab，@Yo-Yo：@x @0123456789012345678901234\u{feff}@ZZ\u{85}@skip"),
            "ab,yo-yo,zz"
        );
    }
    #[test]
    fn code_blocks_and_inline() {
        assert_eq!(
            handles("@one` @no ```\n@no``` @more`@two ``` @unfinished"),
            "one,two"
        );
        assert_eq!(handles("` @aa\n @bb ` @cc ` @dd"), "aa,bb,dd");
    }
}
