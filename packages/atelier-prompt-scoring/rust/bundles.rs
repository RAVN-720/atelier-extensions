//! A block shared by many runs stores its members once. Traverse the two
//! incidence lists in first occurrence order, deduplicating overlapping units
//! in one borrowed row. The input has no rule text, hashes or block names.
use std::cell::RefCell;

#[derive(Default)]
struct Membership {
    rows: Vec<Vec<u32>>,
    reverse: Vec<Vec<usize>>,
}

impl Membership {
    // Resolve duplicate links in block order, including repeated hashes that
    // came from distinct units. Preserve first occurrence for cache traversal.
    fn index(&mut self, count: usize, mut order: Option<&mut Vec<u32>>) -> bool {
        self.reverse = vec![Vec::new(); count];
        for (i, row) in self.rows.iter_mut().enumerate() {
            if row.iter().any(|&id| id as usize >= count) {
                return false;
            }
            row.retain(|&id| {
                let postings = &mut self.reverse[id as usize];
                if postings.last() == Some(&i) {
                    return false;
                }
                if postings.is_empty() {
                    if let Some(ids) = &mut order {
                        ids.push(id);
                    }
                }
                postings.push(i);
                true
            });
        }
        true
    }
    fn intersect(&self, left: usize, right: usize) -> bool {
        let a = &self.reverse[left];
        let b = &self.reverse[right];
        let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
        short.iter().any(|id| long.binary_search(id).is_ok())
    }
}

#[derive(Default)]
struct Bundles {
    order: Vec<u32>,
    blocks: Membership,
    runs: Membership,
    seen_units: Vec<bool>,
    seen_blocks: Vec<bool>,
    seen_runs: Vec<bool>,
    active: Vec<usize>,
    row: Vec<u32>,
}

impl Bundles {
    fn run(&mut self, ids: &[u32]) -> bool {
        for &id in ids {
            if id as usize == self.blocks.rows.len() {
                self.blocks.rows.push(Vec::new());
            }
            if id as usize >= self.blocks.rows.len() {
                return false;
            }
        }
        self.runs.rows.push(ids.to_vec());
        true
    }
    fn finish(&mut self, count: usize) -> bool {
        let blocks = self.blocks.rows.len();
        if !self.blocks.index(count, Some(&mut self.order)) || !self.runs.index(blocks, None) {
            return false;
        }
        self.seen_units.resize(count, false);
        self.seen_blocks.resize(blocks, false);
        self.seen_runs.resize(self.runs.rows.len(), false);
        self.row.reserve(count);
        self.active.reserve(self.runs.rows.len());
        self.order.len() == count
    }

    fn together(&self, a: usize, b: usize) -> bool {
        if a == b {
            return false;
        }
        let (Some(x), Some(y)) = (self.blocks.reverse.get(a), self.blocks.reverse.get(b)) else {
            return false;
        };
        x.iter()
            .any(|&l| y.iter().any(|&r| self.runs.intersect(l, r)))
    }

    fn collect(&mut self, exclude: Option<usize>) -> &[u32] {
        self.row.clear();
        if let Some(id) = exclude {
            self.seen_units[id] = true;
        }
        for &run in &self.active {
            for &block in &self.runs.rows[run] {
                if std::mem::replace(&mut self.seen_blocks[block as usize], true) {
                    continue;
                }
                for &unit in &self.blocks.rows[block as usize] {
                    if !std::mem::replace(&mut self.seen_units[unit as usize], true) {
                        self.row.push(unit);
                    }
                }
            }
        }
        self.seen_blocks.fill(false);
        for &unit in &self.row {
            self.seen_units[unit as usize] = false;
        }
        if let Some(id) = exclude {
            self.seen_units[id] = false;
        }
        &self.row
    }

    fn neighbors(&mut self, id: usize) -> &[u32] {
        self.active.clear();
        let Some(blocks) = self.blocks.reverse.get(id) else {
            return &[];
        };
        for &block in blocks {
            for &run in &self.runs.reverse[block] {
                if !std::mem::replace(&mut self.seen_runs[run], true) {
                    self.active.push(run);
                }
            }
        }
        if blocks.len() > 1 {
            self.active.sort_unstable();
        }
        for &run in &self.active {
            self.seen_runs[run] = false;
        }
        self.collect(Some(id))
    }

