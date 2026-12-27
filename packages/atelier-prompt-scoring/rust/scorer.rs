//! Keep postings and one row of overlap counts. Only the requested best
//! candidates survive each row. The host owns text normalization and hashes.
mod bundles;
mod calibration;
mod exits;
mod places;
mod queue;
mod ratings;
mod retention;
mod run_scope;
mod schedule;
mod sections;
mod sentences;
mod terms;
use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::BinaryHeap;

#[cfg(target_arch = "wasm32")]
mod host {
    #[link(wasm_import_module = "env")]
    extern "C" {
        pub fn together(a: usize, b: usize) -> bool;
        pub fn idf(n: usize, df: usize) -> f64;
        pub fn compare(a: usize, b: usize, c: usize, d: usize) -> i32;
    }
}
#[cfg(not(target_arch = "wasm32"))]
mod host {
    pub unsafe fn together(_: usize, _: usize) -> bool {
        true
    }
    pub unsafe fn idf(n: usize, df: usize) -> f64 {
        (n as f64 / df as f64).ln() + 1.
    }
    pub unsafe fn compare(a: usize, b: usize, c: usize, d: usize) -> i32 {
        (a, b).cmp(&(c, d)) as i32
    }
}

#[derive(Debug)]
struct Candidate {
    tier: u8,
    weight: f64,
    first: usize,
    a: usize,
    b: usize,
}
impl Ord for Candidate {
    fn cmp(&self, other: &Self) -> Ordering {
        self.tier
            .cmp(&other.tier)
            .then_with(|| other.weight.total_cmp(&self.weight))
            .then_with(|| unsafe { host::compare(self.a, self.b, other.a, other.b) }.cmp(&0))
            // Duplicate hashes keep first discovery order by term, then pair.
            .then(self.first.cmp(&other.first))
            .then(self.a.cmp(&other.a))
            .then(self.b.cmp(&other.b))
    }
}
impl PartialOrd for Candidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl PartialEq for Candidate {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}
impl Eq for Candidate {}

struct Unit {
    layer: u32,
    doc: bool,
    terms: Vec<u32>,
    shingles: Vec<u32>,
}
fn near(a: &[u32], b: &[u32], threshold: f64) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let (mut i, mut j, mut count) = (0, 0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            Ordering::Less => i += 1,
            Ordering::Greater => j += 1,
            Ordering::Equal => {
                count += 1;
                i += 1;
                j += 1
            }
        }
    }
    count as f64 / (a.len() + b.len() - count) as f64 >= threshold
}

// Per-pass state. The shared input buffer only needs to fit the largest unit.
// New term IDs are dense in first occurrence order across submitted rows.
#[derive(Default)]
struct Candidates {
    units: Vec<Unit>,
    posts: Vec<Vec<usize>>,
    words: usize,
}
impl Candidates {
    fn push(&mut self, layer: u32, doc: bool, terms: usize, row: &[u32]) -> bool {
        let Some((ids, shingles)) = row.split_at_checked(terms) else {
            return false;
        };
        // Keep the previous encoded-corpus address space limit.
        if row.len() + 4 > 0x1ffffffe - self.words {
            return false;
        }
        self.words += row.len() + 4;
        for &id in ids {
            let key = id as usize;
            if key == self.posts.len() {
                self.posts.push(Vec::new());
            }
            let Some(list) = self.posts.get_mut(key) else {
                return false;
            };
            list.push(self.units.len());
        }
        let mut unit = Unit {
            layer,
            doc,
            terms: ids.to_vec(),
            shingles: shingles.to_vec(),
        };
        unit.terms.sort_unstable();
        unit.shingles.sort_unstable();
        self.units.push(unit);
        true
    }
    fn rank(self, limit: usize, min_shared: usize, threshold: f64) -> Vec<Candidate> {
        let Self { units, posts, .. } = self;
        let n = units.len();
        let cap = 8.max((n as f64 * 0.15).floor() as usize);
        let weights: Vec<_> = posts
            .iter()
            .map(|p| {
                if (2..=cap).contains(&p.len()) {
                    unsafe { host::idf(n, p.len()) }
                } else {
                    0.
                }
            })
            .collect();
        let mut row = vec![(0usize, 0., 0usize); n];
        let mut touched = vec![];
        let mut best: BinaryHeap<Candidate> = BinaryHeap::new();
        for (i, a) in units.iter().enumerate() {
            for &term in &a.terms {
                let id = term as usize;
                if weights[id] == 0. {
                    continue;
                }
                let list = &posts[id];
                let start = list.partition_point(|&j| j <= i);
                for &j in &list[start..] {
                    let e = &mut row[j];
                    if e.0 == 0 {
                        touched.push(j);
                        e.2 = id;
                    }
                    e.0 += 1;
                    e.1 += weights[id];
                }
            }
            for j in touched.drain(..) {
                let b = &units[j];
                let (count, sum, first) = std::mem::take(&mut row[j]);
                if (a.doc && b.doc) || !unsafe { host::together(i, j) } {
                    continue;
                }
                let duplicate = near(&a.shingles, &b.shingles, threshold);
                if !duplicate && count < min_shared {
                    continue;
                }
                let weight = sum / (a.terms.len() as f64 * b.terms.len() as f64).sqrt()
                    + if duplicate { 100. } else { 0. };
                let tier = if weight >= 100. {
                    0
                } else if a.doc || b.doc {
                    3
                } else if a.layer != b.layer {
                    1
                } else {
                    2
                };
                let pair = Candidate {
                    tier,
                    weight,
                    first,
                    a: i,
                    b: j,
                };
                if best.len() < limit {
                    best.push(pair)
                } else if let Some(mut worst) = best.peek_mut() {
                    if pair < *worst {
                        *worst = pair
                    }
                }
            }
        }
        best.into_sorted_vec()
    }
}
thread_local! { static CANDIDATES: RefCell<Candidates> = RefCell::new(Candidates::default()); }
#[no_mangle]
pub extern "C" fn candidate_row(layer: u32, doc: bool, terms: usize) -> bool {
    CANDIDATES.with_borrow_mut(|index| INPUT.with_borrow(|row| index.push(layer, doc, terms, row)))
}

