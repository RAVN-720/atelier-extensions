//! Scratch space is proportional to requested shots, regardless of previous
//! document size. A slot is one exact section/block identity. Slot zero is
//! reserved for non-pictures and identities the current report does not need.
//! The last image wins, just as it does when the report is materialized anew.
fn select(
    requested: usize,
    pages: usize,
    mut blocks: impl FnMut(usize) -> usize,
    mut target: impl FnMut(usize, usize) -> usize,
    mut keep: impl FnMut(usize, usize, usize),
) {
    if requested == 0 {
        return;
    }
    let mut selected = vec![(usize::MAX, 0); requested];
    for page in 0..pages {
        for block in 0..blocks(page) {
            let slot = target(page, block);
            if slot != 0 {
                selected[slot - 1] = (page, block);
            }
        }
    }
    for (index, (page, block)) in selected.into_iter().enumerate() {
        if page != usize::MAX {
            keep(index, page, block);
        }
    }
}
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "images")]
extern "C" {
    fn blocks(page: usize) -> usize;
    fn target(page: usize, block: usize) -> usize;
    fn keep(index: usize, page: usize, block: usize);
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn select_images(requested: usize, pages: usize) {
    select(
        requested,
        pages,
        |p| unsafe { blocks(p) },
        |p, b| unsafe { target(p, b) },
        |i, p, b| unsafe { keep(i, p, b) },
    )
}

// Bits are in deterministic before/after order. A label may exist without
// a picture, and absence never schedules a copy.
#[no_mangle]
pub extern "C" fn sides(before: bool, before_shot: bool, after: bool, after_shot: bool) -> u8 {
    let side = |present: bool, shot: bool| {
        if !present {
            0
        } else if shot {
            3
        } else {
            1
        }
    };
    side(before, before_shot) | (side(after, after_shot) << 2)
}
#[no_mangle]
pub extern "C" fn rest_ms(copy_ms: f64) -> f64 {
    if copy_ms.is_nan() {
        return copy_ms;
    }
    copy_ms.max(50.)
}

#[test]
fn repeated_images_and_pacing() {
    let mut matches = vec![];
    select(0, 50, |_| panic!(), |_, _| panic!(), |_, _, _| panic!());
    select(
        3,
        5,
        |_| 4,
        |p, b| match (p, b) {
            (1, 2) | (2, 0) => 1,
            (4, 3) => 3,
            _ => 0,
        },
        |i, p, b| matches.push((i, p, b)),
    );
    assert_eq!(matches, [(0, 2, 0), (2, 4, 3)]);
    assert_eq!(sides(false, true, true, false), 4);
    assert_eq!(sides(true, true, true, true), 15);
    assert_eq!(rest_ms(0.), 50.);
    assert_eq!(rest_ms(137.), 137.);
}