    // Exclusive members contribute a fixed size per block. Only overlaps
    // require per-run counting. Ties keep the earliest run.
    fn largest(&mut self) -> &[u32] {
        let mut sizes = vec![0usize; self.runs.rows.len()];
        for blocks in &self.blocks.reverse {
            if blocks.len() <= 1 {
                continue;
            }
            self.active.clear();
            for &block in blocks {
                for &run in &self.runs.reverse[block] {
                    if !std::mem::replace(&mut self.seen_runs[run], true) {
                        self.active.push(run);
                        sizes[run] += 1;
                    }
                }
            }
            for &run in &self.active {
                self.seen_runs[run] = false;
            }
        }
        for (block, units) in self.blocks.rows.iter().enumerate() {
            let n = units
                .iter()
                .filter(|&&id| self.blocks.reverse[id as usize].len() == 1)
                .count();
            for &run in &self.runs.reverse[block] {
                sizes[run] += n;
            }
        }
        self.active.clear();
        let mut best = 0;
        for (run, size) in sizes.into_iter().enumerate() {
            if size > best {
                best = size;
                self.active.clear();
                self.active.push(run);
            }
        }
        self.collect(None)
    }
}

thread_local! {static BUNDLES:RefCell<Bundles>=RefCell::new(Bundles::default());}
#[no_mangle]
pub extern "C" fn bundle_run() -> bool {
    BUNDLES.with_borrow_mut(|s| super::INPUT.with_borrow(|ids| s.run(ids)))
}
#[no_mangle]
pub extern "C" fn bundle_member(slot: usize, id: u32) {
    BUNDLES.with_borrow_mut(|s| s.blocks.rows[slot].push(id));
}
#[no_mangle]
pub extern "C" fn index_bundles(count: usize) -> bool {
    BUNDLES.with_borrow_mut(|s| s.finish(count))
}
#[no_mangle]
pub extern "C" fn bundle_id(i: usize) -> u32 {
    BUNDLES.with_borrow(|s| s.order[i])
}
#[no_mangle]
pub extern "C" fn co_bundled(a: usize, b: usize) -> bool {
    BUNDLES.with_borrow(|s| s.together(a, b))
}
#[no_mangle]
pub extern "C" fn neighbors(id: usize) -> usize {
    BUNDLES.with_borrow_mut(|s| s.neighbors(id).len())
}
#[no_mangle]
pub extern "C" fn largest_bundle() -> usize {
    BUNDLES.with_borrow_mut(|s| s.largest().len())
}
#[no_mangle]
pub extern "C" fn neighbor_ids() -> *const u32 {
    BUNDLES.with_borrow(|s| s.row.as_ptr())
}

#[test]
fn ordered_unique_neighbors() {
    let mut index = Bundles::default();
    assert!(index.run(&[0, 0]));
    assert!(index.run(&[1]));
    assert!(index.run(&[2]));
    index.blocks.rows = vec![vec![0, 1, 0, 2], vec![2, 3, 0], vec![4]];
    assert!(index.finish(5));
    assert_eq!(index.neighbors(0), &[1, 2, 3]);
    assert_eq!(index.neighbors(2), &[0, 1, 3]);
    assert_eq!(index.neighbors(4), &[]);
    assert_eq!(index.largest(), &[0, 1, 2]);
    assert_eq!(index.neighbors(0), &[1, 2, 3]);
    assert!(index.together(0, 3));
    assert!(!index.together(0, 0));
    assert!(!index.together(1, 3));
    assert!(!Bundles::default().run(&[2]));
    let mut invalid = Bundles::default();
    invalid.blocks.rows.push(vec![2]);
    assert!(!invalid.finish(2));
}
#[test]
fn largest_deduplicates_overlaps_and_retains_first_tie() {
    let mut index = Bundles::default();
    assert!(index.run(&[0, 1]));
    assert!(index.run(&[1, 2]));
    index.blocks.rows = vec![vec![0, 1], vec![1, 2], vec![3]];
    assert!(index.finish(4));
    assert_eq!(index.largest(), &[0, 1, 2]);
    assert_eq!(index.neighbors(1), &[0, 2, 3]);
    assert_eq!(index.neighbors(3), &[1, 2]);
    assert_eq!(index.largest(), &[0, 1, 2]);
}

// The same policy is shared by calibration and live score runs. Chat rules
// follow base blocks in both chats and owner runs. A scope never gates a
// global block. Repo files can have several projects or no restriction.
pub(super) fn base_block(
    kind: i32,
    document: bool,
    reaches: bool,
    matched: bool,
    repo: bool,
) -> bool {
    reaches
        && !document
        && match kind {
            0..=2 => true,
            3 => matched,
            4 => repo,
            _ => false,
        }
}

#[test]
fn scopes_are_specific_to_block_kind() {
    assert!(base_block(1, false, true, false, false));
    assert!(!base_block(2, true, true, false, false));
    assert!(!base_block(0, false, false, false, false));
    assert!(!base_block(3, false, true, false, true));
    assert!(base_block(3, false, true, true, false));
    assert!(base_block(4, false, true, false, true));
    assert!(!base_block(4, false, true, true, false));
    assert!(!base_block(-1, false, true, true, true));
}
