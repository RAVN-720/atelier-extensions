//! Count non-overlapping matches in a UTF-16 stream. Buffer only the search
//! term and a KMP failure table. Runs of whitespace can span host chunks.
use std::cell::RefCell;
use std::collections::BTreeSet;

pub(super) fn space(c: u32) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
#[derive(Default)]
struct Search {
    needle: Vec<u32>,
    fallback: Vec<usize>,
    seen: bool,
    pending: bool,
    exact: bool,
    matched: usize,
    total: u32,
}
impl Search {
    fn new(words: &[u32], exact: bool) -> Self {
        let mut s = Search {
            exact,
            ..Default::default()
        };
        let mut blank = false;
        for &c in words {
            if !exact && space(c) {
                blank = true;
                continue;
            }
            if blank && !s.needle.is_empty() {
                s.needle.push(32)
            }
            s.needle.push(c);
            blank = false;
        }
        if s.needle.is_empty() {
            s.total = 1
        }
        s.fallback.resize(s.needle.len(), 0);
        for i in 1..s.needle.len() {
            let mut n = s.fallback[i - 1];
            while n > 0 && s.needle[i] != s.needle[n] {
                n = s.fallback[n - 1]
            }
            s.fallback[i] = n + usize::from(s.needle[i] == s.needle[n]);
        }
        s
    }
    fn push(&mut self, c: u32) {
        while self.matched > 0 && self.needle[self.matched] != c {
            self.matched = self.fallback[self.matched - 1]
        }
        self.matched += usize::from(self.needle[self.matched] == c);
        if self.matched == self.needle.len() {
            self.total += 1;
            self.matched = 0
        }
    }
    fn feed(&mut self, chunk: &[u32]) -> u32 {
        if !self.needle.is_empty() {
            for &c in chunk {
                if !self.exact && space(c) {
                    self.pending = self.seen;
                    continue;
                }
                if self.pending {
                    self.push(32);
                    self.pending = false
                }
                self.seen = true;
                self.push(c);
            }
        }
        self.total
    }
}
thread_local! {static SCAN:RefCell<Search>=RefCell::new(Search::default());}
#[no_mangle]
pub extern "C" fn start(exact: bool) {
    super::BUFFER.with_borrow(|buf| SCAN.with_borrow_mut(|state| *state = Search::new(buf, exact)))
}
#[no_mangle]
pub extern "C" fn feed(last: bool) -> u32 {
    super::BUFFER.with_borrow(|buf| {
        SCAN.with_borrow_mut(|state| {
            let count = state.feed(buf);
            if last {
                *state = Search::default()
            }
            count
        })
    })
}

// A translation can contain multiple sentences. Greedily retain the longest
// unchanged run within the same eight-sentence window as the reader.
pub fn draft(data: &[u32]) -> Option<Vec<u32>> {
    let (&n, data) = data.split_first()?;
    let (&len, data) = data.split_first()?;
    let (ranges, data) = data.split_at_checked((n as usize).checked_mul(2)?)?;
    let (text, mut data) = data.split_at_checked(len as usize)?;
    let mut known = BTreeSet::new();
    while let Some((&size, tail)) = data.split_first() {
        let (sentence, rest) = tail.split_at_checked(size as usize)?;
        known.insert(sentence);
        data = rest;
    }
    let mut at = 0;
    let mut ends = Vec::new();
    while at < n as usize {
        let start = ranges[at * 2] as usize;
        let mut last = at;
        for end in at + 1..(at + 8).min(n as usize) {
            let part = text.get(start..ranges[end * 2 + 1] as usize)?;
            if known.contains(part) {
                last = end
            }
        }
        ends.push(last as u32);
        at = last + 1;
    }
    Some(ends)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn units(text: &str) -> Vec<u32> {
        text.encode_utf16().map(u32::from).collect()
    }
    #[test]
    fn every_boundary() {
        for (text, needle, exact, result) in [
            ("  a  b\na\u{feff}\u{a0}b ", " a\tb ", false, 2),
            ("A\nB", "A B", true, 0),
            ("aaaaaaa", "aa", false, 3),
            ("abababaaa", "ababaa", false, 1),
            ("🧪🧪🧪", "🧪", false, 3),
            ("", " ", false, 1),
        ] {
            let text = units(text);
            for i in 0..=text.len() {
                let mut s = Search::new(&units(needle), exact);
                s.feed(&text[..i]);
                assert_eq!(s.feed(&text[i..]), result)
            }
        }
    }
    #[test]
    fn longest_known() {
        let input = [
            4, 4, 0, 1, 1, 2, 2, 3, 3, 4, 65, 66, 67, 68, 2, 65, 66, 3, 65, 66, 67,
        ];
        assert_eq!(draft(&input), Some(vec![2, 3]));
        assert!(draft(&input[..input.len() - 1]).is_none())
    }
}

// Six words per active edit: from, to, original slot, previous and next
// source units, last replacement unit (plus one, zero means deletion).
// Slot breaks ties without allocating a second set of edits for stable sort.
pub fn compose(data: &mut [u32]) -> bool {
    let (rows, tail) = data.as_chunks_mut::<6>();
    if !tail.is_empty() {
        return false;
    }
    rows.sort_unstable_by_key(|row| (row[0], row[2]));
    let mut cursor = 0;
    let mut trailing_space = false;
    for [from, to, _, left, right, replacement] in rows {
        if *from > cursor {
            trailing_space = space(*left);
        }
        if *replacement != 0 {
            trailing_space = space(*replacement - 1);
        } else if trailing_space && space(*right) {
            *to = to.saturating_add(1);
        }
        cursor = *to;
    }
    true
}

#[test]
fn compose_keeps_ties_and_collapses_only_one_adjacent_space() {
    let mut rows = [
        3, 4, 2, 0, 32, 0,
        1, 3, 1, 0, 0xfeff, 0,
        1, 1, 0, 0, 0, 0x3000 + 1,
    ];
    assert!(compose(&mut rows));
    assert_eq!(rows, [
        1, 1, 0, 0, 0, 0x3000 + 1,
        1, 4, 1, 0, 0xfeff, 0,
        3, 5, 2, 0, 32, 0,
    ]);
    assert!(!compose(&mut rows[1..]));
}
