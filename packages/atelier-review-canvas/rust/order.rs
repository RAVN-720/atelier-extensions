//! One compact report plan. The host interns exact JS strings, supplies the
//! original cases and computes digests. All output indices address those cases.
use std::cell::RefCell;
thread_local! {
    static PLAN: RefCell<Vec<u32>> = const {RefCell::new(Vec::new())};
}

#[no_mangle]
pub extern "C" fn order_input(words: usize) -> *mut u32 {
    PLAN.with_borrow_mut(|plan| {
        plan.resize(words, 0);
        plan.as_mut_ptr()
    })
}

const NONE: u32 = u32::MAX;

fn layout(producer: &[u32], cases: &[u32], sections: &[u32], keys: usize) -> Vec<u32> {
    let mut rank = vec![NONE; keys];
    let mut fallback = 0;
    for (pos, &key) in producer.iter().enumerate() {
        let value = &mut rank[key as usize];
        if *value == NONE {
            fallback += 1;
        }
        *value = pos as u32;
    }
    let mut out = Vec::with_capacity(cases.len() * 2 + sections.len() + 1);
    out.push(0); // Repeated case ids may refer to the same host object.
    out.extend(0..cases.len() as u32);
    // Match a stable sort, including unknown ids and the last duplicate rank.
    if fallback != 0 {
        out[1..].sort_unstable_by_key(|&i| {
            let pos = rank[cases[i as usize] as usize];
            (if pos == NONE { fallback } else { pos }, i)
        });
    }
    rank.fill(NONE);
    for (pos, &key) in cases.iter().enumerate() {
        let slot = &mut rank[key as usize];
        if *slot != NONE {
            out[0] = 1;
        }
        *slot = pos as u32;
    }
    // Groups reference the last case by id. Emit others in display order.
    let mut grouped = vec![false; keys];
    for &key in sections {
        grouped[key as usize] = true;
        out.push(rank[key as usize]);
    }
    for (pos, &key) in cases.iter().enumerate() {
        if !grouped[key as usize] {
            out.push(pos as u32);
        }
    }
    out
}

#[no_mangle]
pub extern "C" fn order_plan(producer: usize, cases: usize, keys: usize) -> usize {
    PLAN.with_borrow_mut(|plan| {
        let (ids, rest) = plan.split_at(producer);
        let (items, groups) = rest.split_at(cases);
        *plan = layout(ids, items, groups, keys);
        plan.len()
    })
}

#[no_mangle]
pub extern "C" fn order_output() -> *const u32 {
    PLAN.with_borrow(|plan| plan.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_order_and_repeated_sections() {
        assert_eq!(
            layout(&[1, 3], &[3, 0, 1, 2], &[3, 1, 1], 4),
            [0, 2, 0, 1, 3, 0, 2, 2, 1, 3]
        );
        assert_eq!(layout(&[], &[0, 0, 1], &[0], 2), [1, 0, 1, 2, 1, 2]);
        assert_eq!(layout(&[], &[], &[], 0), [0]);
        assert_eq!(layout(&[], &[0], &[1], 2), [0, 0, NONE, 0]);
    }
    #[test]
    fn unknowns_use_distinct_count_and_preserve_ties() {
        assert_eq!(
            layout(&[1, 1, 2], &[0, 2, 1], &[], 3),
            [0, 2, 0, 1, 0, 1, 2]
        );
        assert_eq!(
            layout(&[1, 1, 1, 2], &[2, 1, 0], &[], 3),
            [0, 1, 2, 0, 0, 1, 2]
        );
    }
}
