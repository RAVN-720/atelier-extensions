//! Preserve the editor's LCS tie-breaking with one short score row and a
//! single direction bit per cell. Equal ends remain outside the cell budget.
mod proposal;
mod balance;
mod findings;
mod exposure;
mod index;
mod groups;
mod ranges;
mod moves;
mod layout;
mod words;
mod shape;
mod fit;
use std::cell::RefCell;
const LIMIT: usize = 1_100_000;
const SAME: u32 = 1 << 31;

// Guest-interned ids are dense. Skip building a table entirely for
// disjoint middles, even if the equal prefix or suffix is very long.
fn intersects(left: &[u32], right: &[u32], head: usize, tail: usize) -> bool {
    let mut present = vec![0u8; (1 + left.len() + right.len()).div_ceil(8)];
    for &id in &right[head..right.len() - tail] {
        let bit = id as usize;
        present[bit / 8] |= 1 << (bit % 8);
    }
    left[head * 2..left.len() - tail * 2].iter().any(|&id| {
        let bit = id as usize;
        present[bit / 8] & (1 << (bit % 8)) != 0
    })
}

fn matches(
    n: usize,
    m: usize,
    eq: impl Fn(usize, usize) -> bool,
    callback: bool,
    ids: Option<(&[u32], &[u32])>,
    mut emit: impl FnMut(usize, usize),
) {
    let mut head = 0;
    while head < n.min(m) && eq(head, head) {
        emit(head, head);
        head += 1
    }
    let mut tail = 0;
    while tail < n.min(m) - head && eq(n - 1 - tail, m - 1 - tail) {
        tail += 1
    }
    let (rows, cols) = (n - head - tail, m - head - tail);
    if rows > 0
        && cols > 0
        && rows.saturating_mul(cols) <= LIMIT
        && ids.is_none_or(|(l, r)| intersects(l, r, head, tail))
    {
        let mut down = vec![0u8; (rows * cols).div_ceil(8)];
        // A custom equality callback observes row-major comparison order.
        let transpose = !callback && cols > rows;
        let (height, width) = if transpose {
            (cols, rows)
        } else {
            (rows, cols)
        };
        let mut scores = vec![0u16; width + 1];
        for y in (0..height).rev() {
            let mut diagonal = 0;
            for x in (0..width).rev() {
                let (i, j) = if transpose { (x, y) } else { (y, x) };
                let prior = scores[x];
                scores[x] = if eq(head + i, head + j) {
                    diagonal + 1
                } else {
                    let (skip_left, skip_right) = if transpose {
                        (scores[x + 1], prior)
                    } else {
                        (prior, scores[x + 1])
                    };
                    if skip_left >= skip_right {
                        let bit = i * cols + j;
                        down[bit / 8] |= 1 << (bit % 8);
                    }
                    skip_left.max(skip_right)
                };
                diagonal = prior;
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < rows && j < cols {
            let bit = i * cols + j;
            if eq(head + i, head + j) {
                emit(head + i, head + j);
                i += 1;
                j += 1
            } else if down[bit / 8] & (1 << (bit % 8)) != 0 {
                i += 1
            } else {
                j += 1
            }
        }
    }
    for k in (1..=tail).rev() {
        emit(n - k, m - k)
    }
}

// Encode each base sentence as zero (removed), one-based next index
// (changed), or SAME plus the index. Append the unpaired next indices.
fn pair(left: &[u32], right: &[u32], custom: bool) -> Vec<u32> {
    let n = left.len() / 2;
    let mut out = vec![0; n + 1];
    let (mut i, mut j) = (0, 0);
    let mut visit = |a: usize, b: usize| {
        while i < a && j < b {
            out[i + 1] = j as u32 + 1;
            i += 1;
            j += 1
        }
        while j < b {
            out.push(j as u32);
            j += 1
        }
        if a < n {
            out[a + 1] = SAME | (b as u32 + 1)
        }
        i = a + 1;
        j = b + 1;
    };
    matches(
        n,
        right.len(),
        |i, j| {
            if custom {
                alias(i, j)
            } else {
                left[2 * i] == right[j] || left[2 * i + 1] == right[j]
            }
        },
        custom,
        (!custom).then_some((left, right)),
        &mut visit,
    );
    visit(n, right.len());
    out
}

#[cfg(target_arch = "wasm32")]
fn alias(i: usize, j: usize) -> bool {
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn equal(i: usize, j: usize) -> bool;
    }
    unsafe { equal(i, j) }
}
#[cfg(not(target_arch = "wasm32"))]
fn alias(_: usize, _: usize) -> bool {
    unreachable!()
}

// UTF-16 offsets must remain valid even for a cut inside a surrogate pair.
// Only the slice boundaries return to the host, never copies of edit text.
fn diff(
    left: &[u32], right: &[u32], a: &[u32], b: &[u32], base_len: usize, next_len: usize,
    mut shared: impl FnMut(usize, usize, usize, bool) -> usize,
) -> Vec<u32> {
    let n = left.len() / 2;
    let mut out = vec![0];
    let (mut from, mut to, mut first) = (0, 0, 0);
    let mut hunk = |i: usize, j: usize| {
        let end = if i == n {
            base_len
        } else {
            a[2 * i] as usize
        };
        let new_end = if j == right.len() {
            next_len
        } else {
            b[2 * j] as usize
        };
        let (mut start, mut new_start, mut stop, mut new_stop) = (from, to, end, new_end);
        let prefix = shared(start, new_start, (stop - start).min(new_stop - new_start), false);
        start += prefix;
        new_start += prefix;
        let suffix = shared(stop, new_stop, (stop - start).min(new_stop - new_start), true);
        stop -= suffix;
        new_stop -= suffix;
        if start < stop || new_start < new_stop {
            for k in first..i {
                let (s, e) = (a[2 * k] as usize, a[2 * k + 1] as usize);
                if s < start && start <= e {
                    new_start -= start - s;
                    start = s
                }
                if s < stop && stop < e {
                    new_stop += e - stop;
                    stop = e
                }
            }
            out.extend([start as u32, stop as u32, new_start as u32, new_stop as u32])
        }
        if i < n {
            from = a[2 * i + 1] as usize;
            to = b[2 * j + 1] as usize;
            first = i + 1;
        }
    };
    matches(
        n,
        right.len(),
        |i, j| left[2 * i] == right[j],
        false,
        Some((left, right)),
        &mut hunk,
    );
    hunk(n, right.len());
    out
}

fn run(data: &[u32], mode: u32) -> Option<Vec<u32>> {
    if mode == 6 { return proposal::conflicts(data); }
    if mode == 4 { return words::draft(data); }
    if mode == 3 { return groups::groups(data); }
    let (h, data) = data.split_at_checked(3)?;
    let (n, m) = (h[0] as usize, h[1] as usize);
    let (left, data) = data.split_at_checked(n.checked_mul(2)?)?;
    let (right, data) = data.split_at_checked(m)?;
    if mode == 5 { return moves::resolve(left, right); }
    if mode < 2 {
        return Some(pair(left, right, mode == 1));
    }
    let (a, data) = data.split_at_checked(n * 2)?;
    let (b, data) = data.split_at_checked(m.checked_mul(2)?)?;
    let (&next_len, cells) = data.split_first()?;
    let edits = diff(left, right, a, b, h[2] as usize, next_len as usize, ranges::shared);
    if cells.is_empty() { return Some(edits); }
    Some(proposal::attach(a, cells, &edits[1..]))
}
thread_local! {static BUFFER:RefCell<Vec<u32>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut u32 {
    BUFFER.with_borrow_mut(|v| {
        v.resize(n, 0);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn evaluate(mode: u32) -> usize {
    BUFFER.with_borrow_mut(|v| {
        #[cfg(target_arch="wasm32")]
        if matches!(mode, 0 | 2 | 5) && index::prepare(v,mode == 2).is_none() {
            return 0;
        }
        if mode == 7 {
            return if words::compose(v) { v.len() } else { 0 };
        }
        *v = run(v, mode).unwrap_or_default();
        v.len()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prefers_skipping_left_even_when_transposed() {
        let mut out = vec![];
        matches(
            2,
            3,
            |i, j| i + j == 1,
            false,
            None,
            |i, j| out.push((i, j)),
        );
        assert_eq!(out, [(1, 0)]);
    }
    #[test]
    fn cap_preserves_equal_ends() {
        let mut out = vec![];
        matches(
            1200,
            1200,
            |i, j| i == j && i % 2 == 0,
            false,
            None,
            |i, j| out.push((i, j)),
        );
        assert_eq!(out, [(0, 0)]);
    }
    #[test]
    fn aliases_and_insertions() {
        assert_eq!(
            pair(&[1, 4, 2, 5], &[4, 3, 2], false),
            [0, SAME | 1, SAME | 3, 1]
        );
    }
    #[test]
    fn edit_expands_to_sentence_boundaries() {
        assert_eq!(
            diff(
                &[1, 0],
                &[2],
                &[0, 3],
                &[0, 3],
                3,
                3,
                |_, _, count, _| count.min(1)
            ),
            [0, 0, 3, 0, 3]
        );
    }
}
