//! Place manual moves first, then remove incompatible edits one at a time.
//! Coordinates are local to a single synchronous plan. Strings stay on the host.
fn fits(n: usize, mut accepts: impl FnMut(usize) -> bool) -> usize {
    if n == 0 || accepts(n) {
        return n;
    }
    let (mut low, mut high) = (0, n);
    while high - low > 1 {
        let mid = low + (high - low) / 2;
        if accepts(mid) {
            low = mid;
        } else {
            high = mid;
        }
    }
    low
}

// Destination ids are interned in first-encounter order. Buffer indices
// once instead of making a larger copy of a group for each new member.
fn places(n: usize, mut slot: impl FnMut(usize) -> usize, mut visit: impl FnMut(&[usize])) {
    let mut groups = Vec::<[Vec<usize>; 2]>::new();
    for i in 0..n {
        let code = slot(i);
        if code == 0 {
            continue;
        }
        let index = (code >> 1) - 1;
        if index == groups.len() {
            groups.push(Default::default());
        }
        groups[index][code & 1].push(i);
    }
    for [mut manual, auto] in groups {
        if manual.is_empty() {
            visit(&auto);
        } else {
            manual.extend(auto);
            visit(&manual);
        }
    }
}

// An edit may be valid alone but hide a sentence when combined with its
// neighbours. Keep the original baseline even after a dependent rollback.
fn together(mut n: usize, mut probe: impl FnMut(usize) -> usize, mut undo: impl FnMut(usize)) {
    let allowed = probe(0);
    loop {
        let good = fits(n, |count| probe(count) <= allowed);
        if good == n {
            break;
        }
        undo(good);
        n -= 1;
    }
}

// A lost draft heading needs a blank only if it rescues more sentences.
// Keep the probe score so the caller need not parse the same text again.
fn spacing(
    probe: bool,
    mut blank: impl FnMut(bool) -> bool,
    mut missing: impl FnMut() -> usize,
) -> usize {
    let lost = blank(false);
    if !lost && !probe {
        return 0;
    }
    let before = missing();
    if lost && before > 0 {
        blank(true);
        let after = missing();
        if after < before {
            return after;
        }
        blank(false);
    }
    before
}

#[cfg(target_arch = "wasm32")]
mod binding {
    #[link(wasm_import_module = "balance")]
    extern "C" {
        fn destination(i: usize) -> usize;
        fn accepts(ptr: *const usize, len: usize) -> bool;
        fn reject(i: usize);
        fn hide(from: usize, hidden: bool);
        fn blank(on: bool) -> bool;
        fn missing() -> usize;
        fn validate();
    }
    #[no_mangle]
    pub extern "C" fn place_moves(n: usize) {
        super::places(
            n,
            |i| unsafe { destination(i) },
            |group| {
                let keep = super::fits(group.len(), |len| unsafe { accepts(group.as_ptr(), len) });
                for &index in &group[keep..] {
                    unsafe { reject(index) }
                }
            },
        )
    }
    #[no_mangle]
    pub extern "C" fn fit_edits(n: usize) {
        if n != 0 {
            super::together(
                n,
                |count| unsafe {
                    hide(count, true);
                    let score = super::spacing(true, |on| blank(on), || missing());
                    hide(count, false);
                    score
                },
                |i| unsafe { reject(i) },
            )
        }
        unsafe {
            validate();
            super::spacing(false, |on| blank(on), || missing());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn group_once_before_any_refusals() {
        let input = [3, 4, 0, 2, 5, 2, 3];
        let mut out = vec![];
        places(
            input.len(),
            |i| input[i],
            |indices| out.push(indices.to_vec()),
        );
        assert_eq!(out, [vec![3, 5, 0, 6], vec![1, 4]]);
        for n in 0..65 {
            for max in 0..=n {
                assert_eq!(fits(n, |k| k <= max), max);
            }
        }
    }
    #[test]
    fn check_again_after_each_rollback() {
        let mut removed = vec![];
        together(5, |count| 2 + usize::from(count > 2), |at| removed.push(at));
        assert_eq!(removed, [2, 2, 2]);
    }
    #[test]
    fn parse_each_layout_once() {
        for (scores, expected, changes) in [
            (vec![0], 0, vec![false]),
            (vec![2, 1], 1, vec![false, true]),
            (vec![2, 2], 2, vec![false, true, false]),
        ] {
            let mut calls = vec![];
            let mut reads = scores.into_iter();
            assert_eq!(
                spacing(
                    true,
                    |b| {
                        calls.push(b);
                        true
                    },
                    || reads.next().unwrap()
                ),
                expected
            );
            assert_eq!(calls, changes);
            assert_eq!(reads.next(), None);
        }
    }
}
