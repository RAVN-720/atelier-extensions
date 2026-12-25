//! Reserve exact matches first, then align edited statements by coverage.
//! Only the winning spans cross back for Unicode and requirement checks.
use super::{INPUT, OUTPUT};
use std::{cell::RefCell, collections::BTreeMap};

struct Statement {
    key: u32,
    block: u32,
    terms: Vec<u32>,
}
#[derive(Default)]
struct Alignment {
    old: Vec<Statement>,
    current: Vec<Statement>,
    pending: Vec<usize>,
    intact: Vec<Option<usize>>,
    owner: Vec<Option<usize>>,
    spans: Vec<Vec<usize>>,
    terms: usize,
    ready: bool,
}
struct Candidate {
    old: usize,
    start: usize,
    end: usize,
    covered: usize,
    score: f64,
}

impl Alignment {
    fn prepare(&mut self) {
        let mut positions = BTreeMap::new();
        for (i, s) in self.current.iter().enumerate() {
            positions.entry(s.key).or_insert(i);
        }
        self.intact.resize(self.current.len(), None);
        self.owner.resize(self.current.len(), None);
        self.spans.resize_with(self.old.len(), Vec::new);
        for (i, s) in self.old.iter().enumerate() {
            if let Some(&j) = positions.get(&s.key) {
                self.intact[j].get_or_insert(i);
            } else {
                self.pending.push(i);
            }
        }
        self.ready = true;
    }
    fn candidate(&self, o: usize) -> Option<Candidate> {
        let statement = &self.old[o];
        let mut best: Option<Candidate> = None;
        // The input terms are dense report-local slots. Mark membership once per
        // old sentence and use distinct epochs for each possible start position.
        let mut need = vec![false; self.terms];
        for &term in &statement.terms {
            need[term as usize] = true;
        }
        let mut seen = vec![0; self.terms];
        let same = |p: usize| self.old[p].block == statement.block;
        for start in 0..self.current.len() {
            if self.intact[start].is_some() {
                continue;
            }
            if let Some(p) = self.owner[start] {
                if !(same(p)
                    && ((p + 1 == o && self.spans[p].last() == Some(&start))
                        || (p == o + 1 && self.spans[p][0] == start)))
                {
                    continue;
                }
            }
            let (mut covered, mut size) = (0, 0);
            for end in start..self.current.len() {
                if let Some(p) = self.intact[end] {
                    if !same(p) {
                        break;
                    }
                    continue;
                }
                let shared_end = self.owner[end]
                    .is_some_and(|p| p == o + 1 && same(p) && self.spans[p][0] == end);
                if self.owner[end].is_some() && end != start && !shared_end {
                    break;
                }
                for &id in &self.current[end].terms {
                    let i = id as usize;
                    if seen[i] == start + 1 {
                        continue;
                    }
                    seen[i] = start + 1;
                    size += 1;
                    if need[i] {
                        covered += 1;
                    }
                }
                let score = covered as f64 / (statement.terms.len() + size - covered) as f64;
                if best.as_ref().is_none_or(|b| {
                    covered > b.covered || (covered == b.covered && score > b.score)
                }) {
                    best = Some(Candidate {
                        old: o,
                        start,
                        end,
                        covered,
                        score,
                    });
                }
                if covered == statement.terms.len() || shared_end {
                    break;
                }
            }
        }
        best
    }
    fn next(&mut self, out: &mut Vec<f64>) -> i32 {
        if !self.ready {
            self.prepare();
        }
        if self.pending.is_empty() {
            return 0;
        }
        let mut best: Option<Candidate> = None;
        for &o in &self.pending {
            if let Some(c) = self.candidate(o) {
                if best.as_ref().is_none_or(|b| c.score > b.score) {
                    best = Some(c);
                }
            }
        }
        let Some(c) = best else { return -1 };
        let o = c.old;
        let parts: Vec<_> = (c.start..=c.end)
            .filter(|&i| self.intact[i].is_none())
            .collect();
        let mut emit = |index: usize, items: &[usize]| {
            out.extend([index as f64, items.len() as f64]);
            out.extend(items.iter().map(|i| *i as f64));
        };
        emit(o, &parts);
        let mut partners = Vec::new();
        for &i in &parts {
            if let Some(p) = self.owner[i] {
                if partners.contains(&p) {
                    continue;
                }
                partners.push(p);
                let mut union = parts.clone();
                union.extend(&self.spans[p]);
                union.sort_unstable();
                union.dedup();
                emit(p, &union);
            } else {
                self.owner[i] = Some(o);
            }
        }
        self.spans[o] = parts;
        self.pending.retain(|&i| i != o);
        out.len() as i32
    }
}
thread_local! {static PLAN:RefCell<Alignment>=RefCell::default();}
#[no_mangle]
pub extern "C" fn retention_statement(old: bool, key: u32, block: u32) {
    PLAN.with_borrow_mut(|plan| {
        let terms = INPUT.with_borrow(|v| v.clone());
        if let Some(&id) = terms.iter().max() {
            plan.terms = plan.terms.max(id as usize + 1);
        }
        let s = Statement { key, block, terms };
        if old {
            plan.old.push(s);
        } else {
            plan.current.push(s);
        }
    })
}
#[no_mangle]
pub extern "C" fn retention_next() -> i32 {
    OUTPUT.with_borrow_mut(|out| {
        out.clear();
        PLAN.with_borrow_mut(|p| p.next(out))
    })
}

#[no_mangle]
pub extern "C" fn retention_reset() {
    PLAN.with_borrow_mut(|p| *p = Alignment::default());
}

#[test]
fn shared_edge_is_checked_again_in_order() {
    let mut plan = Alignment {
        terms: 3,
        ..Alignment::default()
    };
    let s = |key, terms| Statement {
        key,
        terms,
        block: 0,
    };
    plan.old = vec![s(0, vec![1]), s(1, vec![2])];
    plan.current = vec![s(2, vec![1, 2])];
    let mut out = vec![];
    assert_eq!(plan.next(&mut out), 3);
    assert_eq!(out, [0., 1., 0.]);
    out.clear();
    assert_eq!(plan.next(&mut out), 6);
    assert_eq!(out, [1., 1., 0., 0., 1., 0.]);
    assert_eq!(plan.next(&mut out), 0);
}
