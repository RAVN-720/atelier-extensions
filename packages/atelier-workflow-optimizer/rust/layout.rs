//! Draft placement uses one-based source indices (zero means new). A line
//! can keep its home even when no translation is needed for its words.
use super::{pair, SAME};
use std::cell::RefCell;
#[derive(Default)]
struct Label {
    forms: [u32; 2],
    promoted: bool,
}
#[derive(Default)]
struct Layout {
    labels: Vec<Label>,
    tokens: u32,
    source: Vec<u32>,
    edited: Vec<u32>,
    words: Vec<usize>,
    homes: Vec<u32>,
    hidden: Vec<i32>,
    sections: [Vec<(u32, u32, u32)>; 2],
}
impl Layout {
    fn line(&mut self, edited: bool, header: bool, word: usize) {
        if word == self.labels.len() {
            self.labels.push(Label::default());
        }
        let token = &mut self.labels[word].forms[usize::from(header)];
        if *token == 0 {
            self.tokens += 1;
            *token = self.tokens;
        }
        if edited {
            self.edited.push(*token);
            self.words.push(word);
        } else {
            self.source.extend([*token, 0]);
        }
    }
    fn resolve(&mut self) {
        let pairing = pair(&self.source, &self.edited, false);
        self.homes = self
            .words
            .iter()
            .map(|&id| if self.labels[id].promoted { SAME } else { 0 })
            .collect();
        let mut kind = vec![false; self.tokens as usize + 1];
        for label in &self.labels {
            kind[label.forms[1] as usize] = true;
        }
        for (i, &code) in pairing
            .iter()
            .skip(1)
            .take(self.source.len() / 2)
            .enumerate()
        {
            if code == 0 {
                continue;
            }
            let j = (code & !SAME) as usize - 1;
            if kind[self.source[2 * i] as usize] == kind[self.edited[j] as usize] {
                self.homes[j] |= (i as u32 + 1) | (code & SAME);
            }
        }
    }
    fn compatible(&mut self) -> bool {
        let [a, b] = &mut self.sections;
        if a.len() != b.len() {
            return false;
        }
        // Stable ties keep sentence, heading and hidden-region input order.
        for stream in [&mut *a, &mut *b] {
            stream.sort_by_key(|entry| entry.0);
        }
        a.iter()
            .zip(b.iter())
            .all(|(x, y)| x.1 == y.1 && x.2 == y.2)
    }
}

thread_local! {
 static LAYOUT:RefCell<Layout>=RefCell::new(Layout::default());
}

#[no_mangle]
pub extern "C" fn heading(edited: bool, header: bool, word: usize) {
    LAYOUT.with_borrow_mut(|l| l.line(edited, header, word))
}
#[no_mangle]
pub extern "C" fn promoted(word: usize) {
    LAYOUT.with_borrow_mut(|l| l.labels[word].promoted = true)
}
#[no_mangle]
pub extern "C" fn headings() {
    LAYOUT.with_borrow_mut(Layout::resolve)
}
#[no_mangle]
pub extern "C" fn line_home(i: usize) -> u32 {
    LAYOUT.with_borrow(|l| l.homes[i])
}
#[no_mangle]
pub extern "C" fn hidden(edited: bool, id: usize) {
    LAYOUT.with_borrow_mut(|l| {
        if id == l.hidden.len() {
            l.hidden.push(0);
        }
        l.hidden[id] += if edited { 1 } else { -1 };
    })
}
#[no_mangle]
pub extern "C" fn hidden_delta() -> u32 {
    LAYOUT.with_borrow(|l| {
        l.hidden.iter().fold(0, |delta, &n| {
            delta
                | if n < 0 {
                    1
                } else if n > 0 {
                    2
                } else {
                    0
                }
        })
    })
}
#[no_mangle]
pub extern "C" fn position(edited: bool, start: u32, kind: u32, index: u32) {
    LAYOUT.with_borrow_mut(|l| {
        let home = if edited && kind == 1 {
            l.homes[index as usize] & !SAME
        } else {
            index
        };
        l.sections[usize::from(edited)].push((start, kind, home));
    })
}
#[no_mangle]
pub extern "C" fn same_homes() -> bool {
    LAYOUT.with_borrow_mut(Layout::compatible)
}

