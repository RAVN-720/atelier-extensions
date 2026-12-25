//! Match workflow exits over JS UTF-16 units. Build the failure links once
//! per score, then keep the first eligible value in workflow insertion order.
use std::{
    cell::RefCell,
    collections::{BTreeMap, VecDeque},
};

const NONE: usize = usize::MAX;

#[derive(Default)]
struct Node {
    fail: usize,
    suffix: usize,
    terminal: Option<Match>,
}
struct Match {
    index: usize,
    length: usize,
    identifier: bool,
}

fn word(c: Option<&u16>) -> bool {
    matches!(c, Some(45 | 48..=57 | 65..=90 | 95 | 97..=122))
}
impl Match {
    fn eligible(&self, text: &[u16], end: usize) -> bool {
        let before = text.get((end - self.length).wrapping_sub(1));
        let after = text.get(end);
        if self.identifier {
            !word(before) && !word(after)
        } else {
            matches!(before, Some(34 | 96 | 0x300c)) && matches!(after, Some(34 | 96 | 0x300d))
        }
    }
}

struct Index {
    nodes: Vec<Node>,
    edges: BTreeMap<(usize, u16), usize>,
}
impl Index {
    fn new() -> Self {
        Self {
            nodes: vec![Node::default()],
            edges: BTreeMap::new(),
        }
    }
    fn add(&mut self, units: &[u16], index: usize, current: bool) {
        let mut state = 0;
        for &unit in units {
            state = *self.edges.entry((state, unit)).or_insert_with(|| {
                self.nodes.push(Node::default());
                self.nodes.len() - 1
            });
        }
        // A value from the current step still disqualifies another owner.
        let slot = &mut self.nodes[state].terminal;
        *slot = Some(Match {
            index: if current || slot.is_some() {
                NONE
            } else {
                index
            },
            length: units.len(),
            identifier: units.iter().any(|u| matches!(u, 45 | 95)),
        });
    }
    fn follow(&self, mut state: usize, unit: u16) -> usize {
        loop {
            if let Some(&next) = self.edges.get(&(state, unit)) {
                return next;
            }
            if state == 0 {
                return 0;
            }
            state = self.nodes[state].fail;
        }
    }
    fn seal(&mut self) {
        let mut queue = VecDeque::from([0]);
        while let Some(state) = queue.pop_front() {
            for (&(_, unit), &next) in self.edges.range((state, 0)..=(state, u16::MAX)) {
                let fail = if state == 0 {
                    0
                } else {
                    self.follow(self.nodes[state].fail, unit)
                };
                self.nodes[next].fail = fail;
                self.nodes[next].suffix = if self.nodes[fail].terminal.is_some() {
                    fail
                } else {
                    self.nodes[fail].suffix
                };
                queue.push_back(next);
            }
        }
    }
    fn find(&self, text: &[u16]) -> usize {
        let (mut best, mut state) = (NONE, 0);
        for (at, &unit) in text.iter().enumerate() {
            state = self.follow(state, unit);
            let mut candidate = state;
            loop {
                if let Some(item) = &self.nodes[candidate].terminal {
                    if item.index < best && item.eligible(text, at + 1) {
                        best = item.index;
                        if best == 0 {
                            return best;
                        }
                    }
                }
                if candidate == 0 {
                    break;
                }
                candidate = self.nodes[candidate].suffix;
            }
        }
        best
    }
}

// Each comparison batch owns one short-lived instance and drops all exit
// labels before the first asynchronous model call.
thread_local! { static INDEX:RefCell<Index>=RefCell::new(Index::new()); }
#[no_mangle]
pub extern "C" fn add_exit(index: usize, current: bool) {
    super::sentences::with_input(|input| {
        INDEX.with_borrow_mut(|tree| tree.add(input, index, current))
    })
}
#[no_mangle]
pub extern "C" fn seal_exits() {
    INDEX.with_borrow_mut(Index::seal)
}
#[no_mangle]
pub extern "C" fn find_exit() -> usize {
    super::sentences::with_input(|input| INDEX.with_borrow(|tree| tree.find(input)))
}

// The host canonicalizes BCP 47 with Intl. Keep the first sorted name at
// each priority, preferring explicit zh-Hant to a compatible script.
#[no_mangle]
pub extern "C" fn label_rank(exact: bool, chinese: bool, traditional: bool) -> u32 {
    if exact {
        3
    } else if !chinese {
        0
    } else if traditional {
        2
    } else {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn units(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    fn tree(labels: &[&str]) -> Index {
        let mut t = Index::new();
        for (i, s) in labels.iter().enumerate() {
            t.add(&units(s), i, false)
        }
        t.seal();
        t
    }
    #[test]
    fn priority_precedes_text_position() {
        let t = tree(&["alpha_done", "ok", "β-β"]);
        assert_eq!(t.find(&units("「ok」 αalpha_done α")), 0);
        assert_eq!(t.find(&units("foo-alpha_done x_β-β")), NONE);
        assert_eq!(t.find(&units("ok β-β")), 2);
        assert_eq!(t.find(&units("ok")), NONE);
    }
    #[test]
    fn suffixes_duplicates_and_current() {
        let mut t = Index::new();
        t.add(&units("ok"), 0, false);
        t.add(&units("「ok"), 1, false);
        t.add(&units("「ok"), 2, true);
        t.add(&units("a-b"), 3, true);
        t.seal();
        assert_eq!(t.find(&units("「ok」")), 0);
        assert_eq!(t.find(&units("a-b")), NONE);
        assert_eq!(t.find(&units("\"「ok\"")), 0);
    }
    #[test]
    fn empty_and_mixed_quotes() {
        let t = tree(&["", "🧩.*", "ok"]);
        assert_eq!(t.find(&units("\"🧩.*」")), 1);
        assert_eq!(t.find(&units("「\"")), 0);
        assert_eq!(t.find(&units("「ok")), NONE);
    }
    #[test]
    fn display_priority() {
        assert_eq!(
            [
                label_rank(false, false, true),
                label_rank(false, true, false),
                label_rank(false, true, true),
                label_rank(true, true, true)
            ],
            [0, 1, 2, 3]
        );
    }
}
