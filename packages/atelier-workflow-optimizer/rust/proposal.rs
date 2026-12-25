//! Attach the first contributing draft cell to each ordered diff hunk.
//! Draft order can differ from source order, so retain the minimum cell
//! ordinal among all matching intervals, including zero-width insertions.
pub fn attach(rows: &[u32], cells: &[u32], edits: &[u32]) -> Vec<u32> {
    let mut owners = vec![0; rows.len() / 2];
    for (i, &base) in cells.iter().enumerate() {
        if let Some(slot) = owners.get_mut(base.wrapping_sub(1) as usize) {
            if *slot == 0 {
                *slot = i as u32 + 1;
            }
        }
    }
    let mut result = Vec::with_capacity(1 + edits.len() / 4 * 5);
    result.push(0);
    let mut first = 0;
    for edit in edits.chunks_exact(4) {
        result.extend_from_slice(edit);
        let start = edit[0];
        let stop = edit[1].max(start.saturating_add(1));
        while first < owners.len() && rows[first * 2 + 1] <= start {
            first += 1;
        }
        let mut winner = 0;
        for (i, &id) in owners.iter().enumerate().skip(first) {
            if rows[i * 2] >= stop {
                break;
            }
            if id > 0 && (winner == 0 || id < winner) {
                winner = id;
            }
        }
        result.push(winner);
    }
    result
}

#[test]
fn reordered_cells_and_boundaries() {
    assert_eq!(
        attach(
            &[1, 3, 5, 9, 10, 12],
            &[0, 2, 1, 2, 17],
            &[0, 0, 0, 1, 1, 7, 1, 3, 9, 9, 3, 5, 10, 11, 5, 6]
        ),
        [0, 0, 0, 0, 1, 0, 1, 7, 1, 3, 2, 9, 9, 3, 5, 0, 10, 11, 5, 6, 0]
    );
    assert_eq!(
        attach(&[0, 5], &[1], &[0, 0, 0, 1, 5, 5, 4, 5]),
        [0, 0, 0, 0, 1, 1, 5, 5, 4, 5, 0]
    );
}

// Distinct decision objects, in first occurrence order. Numbers arrive
// losslessly (including sub-millisecond ties) as two little-endian words.
pub fn conflicts(input: &[u32]) -> Option<Vec<u32>> {
    let mut records = input.chunks_exact(11);
    let mut rows = Vec::new();
    for (id, row) in records.by_ref().enumerate() {
        let read = |i: usize| f64::from_bits(row[i] as u64 | ((row[i + 1] as u64) << 32));
        let start = read(1);
        if !start.is_nan() {
            rows.push((start, read(3), read(5), read(7), row[0], read(9), id));
        }
    }
    if !records.remainder().is_empty() {
        return None;
    }
    rows.sort_unstable_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let mut out = vec![0; input.len() / 11 + 1];
    for (i, &(a, x, b, y, lang, time, id)) in rows.iter().enumerate() {
        for &(c, u, d, v, other, at, j) in &rows[i + 1..] {
            if c > b {
                break;
            }
            if super::ranges::overlap(lang == other, a, x, b, y, c, u, d, v) {
                let older = if time < at {
                    id
                } else if at < time {
                    j
                } else {
                    id.min(j)
                };
                out[older + 1] = 1;
            }
        }
    }
    Some(out)
}

#[test]
fn boundaries_locales_and_equal_times() {
    let mut input = vec![];
    let mut add = |locale, start, end, time| {
        input.push(locale);
        for n in [0_f64, start, 0., end, time] {
            input.extend([n.to_bits() as u32, (n.to_bits() >> 32) as u32]);
        }
    };
    add(1, 0., 1., 4.);
    add(1, 1., 3., 4.);
    add(1, 2., 5., 4.);
    add(2, 5., 6., 2.);
    assert_eq!(conflicts(&input), Some(vec![0, 0, 1, 0, 1]));
    assert_eq!(conflicts(&input[1..]), None);
}
