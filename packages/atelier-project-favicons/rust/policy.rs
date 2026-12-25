//! URL parsing and DNS remain with the host. Rust checks literal addresses and
//! scans page-declared icon links at UTF-16 offsets.
mod addresses;
mod ranking;
mod sources;
use std::cell::RefCell;
type Text<'a> = &'a [u16];
fn ws(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
fn trim(t: Text, mut start: usize, mut end: usize) -> (usize, usize) {
    while start < end && ws(t[start]) {
        start += 1;
    }
    while end > start && ws(t[end - 1]) {
        end -= 1;
    }
    (start, end)
}
fn matches(t: Text, b: &[u8]) -> bool {
    t.len() == b.len()
        && t.iter()
            .zip(b)
            .all(|(&c, &a)| c <= 127 && (c as u8).eq_ignore_ascii_case(&a))
}
fn word(c: u16) -> bool {
    matches!(c,48..=57|65..=90|95|97..=122)
}
fn spaces(t: Text, mut pos: usize) -> usize {
    while pos < t.len() && ws(t[pos]) {
        pos += 1;
    }
    pos
}
fn attr(t: Text, key: &[u8]) -> Option<(usize, usize)> {
    for i in 0..t.len().saturating_sub(key.len()) {
        if (i > 0 && word(t[i - 1])) || !matches(&t[i..i + key.len()], key) {
            continue;
        }
        let eq = spaces(t, i + key.len());
        if t.get(eq) != Some(&61) {
            continue;
        }
        let begin = spaces(t, eq + 1);
        let Some(&c) = t.get(begin) else {
            continue;
        };
        if matches!(c, 34 | 39) {
            if let Some(len) = t[begin + 1..].iter().position(|&x| x == c) {
                return Some(trim(t, begin + 1, begin + 1 + len));
            }
        } else {
            let mut end = begin;
            while end < t.len() && !ws(t[end]) && !matches!(t[end], 34 | 39 | 62) {
                end += 1;
            }
            if end > begin {
                return Some((begin, end));
            }
        }
    }
    None
}
fn accepted(rel: Text) -> bool {
    [
        b"icon".as_slice(),
        b"apple-touch-icon",
        b"apple-touch-icon-precomposed",
        b"mask-icon",
    ]
    .iter()
    .any(|key| matches(rel, key))
        || (rel.len() >= 13
            && matches(&rel[..8], b"shortcut")
            && ws(rel[8])
            && matches(&rel[spaces(rel, 8)..], b"icon"))
}
fn size_score(sizes: Text) -> i32 {
    if matches(sizes, b"any") {
        return 1;
    }
    let mut best = 0;
    for token in sizes.split(|&c| ws(c)) {
        let Some(x) = token.iter().position(|&c| matches!(c, 88 | 120)) else {
            continue;
        };
        if x == 0
            || x + 1 == token.len()
            || !token[..x]
                .iter()
                .chain(&token[x + 1..])
                .all(|&c| matches!(c, 48..=57))
        {
            continue;
        }
        let width = token[..x]
            .iter()
            .fold(0i32, |n, &c| (n * 10 + c as i32 - 48).min(163));
        best = best.max(width);
    }
    if best > 0 {
        100 - (best - 64).abs().min(99)
    } else {
        20
    }
}
fn scan_links(t: Text, mut emit: impl FnMut(usize, usize, i32)) {
    let mut pos = 0;
    while pos + 5 < t.len() {
        let start = pos;
        pos += 1;
        if t[start] != 60 || !matches(&t[pos..pos + 4], b"link") || word(t[pos + 4]) {
            continue;
        }
        let Some(len) = t[pos + 4..].iter().position(|&c| c == 62) else {
            break;
        };
        pos += 5 + len;
        let tag = &t[start..pos];
        let Some((a, b)) = attr(tag, b"rel") else {
            continue;
        };
        let rel = &tag[a..b];
        if !accepted(rel) {
            continue;
        }
        let Some((left, right)) = attr(tag, b"href") else {
            continue;
        };
        if left == right {
            continue;
        }
        let sizes = attr(tag, b"sizes").map_or(&[][..], |(i, j)| &tag[i..j]);
        let mask = if matches(rel, b"mask-icon") { 50 } else { 0 };
        emit(start + left, start + right, size_score(sizes) - mask);
    }
}
thread_local! {static INPUT:RefCell<Vec<u16>>=const{RefCell::new(vec![])};}
#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut u16 {
    INPUT.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.resize(n, 0);
        buf.as_mut_ptr()
    })
}
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn emit(start: usize, end: usize, score: i32);
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn scan() {
    INPUT.with(|cell| scan_links(&cell.borrow(), |a, b, score| unsafe { emit(a, b, score) }))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn results(s: &str) -> Vec<(String, i32)> {
        let text: Vec<_> = s.encode_utf16().collect();
        let mut out = vec![];
        scan_links(&text, |a, b, score| {
            out.push((String::from_utf16(&text[a..b]).unwrap(), score))
        });
        out
    }
    #[test]
    fn ranking() {
        assert_eq!(results("🌕 <LINK rel='shortcut  ICON' href=' 😀.png ' sizes='32x32 64X64'><link rel=mask-icon href=a sizes=any>"),[("😀.png".into(),100),("a".into(),-49)]);
    }
    #[test]
    fn boundary() {
        assert_eq!(results("<linkage rel=icon href=test><link rel=icon href=ok sizes=16x16><link rel=icon href=x"),[("ok".into(),52)]);
    }
    #[test]
    fn oversized() {
        assert_eq!(
            results("<link rel=icon href=test sizes=99999999999999999999x3>"),
            [("test".into(), 1)]
        );
    }
}
