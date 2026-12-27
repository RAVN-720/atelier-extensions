//! Each phase ends exactly at the corresponding remaining-minute threshold.
//! The daemon uses the index directly. The browser receives the same cutoffs
//! from the schedule compiler and can only advance past its last host reading.
pub const CUTS: [i32; 3] = [5, 0, -2];
pub fn phase(left: f64) -> usize {
    CUTS.iter()
        .position(|&limit| left > limit as f64)
        .unwrap_or(CUTS.len())
}

#[test]
fn phases_include_the_exact_boundary_in_the_later_state() {
    for (i, limit) in CUTS.iter().enumerate() {
        assert_eq!(phase(*limit as f64 + 0.001), i);
        assert_eq!(phase(*limit as f64), i + 1);
        assert_eq!(phase(*limit as f64 - 0.001), i + 1);
    }
}
