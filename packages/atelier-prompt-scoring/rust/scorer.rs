//! Keep postings and one row of overlap counts. Only the requested best
//! candidates survive each row. The host owns text normalization and hashes.
mod calibration;
mod exits;
mod queue;
mod ratings;
mod retention;
mod schedule;
mod sections;
mod sentences;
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

fn rank(input: &[u32], limit: usize, min_shared: usize, threshold: f64) -> Option<Vec<Candidate>> {
    let (&terms, mut input) = input.split_first()?;
    if terms as usize > input.len() {
        return None;
    }
    let mut posts = vec![Vec::<usize>::new(); terms as usize];
    let mut units = vec![];
    while !input.is_empty() {
        let (h, rest) = input.split_at_checked(4)?;
        let (ids, rest) = rest.split_at_checked(h[2] as usize)?;
        let (shingles, rest) = rest.split_at_checked(h[3] as usize)?;
        input = rest;
        let mut row = Unit {
            layer: h[0],
            doc: h[1] != 0,
            terms: ids.to_vec(),
            shingles: shingles.to_vec(),
        };
        row.terms.sort_unstable();
        row.shingles.sort_unstable();
        for &id in &row.terms {
            posts.get_mut(id as usize)?.push(units.len());
        }
        units.push(row)
    }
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
    Some(best.into_sorted_vec())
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
    let Some(pairs) = INPUT.with_borrow(|v| rank(v, limit, min_shared, threshold)) else {
        return -1;
    };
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
        let mut input = vec![2];
        for layer in 0..5 {
            input.extend([layer, (layer >= 3) as u32, 2, 1, 0, 1, layer]);
        }
        let rows = rank(&input, 4, 2, 0.6).unwrap();
        assert_eq!(
            rows.iter().map(|c| (c.a, c.b, c.tier)).collect::<Vec<_>>(),
            [(0, 1, 1), (0, 2, 1), (1, 2, 1), (0, 3, 3)]
        );
        assert_eq!(rank(&input, 15, 2, 0.6).unwrap().len(), 9);
    }
    #[test]
    fn one_term_needs_near_identity() {
        let a = [1, 1, 0, 1, 2, 0, 3, 4, 2, 0, 1, 2, 0, 4, 3];
        assert_eq!(rank(&a, 2, 2, 0.6).unwrap()[0].tier, 0);
        assert!(rank(&a[..a.len() - 1], 2, 2, 0.6).is_none());
    }
    #[test]
    fn common_terms_are_excluded() {
        let mut input = vec![1];
        for i in 0..9 {
            input.extend([i, 0, 1, 1, 0, 0]);
        }
        assert!(rank(&input, 100, 1, 0.6).unwrap().is_empty());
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

// Bundle membership is linear in the input. A dense bundle must not turn
// into a permanent set for every pair of hashes in a scoring session.
#[derive(Default)]
struct Bundles {
    groups: Vec<Vec<u32>>,
    postings: Vec<Vec<usize>>,
    seen: Vec<bool>,
    row: Vec<u32>,
}

impl Bundles {
    fn build(count: usize, mut input: &[u32]) -> Option<Self> {
        let mut postings = vec![vec![]; count];
        let mut groups = vec![];
        while let Some((&len, rest)) = input.split_first() {
            let (members, tail) = rest.split_at_checked(len as usize)?;
            input = tail;
            let mut group = vec![];
            for &id in members {
                let list = postings.get_mut(id as usize)?;
                if list.last() != Some(&groups.len()) {
                    list.push(groups.len());
                    group.push(id);
                }
            }
            groups.push(group);
        }
        Some(Self {
            groups,
            postings,
            seen: vec![false; count],
            row: Vec::with_capacity(count),
        })
    }

    fn together(&self, a: usize, b: usize) -> bool {
        if a == b {
            return false;
        }
        let (Some(left), Some(right)) = (self.postings.get(a), self.postings.get(b)) else {
            return false;
        };
        let (short, long) = if left.len() <= right.len() {
            (left, right)
        } else {
            (right, left)
        };
        short.iter().any(|id| long.binary_search(id).is_ok())
    }

    fn neighbors(&mut self, id: usize) -> &[u32] {
        self.row.clear();
        let Some(groups) = self.postings.get(id) else {
            return &[];
        };
        self.seen[id] = true;
        for &group in groups {
            for &other in &self.groups[group] {
                if !std::mem::replace(&mut self.seen[other as usize], true) {
                    self.row.push(other);
                }
            }
        }
        self.seen[id] = false;
        for &other in &self.row {
            self.seen[other as usize] = false;
        }
        &self.row
    }
}

thread_local! {static BUNDLES:RefCell<Bundles>=RefCell::new(Bundles::default());}
#[no_mangle]
pub extern "C" fn index_bundles(count: usize) -> bool {
    let Some(index) = INPUT.with_borrow(|v| Bundles::build(count, v)) else {
        return false;
    };
    BUNDLES.set(index);
    true
}
#[no_mangle]
pub extern "C" fn co_bundled(a: usize, b: usize) -> bool {
    BUNDLES.with_borrow(|index| index.together(a, b))
}
#[no_mangle]
pub extern "C" fn neighbors(id: usize) -> usize {
    BUNDLES.with_borrow_mut(|index| index.neighbors(id).len())
}
#[no_mangle]
pub extern "C" fn neighbor_ids() -> *const u32 {
    BUNDLES.with_borrow(|index| index.row.as_ptr())
}

#[test]
fn ordered_unique_neighbors() {
    let mut groups = Bundles::build(5, &[0, 4, 0, 1, 0, 2, 3, 2, 3, 0, 1, 4]).unwrap();
    assert_eq!(groups.neighbors(0), &[1, 2, 3]);
    assert_eq!(groups.neighbors(2), &[0, 1, 3]);
    assert_eq!(groups.neighbors(4), &[]);
    assert_eq!(groups.neighbors(0), &[1, 2, 3]);
    assert!(groups.together(0, 3));
    assert!(!groups.together(0, 0));
    assert!(!groups.together(1, 3));
    assert!(Bundles::build(2, &[1, 2]).is_none());
    assert!(Bundles::build(2, &[3, 1]).is_none());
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
