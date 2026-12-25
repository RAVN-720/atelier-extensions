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

// Index every occurrence once. A missing word must not consume its
// neighbours. Each occurrence is examined at most once across all cells.
#[derive(Default)]
struct Reading {
    ends: Vec<(usize, usize)>,
    next: Vec<usize>,
    cursor: usize,
    first: usize,
    missing: usize,
}
impl Reading {
    fn push(&mut self, id: usize) {
        if id == self.ends.len() {
            self.ends.push((0, 0));
        }
        self.next.push(0);
        let n = self.next.len();
        let (first, last) = &mut self.ends[id];
        if *last == 0 {
            *first = n;
        } else {
            self.next[*last - 1] = n;
        }
        *last = n;
    }
    fn expect(&mut self, id: usize) {
        if let Some((head, _)) = self.ends.get_mut(id) {
            while *head != 0 && *head <= self.cursor {
                *head = self.next[*head - 1];
            }
            if *head != 0 {
                self.cursor = *head;
                if self.first == 0 {
                    self.first = *head;
                }
                *head = self.next[*head - 1];
                return;
            }
        }
        self.missing += 1;
    }
}
thread_local! {
 static READING:RefCell<Reading>=RefCell::new(Reading::default());
}
#[no_mangle]
pub extern "C" fn clear_reading() {
    READING.with_borrow_mut(|r| {
        r.ends.clear();
        r.next.clear();
        r.first = 0;
        r.cursor = 0;
        r.missing = 0;
    })
}
#[no_mangle]
pub extern "C" fn occurrence(id: usize) {
    READING.with_borrow_mut(|r| r.push(id))
}
#[no_mangle]
pub extern "C" fn expected(id: usize) {
    READING.with_borrow_mut(|r| r.expect(id))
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
fn failure_keeps_search_cursor() {
    let mut r = Reading::default();
    for id in [0, 1, 0, 1, 0] {
        r.push(id);
    }
    for id in [1, 99, 1, 1, 0] {
        r.expect(id);
    }
    assert_eq!((r.first, r.cursor, r.missing), (2, 5, 2));
}
