//! One instance per ordered list keeps duplicate numbering local to the report.
//! The host supplies its existing digest, unchanged.
use std::{cell::RefCell, collections::BTreeMap};
thread_local! {
    static SEEN:RefCell<BTreeMap<String,usize>> = const { RefCell::new(BTreeMap::new()) };
    static DATA:RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn normalized(text: &str) -> String {
    let mut result = String::new();
    let mut space = false;
    for c in text.chars() {
        if super::whitespace(c) {
            space = !result.is_empty();
        } else {
            if space {
                result.push(' ');
                space = false;
            }
            result.push(c);
        }
    }
    result
}

fn identity(key: &str, group: &str, title: &str, agent: bool) -> String {
    let key = normalized(key);
    if !key.is_empty() {
        return key;
    }
    if agent {
        normalized(title)
    } else {
        format!("{}\0{}", normalized(group), normalized(title))
    }
}

#[no_mangle]
pub extern "C" fn page_input(size: usize) -> *mut u8 {
    DATA.with_borrow_mut(|buf| {
        buf.resize(size, 0);
        buf.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn page_output() -> *const u8 {
    DATA.with_borrow(|buf| buf.as_ptr())
}
#[no_mangle]
pub extern "C" fn page_identity(key: usize, group: usize, agent: bool) -> usize {
    DATA.with_borrow_mut(|buf| {
        let text = std::str::from_utf8(buf).unwrap();
        let (key, rest) = text.split_at(key);
        let (group, title) = rest.split_at(group);
        *buf = identity(key, group, title, agent).into_bytes();
        buf.len()
    })
}
#[no_mangle]
pub extern "C" fn page_id(agent: bool) -> usize {
    DATA.with_borrow_mut(|buf| {
        let digest = std::str::from_utf8(buf).unwrap();
        let prefix = if agent { "a-" } else { "p-" };
        let mut id = format!("{}{}", prefix, digest.chars().take(12).collect::<String>());
        let n = SEEN.with_borrow_mut(|seen| {
            let n = seen.entry(id.clone()).or_default();
            *n += 1;
            *n
        });
        if n > 1 {
            id.push_str(&format!("-{n}"));
        }
        *buf = id.into_bytes();
        buf.len()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalized_keys_and_fallback() {
        assert_eq!(identity("\u{feff}a\t b ", "g", "t", false), "a b");
        assert_eq!(identity("", "g\u{85}", " t ", false), "g\u{85}\0t");
        assert_eq!(identity(" ", "g", " t ", true), "t");
    }
    #[test]
    fn numbered_digest_collisions() {
        for (agent, want) in [
            (false, "p-0123456789ab"),
            (false, "p-0123456789ab-2"),
            (true, "a-0123456789ab"),
        ] {
            DATA.with_borrow_mut(|buf| *buf = b"0123456789abc".to_vec());
            page_id(agent);
            DATA.with_borrow(|buf| assert_eq!(buf, want.as_bytes()));
        }
    }
}