// The usual case follows the text in order with no index at all. On the
// first mismatch, index the remaining positions, never the sentence strings.
// The host verifies full UTF-16 equality even if two keys collide.
#[derive(Default)]
struct Reading {
    buckets: Vec<usize>,
    links: Vec<(u32, usize)>,
    count: usize,
    cursor: usize,
    first: usize,
    missing: usize,
}
impl Reading {
    fn start(&mut self, count: usize) {
        self.buckets.clear();
        self.links.clear();
        self.count = count;
        self.cursor = 0;
        self.first = 0;
        self.missing = 0;
    }
    fn find(&mut self, key: impl Fn(usize) -> u32, eq: impl Fn(usize) -> bool) -> Option<usize> {
        if self.cursor >= self.count {
            return None;
        }
        if eq(self.cursor) {
            return Some(self.cursor);
        }
        if self.buckets.is_empty() {
            let width = (self.count - self.cursor).next_power_of_two();
            self.buckets.resize(width, 0);
            self.links.reserve(self.count - self.cursor);
            for i in (self.cursor..self.count).rev() {
                let h = key(i);
                let bucket = &mut self.buckets[h as usize & (width - 1)];
                self.links.push((h, *bucket));
                *bucket = i + 1;
            }
        }
        let h = key(usize::MAX);
        let mask = self.buckets.len() - 1;
        let head = &mut self.buckets[h as usize & mask];
        while *head != 0 && *head <= self.cursor {
            *head = self.links[self.count - *head].1;
        }
        let mut pos = *head;
        while pos != 0 {
            let (word, next) = self.links[self.count - pos];
            if word == h && eq(pos - 1) {
                return Some(pos - 1);
            }
            pos = next;
        }
        None
    }
    fn expect(&mut self, key: impl Fn(usize) -> u32, eq: impl Fn(usize) -> bool) {
        if let Some(i) = self.find(key, eq) {
            self.cursor = i + 1;
            if self.first == 0 {
                self.first = i + 1;
            }
        } else {
            self.missing += 1;
        }
    }
}
thread_local! {static READING:RefCell<Reading>=RefCell::new(Reading::default());}
#[no_mangle]
pub extern "C" fn begin_reading(count: usize) {
    READING.with_borrow_mut(|r| r.start(count))
}
#[cfg(target_arch = "wasm32")]
fn key(row: usize) -> u32 {
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn unit(row: usize, i: usize) -> u32;
    }
    let length = unsafe { unit(row, usize::MAX) } as usize;
    let mut value = 0x811c9dc5u32;
    for i in 0..length {
        value = (value ^ unsafe { unit(row, i) }).wrapping_mul(0x01000193);
    }
    value ^ (value >> 16)
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn expected() {
    READING.with_borrow_mut(|r| r.expect(key, |i| super::alias(i, 0)))
}
#[no_mangle]
pub extern "C" fn first_match() -> usize {
    READING.with_borrow_mut(|r| std::mem::take(&mut r.first))
}
#[no_mangle]
pub extern "C" fn last_match() -> usize {
    READING.with_borrow(|r| r.cursor)
}
#[no_mangle]
pub extern "C" fn missing() -> usize {
    READING.with_borrow(|r| r.missing)
}

#[test]
fn positions_do_not_cross_hidden_regions() {
    let mut l = Layout::default();
    l.sections = [vec![(1, 0, 1), (2, 2, 0)], vec![(15, 0, 1), (24, 2, 0)]];
    assert!(l.compatible());
    l.sections[1][1].0 = 14;
    assert!(!l.compatible());
}
#[test]
fn changed_kind_and_promoted_lines() {
    let mut l = Layout::default();
    l.line(false, false, 0);
    l.line(false, true, 1);
    l.line(false, false, 2);
    l.line(true, false, 0);
    l.line(true, false, 1);
    l.line(true, false, 3);
    l.labels[3].promoted = true;
    l.resolve();
    assert_eq!(l.homes, [SAME | 1, 0, SAME | 3]);
}
#[test]
fn failure_keeps_search_cursor_even_on_collisions() {
    let mut r = Reading::default();
    let words = [0, 1, 0, 1, 0];
    r.start(words.len());
    for id in [1, 99, 1, 1, 0] {
        r.expect(|_| 3, |i| words[i] == id);
    }
    assert_eq!((r.first, r.cursor, r.missing), (2, 5, 2));
    r.start(words.len());
    for &id in &words {
        r.expect(
            |_| panic!("ordered reading should not build an index"),
            |i| words[i] == id,
        );
    }
    assert_eq!((r.first, r.cursor, r.missing), (1, 5, 0));
}

// Reject a translated draft when hidden content disappeared and a new
// visible sentence or heading has no corresponding position in the source.
// The high bit records any rejected row, the remaining bits count homes.
#[no_mangle]
pub extern "C" fn draft_row(
    state: u32,
    delta: u32,
    same: bool,
    line: bool,
    has_base: bool,
    known: bool,
) -> u32 {
    if delta & 1 != 0 && !known && (!same || !has_base) {
        return state | SAME;
    }
    state + u32::from(!line && has_base)
}

#[no_mangle]
pub extern "C" fn draft_readable(state: u32, delta: u32, original: u32) -> bool {
    state & SAME == 0 && (delta & 2 == 0 || state >= original)
}

#[test]
fn hidden_edits_need_a_home_and_new_hidden_rows_preserve_sentence_count() {
    assert!(!draft_readable(
        draft_row(0, 1, false, false, true, false),
        1,
        1
    ));
    assert!(!draft_readable(
        draft_row(0, 1, true, true, false, false),
        1,
        1
    ));
    assert!(draft_readable(
        draft_row(0, 1, false, true, false, true),
        1,
        1
    ));
    assert!(!draft_readable(
        draft_row(0, 2, false, true, true, true),
        2,
        1
    ));
    assert!(draft_readable(
        draft_row(0, 3, true, false, true, false),
        3,
        1
    ));
}
