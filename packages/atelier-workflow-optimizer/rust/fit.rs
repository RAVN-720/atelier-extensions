// The editor reads both windows into UTF-16 ranges. Inspect endpoints and
// compare neighbours in place, without producing another copy of each row.
fn pieces(from: usize, end: usize, last: impl Fn(usize) -> u32) -> usize {
    (from..end)
        .filter(|&i| i + 1 == end || !matches!(last(i), 0x3b | 0xff1b))
        .count()
}

fn fits(
    before: usize,
    after: usize,
    start: u32,
    end: u32,
    most: usize,
    read: impl Fn(usize, usize) -> u32,
    same: impl Fn(usize, usize) -> bool,
) -> bool {
    if after < before {
        return false;
    }
    let Some(first) = (0..before).find(|&i| read(0, i) == start) else {
        return false;
    };
    let extra = after - before;
    let last = first + extra;
    read(1, first) == start
        && read(2, last) == end
        && (extra < most || pieces(first, last + 1, |i| read(3, i)) <= most)
        && (0..first).all(|i| same(i, i))
        && (first + 1..before).all(|i| same(i, i + extra))
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn unit(row: usize, i: usize) -> u32;
    fn equal(i: usize, j: usize) -> bool;
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn sentence_count(n: usize) -> usize {
    pieces(0, n, |i| unsafe { unit(3, i) })
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn fits_window(
    before: usize,
    after: usize,
    start: u32,
    end: u32,
    most: usize,
) -> bool {
    fits(
        before,
        after,
        start,
        end,
        most,
        |row, i| unsafe { unit(row, i) },
        |i, j| unsafe { equal(i, j) },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clauses_include_the_final_piece() {
        assert_eq!(pieces(0, 0, |_| unreachable!()), 0);
        assert_eq!(pieces(1, 5, |i| [0, 0x3b, 0xff1b, 46, 0x3b][i]), 2);
    }
    #[test]
    fn boundaries_budget_and_both_neighbours_must_match() {
        let check = |start, end, most, changed| {
            fits(
                3,
                4,
                start,
                end,
                most,
                |row, i| [[0, 2, 4, 0], [0, 2, 4, 6], [1, 3, 5, 7], [46; 4]][row][i],
                |i, j| i != changed && matches!((i, j), (0, 0) | (2, 3)),
            )
        };
        assert!(check(2, 5, 2, 1));
        assert!(!check(1, 5, 2, 1));
        assert!(!check(2, 4, 2, 1));
        assert!(!check(2, 5, 1, 1));
        assert!(!check(2, 5, 2, 0));
        assert!(!check(2, 5, 2, 2));
        assert!(!fits(
            2,
            1,
            0,
            1,
            1,
            |_, _| unreachable!(),
            |_, _| unreachable!()
        ));
    }
}