thread_local! {static INPUT:RefCell<Vec<u32>>=const{RefCell::new(Vec::new())};static OUTPUT:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut u32 {
    INPUT.with_borrow_mut(|v| {
        v.resize(n, 0);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn evaluate(limit: usize, min_shared: usize, threshold: f64) -> i32 {
    let pairs = CANDIDATES.take().rank(limit, min_shared, threshold);
    OUTPUT.with_borrow_mut(|out| {
        out.clear();
        for p in pairs {
            out.extend([p.a as f64, p.b as f64, p.weight])
        }
        (out.len() / 3) as i32
    })
}
#[no_mangle]
pub extern "C" fn result() -> *const f64 {
    OUTPUT.with_borrow(|v| v.as_ptr())
}

#[no_mangle]
pub extern "C" fn instruction(
    path: u32,
    goal: bool,
    role: bool,
    description: bool,
    instructions: bool,
) -> bool {
    match path {
        0 => goal || role,
        1 => description,
        2 => description || instructions,
        _ => false,
    }
}
#[no_mangle]
pub extern "C" fn viewed_ms() -> f64 {
    1_800_000.
}
#[no_mangle]
pub extern "C" fn retain(age: f64, size: u32) -> bool {
    age <= viewed_ms() && size <= 200
}
#[no_mangle]
pub extern "C" fn revisit(age: f64) -> bool {
    age > 600_000.
}
#[no_mangle]
pub extern "C" fn scope(workflow: bool, text: bool, skill: bool, node: bool) -> bool {
    workflow && text && (!skill || node)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn top_ties_and_docs() {
        let build = || {
            let mut index = Candidates::default();
            for layer in 0..5 {
                assert!(index.push(layer, layer >= 3, 2, &[0, 1, layer]));
            }
            index
        };
        assert_eq!(build().rank(15, 2, 0.6).len(), 9);
        let rows = build().rank(4, 2, 0.6);
        assert_eq!(
            rows.iter().map(|c| (c.a, c.b, c.tier)).collect::<Vec<_>>(),
            [(0, 1, 1), (0, 2, 1), (1, 2, 1), (0, 3, 3)]
        );
    }
    #[test]
    fn one_term_needs_near_identity() {
        let mut index = Candidates::default();
        assert!(index.push(1, false, 1, &[0, 3, 4]));
        assert!(index.push(2, false, 1, &[0, 4, 3]));
        assert_eq!(index.rank(2, 2, 0.6)[0].tier, 0);
        assert!(!Candidates::default().push(1, false, 2, &[0]));
        assert!(!Candidates::default().push(1, false, 1, &[u32::MAX]));
    }
    #[test]
    fn common_terms_are_excluded() {
        let mut index = Candidates::default();
        for i in 0..9 {
            assert!(index.push(i, false, 1, &[0, 0]));
        }
        assert!(index.rank(100, 1, 0.6).is_empty());
    }
    #[test]
    fn one_row_is_sufficient_for_large_corpora() {
        for i in 0..4096 {
            unsafe { reserve(1).write(i) };
            assert!(candidate_row(i, false, 1));
        }
        assert_eq!(INPUT.with_borrow(Vec::len), 1);
        assert_eq!(evaluate(2, 1, 0.6), 0);
        assert!(CANDIDATES.with_borrow(|index| index.posts.is_empty()));
    }
    #[test]
    fn policy_limits() {
        assert!(instruction(0, true, false, false, false));
        assert!(!instruction(1, true, false, false, false));
        assert!(retain(1_800_000., 200));
        assert!(!retain(0., 201));
        assert!(!revisit(600_000.));
        assert!(!scope(true, true, true, false));
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Position {
    unit: u32,
    slot: u32,
}
#[derive(Default)]
struct Copies {
    first: Option<(u32, u32, Position)>,
    changed_source: Option<Position>,
    changed_layer: Option<Position>,
    both: Option<Position>,
}

impl Copies {
    // Every pair with the first placement wins over all later pairs. If that
    // fails, the first possible pair must join a source-only and layer-only
    // change. Repeated blocks cannot improve on their first position.
    fn add(&mut self, source: u32, layer: u32, at: Position) {
        if self.both.is_some() {
            return;
        }
        let (s, l, _) = *self.first.get_or_insert((source, layer, at));
        match (s != source, l != layer) {
            (true, true) => self.both = Some(at),
            (true, false) if self.changed_source.is_none() => self.changed_source = Some(at),
            (false, true) if self.changed_layer.is_none() => self.changed_layer = Some(at),
            _ => (),
        }
    }
    fn pair(&self) -> Option<(Position, Position)> {
        if let Some(b) = self.both {
            return Some((self.first?.2, b));
        }
        let (a, b) = (self.changed_source?, self.changed_layer?);
        Some(if (a.unit, a.slot) < (b.unit, b.slot) {
            (a, b)
        } else {
            (b, a)
        })
    }
}
thread_local! {static COPIES:RefCell<Vec<Copies>>=const{RefCell::new(Vec::new())};}

#[no_mangle]
pub extern "C" fn copy_at(text: usize, source: u32, layer: u32, unit: u32, slot: u32) {
    COPIES.with_borrow_mut(|rows| {
        if rows.len() <= text {
            rows.resize_with(text + 1, Copies::default);
        }
        rows[text].add(source, layer, Position { unit, slot });
    })
}
#[no_mangle]
pub extern "C" fn exact_pairs() -> usize {
    OUTPUT.with_borrow_mut(|out| {
        out.clear();
        COPIES.with_borrow_mut(|rows| {
            for (text, row) in rows.drain(..).enumerate() {
                if let Some((a, b)) = row.pair() {
                    out.extend([
                        text as f64,
                        a.unit as f64,
                        a.slot as f64,
                        b.unit as f64,
                        b.slot as f64,
                    ]);
                }
            }
        });
        out.len() / 5
    })
}

#[test]
fn exact_pair_matches_first_pair_in_nested_order() {
    // Exhaust every six-placement sequence with gaps, repeats and two layers.
    for mut code in 0..5usize.pow(6) {
        let mut blocks = [0; 6];
        let mut copies = Copies::default();
        let at = |i: usize| Position {
            unit: (i / 2) as u32,
            slot: (i % 2) as u32,
        };
        for (i, b) in blocks.iter_mut().enumerate() {
            *b = code % 5;
            code /= 5;
            if *b != 0 {
                copies.add(((*b - 1) % 2) as u32, ((*b - 1) / 2) as u32, at(i));
            }
        }
        let mut expected = None;
        'pairs: for i in 0..blocks.len() {
            for j in i + 1..blocks.len() {
                if blocks[i] != 0 && blocks[j] != 0 && ((blocks[i] - 1) ^ (blocks[j] - 1)) == 3 {
                    expected = Some((at(i), at(j)));
                    break 'pairs;
                }
            }
        }
        assert_eq!(copies.pair(), expected, "{blocks:?}");
    }
}
