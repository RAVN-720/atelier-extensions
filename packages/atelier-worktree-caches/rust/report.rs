//! Validate the child report. This module has no authority to prune files.
#![no_std]
const MAX_SAFE: f64 = 9007199254740991.;
fn integer(n: f64) -> bool {
    n.abs() <= MAX_SAFE && (n as i64) as f64 == n
}
#[no_mangle]
pub extern "C" fn count(n: f64, min: f64) -> bool {
    integer(n) && n >= min
}
#[no_mangle]
pub extern "C" fn owner_age() -> f64 {
    600_000.
}
#[no_mangle]
pub extern "C" fn fresh(generated: f64, now: f64) -> bool {
    integer(generated) && generated <= now && now - generated < owner_age()
}
#[no_mangle]
pub extern "C" fn volume(before: f64, after: f64, delta: f64) -> bool {
    count(before, 0.) && count(after, 0.) && integer(delta) && after - before == delta
}
// Modes 0, 1, 2 are off, preview and apply respectively.
#[no_mangle]
pub extern "C" fn pressure(
    mode: u32,
    early: bool,
    dry: bool,
    disabled: bool,
    queued: f64,
    considered: f64,
    planned: f64,
    deleted: f64,
    failed: f64,
    deferred: f64,
    allocated: f64,
    freed: f64,
    all_deleted: f64,
    all_planned: f64,
) -> bool {
    if mode > 2 || (mode != 0 && (!early || (mode == 1) != dry)) {
        return false;
    }
    if ![considered, planned, deleted, failed, deferred, allocated]
        .iter()
        .all(|&n| count(n, 0.))
    {
        return false;
    }
    considered <= queued
        && planned <= considered
        && deleted <= planned
        && failed + deleted <= considered
        && deleted <= all_deleted
        && allocated <= freed
        && (mode != 0 || (considered == 0. && deferred == 0. && disabled))
        && (mode == 2 || (deleted == 0. && allocated == 0.))
        && (!dry || planned <= all_planned)
}
#[no_mangle]
pub extern "C" fn consistent(
    has_dry: bool,
    dry: bool,
    expected_dry: bool,
    deleted: f64,
    freed: f64,
    cache_only: bool,
    removal: bool,
    planned_trees: f64,
    removed_trees: f64,
) -> bool {
    (!has_dry || dry == expected_dry)
        && (!dry || (deleted == 0. && freed == 0.))
        && (!cache_only || (removal && planned_trees == 0. && removed_trees == 0.))
}
#[cfg(all(target_arch = "wasm32", not(test)))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_counts() {
        assert!(count(3., 3.));
        assert!(!count(2.5, 2.));
        assert!(!count(f64::NAN, 0.));
        assert!(volume(100., 95., -5.));
        assert!(!volume(100., 95., 5.));
        assert!(!volume(0., MAX_SAFE + 1., MAX_SAFE + 1.));
    }
    #[test]
    fn freshness_window() {
        assert!(fresh(1., 600000.));
        assert!(!fresh(0., 600000.));
        assert!(!fresh(1., 0.));
    }
    #[test]
    fn modes_and_totals() {
        let valid = |mode, early, dry, deleted, failed| {
            pressure(
                mode, early, dry, false, 4., 3., 2., deleted, failed, 1., 0., 12., 2., 3.,
            )
        };
        assert!(valid(1, true, true, 0., 0.));
        assert!(!valid(1, true, true, 1., 0.));
        assert!(!valid(1, false, true, 0., 0.));
        assert!(!valid(2, true, true, 0., 0.));
        assert!(valid(2, true, false, 2., 1.));
        assert!(!valid(2, true, false, 2., 2.));
    }
    #[test]
    fn no_deletions_in_preview() {
        assert!(!consistent(true, true, true, 1., 0., false, true, 1., 1.));
        assert!(!consistent(true, false, false, 0., 0., true, true, 1., 0.));
        assert!(consistent(true, true, true, 0., 0., true, true, 0., 0.));
    }
}

// End-exclusive offsets into a decoded UTF-16 fragment. Keep the latest
// nonblank line and the unfinished suffix, never a vector of diagnostic lines.
fn frame(fragment: &[u16]) -> [u32; 3] {
    let mut after = 0;
    let mut end = 0;
    // Once we find the last complete nonblank line, earlier frames in
    // this chunk cannot contribute to the report.
    for (index, &unit) in fragment.iter().enumerate().rev() {
        let next = index as u32 + 1;
        if unit == 10 {
            if after == 0 {
                after = next;
            }
            if end != 0 {
                return [next, end, after];
            }
        } else if end == 0
            && !matches!(unit, 9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
        {
            end = next;
        }
    }
    [0, end, after]
}

#[cfg(target_arch = "wasm32")]
mod stream {
    const SIZE: usize = 8192;
    static mut DATA: [u16; SIZE] = [0; SIZE];
    #[no_mangle]
    pub extern "C" fn fragment() -> *mut u16 {
        core::ptr::addr_of_mut!(DATA).cast()
    }
    #[no_mangle]
    pub extern "C" fn units() -> usize {
        SIZE
    }
    #[no_mangle]
    pub extern "C" fn boundaries(n: usize) {
        assert!(n <= SIZE);
        // No shared memory, host imports or callbacks. The immutable input
        // borrow ends before its first twelve bytes are reused for the result.
        unsafe {
            let bounds = super::frame(core::slice::from_raw_parts(fragment(), n));
            fragment().cast::<[u32; 3]>().write_unaligned(bounds);
        }
    }
}
#[test]
fn frame_boundaries() {
    assert_eq!(frame(&[10, 123, 125, 13, 10, 32, 0xfeff]), [1, 3, 5]);
    assert_eq!(frame(&[65, 10, 66, 67, 32]), [2, 4, 2]);
    assert_eq!(frame(&[0xfeff, 10, 32]), [0, 0, 2]);
    assert_eq!(frame(&[0x85, 0x3000]), [0, 1, 0]);
}
