//! Store only row indices and instants. The host retains all display text.
use super::{Candidates, Ordering, RefCell};
const START: usize = 1;
const ASK: usize = 3;
const CHECK: usize = 6;
const NOTIFIED: usize = 7;
#[derive(Default)]
struct Timeline {
    entries: Vec<Row>,
    events: [Vec<(f64, usize)>; 2],
}
struct Row {
    at: f64,
    kind: usize,
    source: usize,
    index: usize,
    notice: Option<usize>,
    event: f64,
}
impl Timeline {
    fn add(&mut self, source: usize, index: usize, at: f64, marker: usize) {
        if source > 0 {
            self.events[source - 1].push((at, index));
            return;
        }
        let kind = if marker != 0 {
            marker
        } else if index == 0 {
            START
        } else {
            CHECK
        };
        self.entries.push(Row {
            at,
            kind,
            source,
            index,
            notice: None,
            event: at,
        });
    }
    fn finish(&mut self) {
        for (mode, events) in self.events.iter_mut().enumerate() {
            if events.is_empty() {
                continue;
            }
            let question = mode == 1;
            let mut candidates = Candidates::default();
            for (i, row) in self.entries.iter().enumerate() {
                if row.kind == if question { ASK } else { CHECK } {
                    candidates.add(row.at, i as i32);
                }
            }
            events.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(Ordering::Equal));
            for (at, index) in events.drain(..) {
                let matched = candidates.claim(at);
                if let Some(row) = self.entries.get_mut(matched as usize) {
                    row.event = at;
                    if !question {
                        row.kind = NOTIFIED;
                        row.notice = Some(index);
                    }
                } else {
                    if question {
                        candidates.add(at, self.entries.len() as i32);
                    }
                    self.entries.push(Row {
                        at,
                        kind: if question { ASK } else { NOTIFIED },
                        source: mode + 1,
                        index,
                        notice: (!question).then_some(index),
                        event: at,
                    });
                }
            }
        }
        // Reverse insertion order breaks ties, including co-timestamped notices.
        self.entries.reverse();
        self.entries
            .sort_by(|a, b| b.at.partial_cmp(&a.at).unwrap_or(Ordering::Equal));
    }
}
thread_local! {static TIMELINE:RefCell<Timeline>=RefCell::new(Timeline::default());}
#[no_mangle]
pub extern "C" fn row(source: usize, index: usize, at: f64, marker: usize) {
    TIMELINE.with_borrow_mut(|t| t.add(source, index, at, marker));
}
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module="env")]
extern "C" {
    fn entry(kind: usize, source: usize, index: usize, notice: i32, unread: bool);
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn finish(active: bool, unseen: bool, seen: f64) {
    TIMELINE.with_borrow_mut(|t| {
        t.finish();
        for r in &t.entries {
            let unread = matches!(r.kind, ASK | NOTIFIED) && active && (unseen || r.event > seen);
            unsafe {
                entry(
                    r.kind,
                    r.source,
                    r.index,
                    r.notice.map_or(-1, |n| n as i32),
                    unread,
                );
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn questions_reuse_only_the_first_unmatched_row() {
        let mut t = Timeline::default();
        t.add(2, 0, 90., 0);
        t.add(2, 1, 30., 0);
        t.add(2, 2, 60., 0);
        t.finish();
        assert_eq!(t.entries.len(), 2);
        assert_eq!(t.entries[1].event, 60.);
        assert_eq!(
            (t.entries[1].index, t.entries[1].source, t.entries[1].notice),
            (1, 2, None)
        );
    }
}
