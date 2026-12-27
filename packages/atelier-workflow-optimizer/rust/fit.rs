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

// Request tags: instruction, rewrite, translation, new translation.
// Return the permitted sentence count, -1 for an invalid table row
// and zero for other invalid edits. A row cannot gain or lose cells.
#[no_mangle]
pub extern "C" fn edit_limit(
    kind: u32,
    row: bool,
    partial: bool,
    multiline: bool,
    was_multiline: bool,
    marker: bool,
    equal_columns: bool,
    clauses: i32,
) -> i32 {
    if kind == 0 {
        return i32::MAX;
    }
    if row && !partial && matches!(kind, 2 | 3) {
        return if multiline || !equal_columns { -1 } else { 1 };
    }
    if marker || multiline && (kind == 3 || !was_multiline) {
        return 0;
    }
    match kind {
        1 | 3 => 1,
        2 => clauses.max(1),
        _ => 0,
    }
}

#[test]
fn translations_respect_the_source_form_and_sentence_budget() {
    assert_eq!(edit_limit(0, false, false, true, false, true, false, 0), i32::MAX);
    assert_eq!(edit_limit(1, false, false, true, false, false, true, 4), 0);
    assert_eq!(edit_limit(2, false, false, true, true, false, true, 4), 4);
    assert_eq!(edit_limit(2, true, false, false, false, true, true, 4), 1);
    assert_eq!(edit_limit(2, true, false, false, false, true, false, 4), -1);
    assert_eq!(edit_limit(2, true, true, false, false, true, true, 4), 0);
    assert_eq!(edit_limit(3, false, false, true, true, false, true, 4), 0);
}

// Answer tags: accepted, await the reader, missing literal, missing claim.
// The model's own "done" cannot verify a translation or a whole-prompt
// instruction. A literal edit needs more occurrences than it had before.
#[no_mangle]
pub extern "C" fn answer_verdict(
    edit: bool,
    translated: bool,
    increased: bool,
    whole: bool,
    group_size: usize,
    done: bool,
) -> u32 {
    if edit {
        if translated {
            1
        } else if increased {
            0
        } else {
            2
        }
    } else if group_size > 1 && !done {
        3
    } else {
        whole as u32
    }
}

#[test]
fn grouped_decisions_need_independent_evidence() {
    assert_eq!(answer_verdict(true, true, false, true, 2, false), 1);
    assert_eq!(answer_verdict(true, false, true, true, 2, false), 0);
    assert_eq!(answer_verdict(true, false, false, false, 1, true), 2);
    assert_eq!(answer_verdict(false, false, false, true, 2, false), 3);
    assert_eq!(answer_verdict(false, false, false, true, 2, true), 1);
    assert_eq!(answer_verdict(false, false, false, false, 1, false), 0);
}
