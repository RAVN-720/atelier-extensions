//! Recovery eligibility only. Source identity, approvals, receipts, graph
//! checks and all writes remain bound to the host's database transaction.

#[no_mangle]
pub extern "C" fn handoff_open(
    active: bool,
    done: bool,
    routed: bool,
    generation: f64,
    id_len: u32,
) -> bool {
    (active || (done && !routed))
        && (1.0..=9_007_199_254_740_991.0).contains(&generation)
        && generation.trunc() == generation
        && (1..=200).contains(&id_len)
}

/// Each count saturates at two: only an empty or unique frontier may resume.
/// A done visit that emitted a signal can only hand off straight to End.
/// The caller must verify each emitted signal and the original plan receipt.
#[no_mangle]
pub extern "C" fn recovery_position(
    active: u32,
    unrouted: u32,
    emitted: u32,
    active_end: bool,
) -> u32 {
    match (active, unrouted, emitted) {
        (0, 0, 0) => 1,               // check for a settled End
        (1, 0, 0) => 2,               // active visit
        (0, 1, 0) => 3,               // done, not yet emitted
        (1, 0, 1) if active_end => 4, // emitted but not marked routed
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_replay_closes_at_routing_and_invalid_inputs_fail() {
        assert!(handoff_open(true, false, true, 1., 200));
        assert!(handoff_open(false, true, false, 9_007_199_254_740_991., 1));
        assert!(!handoff_open(false, true, true, 1., 1));
        assert!(!handoff_open(false, false, false, 1., 1));
        for generation in [
            0.,
            -1.,
            1.5,
            9_007_199_254_740_992.,
            f64::NAN,
            f64::INFINITY,
        ] {
            assert!(!handoff_open(true, false, false, generation, 1));
        }
        for len in [0, 201] {
            assert!(!handoff_open(true, false, false, 1., len));
        }
    }

    #[test]
    fn frontier_rejects_competing_visits() {
        for a in 0..4 {
            for u in 0..4 {
                for e in 0..4 {
                    for end in [false, true] {
                        let expected = if e > 0 {
                            if a == 1 && end && u == 0 && e == 1 {
                                4
                            } else {
                                0
                            }
                        } else if a + u == 0 {
                            1
                        } else if a + u > 1 {
                            0
                        } else if a == 1 {
                            2
                        } else {
                            3
                        };
                        assert_eq!(recovery_position(a, u, e, end), expected);
                    }
                }
            }
        }
    }
}
