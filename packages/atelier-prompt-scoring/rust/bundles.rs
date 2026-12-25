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
    fn read(count: usize, input: &mut &[u32], limit: Option<usize>) -> Option<Self> {
        let mut reverse = vec![vec![]; count];
        let mut rows = vec![];
        while !input.is_empty() && Some(rows.len()) != limit {
            let (&n, rest) = input.split_first()?;
            let (ids, tail) = rest.split_at_checked(n as usize)?;
            *input = tail;
            let mut row = vec![];
            for &id in ids {
                let postings = reverse.get_mut(id as usize)?;
                if postings.last() != Some(&rows.len()) {
                    postings.push(rows.len());
                    row.push(id);
                }
            }
            rows.push(row);
        }
        if limit.is_some_and(|n| rows.len() != n) {
            return None;
        }
        Some(Self { rows, reverse })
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
    blocks: Membership,
    runs: Membership,
    seen_units: Vec<bool>,
    seen_blocks: Vec<bool>,
    seen_runs: Vec<bool>,
    active: Vec<usize>,
    row: Vec<u32>,
}

impl Bundles {
    fn build(count: usize, block_count: usize, mut input: &[u32]) -> Option<Self> {
        let blocks = Membership::read(count, &mut input, Some(block_count))?;
        let runs = Membership::read(block_count, &mut input, None)?;
        let size = runs.rows.len();
        Some(Self {
            blocks,
            runs,
            seen_units: vec![false; count],
            seen_blocks: vec![false; block_count],
            seen_runs: vec![false; size],
            active: Vec::with_capacity(size),
            row: Vec::with_capacity(count),
        })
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
pub extern "C" fn index_bundles(count: usize, blocks: usize) -> bool {
    let Some(index) = super::INPUT.with_borrow(|v| Bundles::build(count, blocks, v)) else {
        return false;
    };
    BUNDLES.set(index);
    true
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
    let mut index = Bundles::build(
        5,
        3,
        &[4, 0, 1, 0, 2, 3, 2, 3, 0, 1, 4, 0, 2, 0, 0, 1, 1, 1, 2],
    )
    .unwrap();
    assert_eq!(index.neighbors(0), &[1, 2, 3]);
    assert_eq!(index.neighbors(2), &[0, 1, 3]);
    assert_eq!(index.neighbors(4), &[]);
    assert_eq!(index.largest(), &[0, 1, 2]);
    assert_eq!(index.neighbors(0), &[1, 2, 3]);
    assert!(index.together(0, 3));
    assert!(!index.together(0, 0));
    assert!(!index.together(1, 3));
    assert!(Bundles::build(2, 1, &[1, 2]).is_none());
    assert!(Bundles::build(2, 1, &[3, 1]).is_none());
    assert!(Bundles::build(2, 2, &[0]).is_none());
    assert!(Bundles::build(2, 1, &[0, 1, 1]).is_none());
}
#[test]
fn largest_deduplicates_overlaps_and_retains_first_tie() {
    let mut index = Bundles::build(4, 3, &[2, 0, 1, 2, 1, 2, 1, 3, 2, 0, 1, 2, 1, 2]).unwrap();
    assert_eq!(index.largest(), &[0, 1, 2]);
    assert_eq!(index.neighbors(1), &[0, 2, 3]);
    assert_eq!(index.neighbors(3), &[1, 2]);
    assert_eq!(index.largest(), &[0, 1, 2]);
}

// The same policy is shared by calibration and live score runs. Chat rules
// follow base blocks in both chats and owner runs. A scope never gates a
// global block. Repo files can have several projects or no restriction.
#[no_mangle]
pub extern "C" fn base_block(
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
