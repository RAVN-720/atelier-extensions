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

// Return a frozen payload across the database boundary only after SQLite
// has checked its byte length. The host also checks the resulting UTF-8 size.
// Ship each key with its SQL so reordering reads cannot rebind a write.
const QUERIES: &str = concat!(
    "handoffs\0",
    r"SELECT COUNT(*) AS n FROM release_merge_handoffs WHERE lifecycle_id=? AND generation=? AND mode_generation<?",
    "\0",
    "receipts\0",
    r"SELECT COUNT(*) AS n FROM release_stage_receipts WHERE task_id=? AND generation=? AND kind<>'wait' AND json_valid(payload) AND json_extract(payload,'$.modeGeneration')<?",
    "\0",
    "holding\0",
    r"SELECT id FROM release_effects WHERE lifecycle_id=? AND state IN ('sending','uncertain','blocked') LIMIT 1",
    "\0",
    "proof\0",
    r"SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='merge'",
    "\0",
    "notice\0",
    r"SELECT id FROM release_effects WHERE lifecycle_id=? AND kind='merged_notice' AND state='confirmed'",
    "\0",
    "evidence\0",
    r"SELECT id FROM release_evidence WHERE lifecycle_id=?",
    "\0",
    "running\0",
    r"SELECT id FROM task_stage_records WHERE visit_id=? AND status='running'",
    "\0",
    "visit\0",
    r"SELECT node_id FROM task_node_visits WHERE id=? AND task_id=? AND status='active'",
    "\0",
    "previous\0",
    r"SELECT status,created_at,user_paused_at FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1",
    "\0",
    "route\0",
    r"INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,output,created_at,completed_at)
      VALUES(?,?,?,?,'done',?,?,?)",
    "\0",
    "candidates\0",
    r"SELECT e.id,l.task_id,l.generation,e.kind,e.logical_key,e.state,
      COALESCE(json_extract(l.subject,'$.sourceIssue.id'),'local:'||l.task_id) AS scope
    FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id JOIN tasks t ON t.id=l.task_id
    WHERE (e.state IN ('uncertain','sending') OR (e.state='pending' AND json_valid(e.readback)
      AND json_extract(e.readback,'$.safeRetry.kind')='no_mutation_dispatched'
      AND (json_extract(e.readback,'$.safeRetry.modeGeneration')=? OR json_type(e.readback,'$.safeRetry.repairReceipt')='text')
      AND json_extract(e.readback,'$.safeRetry.payloadHash')=e.payload_hash
      AND json_extract(e.readback,'$.safeRetry.subjectDigest')=l.subject_digest)) AND e.next_at<=? AND e.id>? AND l.state='active'
      AND t.status='in_progress' AND t.workflow_id=l.workflow_id
      AND (json_type(l.subject,'$.sourceIssue.id') IS NOT 'text'
        OR COALESCE(json_extract(l.subject,'$.sourceIssue.provider'),?) IN (SELECT value FROM json_each(?)))
    ORDER BY e.id LIMIT 100",
    "\0",
    "payload\0",
    r"SELECT payload FROM release_effects WHERE id=? AND length(CAST(payload AS BLOB))<=65536",
    "\0",
    "defer\0",
    r"UPDATE release_effects SET next_at=MAX(next_at,?) WHERE id=? AND state IN ('uncertain','sending','pending')",
    "\0",
    "current\0",
    r"SELECT state,readback,payload_hash FROM release_effects WHERE id=?",
    "\0",
    "active\0",
    r"SELECT v.id,n.kind,v.status FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND v.status='active' LIMIT 2",
    "\0",
    "unrouted\0",
    r"SELECT v.id,n.kind,v.status FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND v.status='done' AND v.routed_at IS NULL AND n.kind<>'end' AND NOT EXISTS (SELECT 1 FROM workflow_tokens t WHERE t.source_visit_id=v.id) LIMIT 2",
    "\0",
    "unmarked\0",
    r"SELECT v.id,n.kind,v.status FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND v.status='done' AND v.routed_at IS NULL AND n.kind<>'end' AND EXISTS (SELECT 1 FROM workflow_tokens t WHERE t.source_visit_id=v.id) LIMIT 2",
    "\0",
    "pending\0",
    r"SELECT id FROM workflow_tokens WHERE task_id=? AND status='pending'",
    "\0",
    "signals\0",
    r"SELECT COUNT(*) AS total,
        SUM(status IS NOT 'consumed' OR consumed_by_visit_id IS NOT ?) AS invalid
      FROM workflow_tokens WHERE source_visit_id=?",
    "\0",
    "paused\0",
    r"SELECT visit_id FROM work_sessions WHERE visit_id=? AND (paused<>0 OR dialogue_id IS NOT NULL)",
    "\0",
    "record\0",
    r"SELECT id,status,CASE WHEN status='done' AND user_paused_at IS NULL THEN output END AS output,user_paused_at FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1",
    "\0",
    "committed\0",
    r"SELECT output FROM task_node_visits WHERE id=? AND task_id=? AND status='done'",
    "\0",
    "receipt\0",
    r"SELECT kind,generation,payload FROM release_stage_receipts WHERE id=? AND task_id=? AND visit_id=? AND record_id=?",
    "\0",
    "state\0",
    r"SELECT state FROM release_effects WHERE id=?",
    "\0",
    "clear\0",
    r"UPDATE task_node_visits SET merge_handoff_reason=NULL WHERE id=? AND (status='active' OR routed_at IS NULL OR ?)",
    "\0",
    "initialDue\0",
    r"SELECT slot_id,plan_revision,due_at,status,definition FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id='initial' AND status NOT IN ('pass','superseded','canceled') ORDER BY due_at,slot_id LIMIT 1",
    "\0",
    "observationDue\0",
    r"SELECT slot_id,plan_revision,due_at,status,definition FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id<>'initial' AND status NOT IN ('pass','superseded','canceled') ORDER BY due_at,slot_id LIMIT 1",
    "\0",
    "claimSlot\0",
    r"SELECT status,visit_id,lease_until,plan_revision,slot_id,fence FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?",
    "\0",
    "claimRunners\0",
    r"SELECT task_id,visit_id,lease_until FROM release_rounds r JOIN release_lifecycles l ON l.id=r.lifecycle_id WHERE r.status IN ('claimed','running') AND l.state='active' AND NOT (r.lifecycle_id=? AND r.plan_revision=? AND r.slot_id=?)",
    "\0",
    "claimRecoveries\0",
    r"SELECT task_id,visit_id,lease_until FROM release_recovery_leases",
    "\0",
    "recoveryRunners\0",
    r"SELECT r.visit_id,l.task_id,r.lease_until FROM release_rounds r JOIN release_lifecycles l ON l.id=r.lifecycle_id WHERE r.status IN ('claimed','running') AND l.state='active'",
    "\0",
    "recoveryLeases\0",
    r"SELECT visit_id,task_id,lease_until FROM release_recovery_leases",
    "\0",
    "hold\0",
    r"UPDATE task_node_visits SET merge_handoff_reason=? WHERE id=? AND (status='active' OR routed_at IS NULL OR ?)",
    "\0",
);

#[no_mangle]
pub extern "C" fn recovery_ptr() -> *const u8 {
    QUERIES.as_ptr()
}
#[no_mangle]
pub extern "C" fn recovery_len() -> usize {
    QUERIES.len()
}
#[no_mangle]
pub extern "C" fn has_capacity(busy: u32) -> bool {
    busy < 2
}
#[no_mangle]
pub extern "C" fn scan_open(active: bool, circuit: bool, cooling: bool, busy: u32) -> bool {
    active && !circuit && !cooling && has_capacity(busy)
}

/// A pending intent needs a no-dispatch marker for the original payload
/// from this generation or one bound to a circuit repair.
#[no_mangle]
pub extern "C" fn effect_current(
    same_mode: bool,
    sending: bool,
    uncertain: bool,
    confirmed: bool,
    was_pending: bool,
    pending: bool,
    no_dispatch: bool,
    same_generation: bool,
    repaired: bool,
    hash_matches: bool,
) -> bool {
    same_mode
        && (sending
            || uncertain
            || confirmed
            || (was_pending
                && pending
                && no_dispatch
                && (same_generation || repaired)
                && hash_matches))
}

#[no_mangle]
pub extern "C" fn signals_valid(emitted: bool, all_consumed: bool) -> bool {
    emitted && all_consumed
}

#[no_mangle]
pub extern "C" fn receipt_matches(verified: bool, same_plan: bool, numeric_mode: bool) -> bool {
    verified && same_plan && numeric_mode
}

#[test]
fn pending_is_never_retried_without_unchanged_intent_and_authority() {
    for bits in 0u32..1024 {
        let b = |n: u32| bits & (1u32 << n) != 0;
        let retry = bits & 0x270 == 0x270 && bits & 0x180 != 0;
        assert_eq!(
            effect_current(b(0), b(1), b(2), b(3), b(4), b(5), b(6), b(7), b(8), b(9)),
            b(0) && (bits & 14 != 0 || retry)
        );
    }
}

#[test]
fn no_scan_when_busy_or_on_hold() {
    for busy in 0..=3 {
        assert_eq!(scan_open(true, false, false, busy), busy < 2);
        assert!(!scan_open(false, false, false, busy));
        assert!(!scan_open(true, true, false, busy));
        assert!(!scan_open(true, false, true, busy));
    }
}

// Route only from an accepted pass. The host must still verify the graph,
// current scope, saved report and release control before taking this branch.
#[no_mangle]
pub extern "C" fn round_route(observation: bool, initial: bool, pending: bool) -> u32 {
    match (observation, initial, pending) {
        (true, _, true) => 0,  // observation still due
        (_, true, true) => 1,  // schedule observation
        (_, true, false) => 2, // ready
        _ => 3,                // all checks passed
    }
}
#[no_mangle]
pub extern "C" fn route_open(paused: bool, done: bool, running: bool) -> bool {
    !paused && !done && !running
}
#[no_mangle]
pub extern "C" fn attestation_checks(handoff: bool, receipt: bool) -> u32 {
    if handoff {
        2
    } else if receipt {
        1
    } else {
        0
    }
}

#[test]
fn a_handoff_always_needs_merge_proof() {
    for receipt in [false, true] {
        assert_eq!(attestation_checks(true, receipt), 2);
        assert_eq!(attestation_checks(false, receipt), receipt as u32);
    }
}
#[test]
fn no_overwrite_of_live_paused_or_completed_attempts() {
    for b in 0..8 {
        assert_eq!(route_open(b & 1 != 0, b & 2 != 0, b & 4 != 0), b == 0);
    }
    assert_eq!(round_route(true, false, true), 0);
    assert_eq!(round_route(false, true, true), 1);
    assert_eq!(round_route(false, true, false), 2);
    assert_eq!(round_route(true, false, false), 3);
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

/// A later non-End visit supersedes earlier Ends. Ties remain eligible.
/// Propagate invalid numeric timestamps as in Math.max/Math.min.
#[no_mangle]
pub extern "C" fn latest_non_end(latest: f64, end: bool, completed: f64) -> f64 {
    if end {
        latest
    } else if latest.is_nan() || completed.is_nan() {
        f64::NAN
    } else {
        latest.max(completed)
    }
}

#[no_mangle]
pub extern "C" fn eligible_end(end: bool, routed: bool, completed: f64, latest: f64) -> bool {
    end && routed && completed >= latest
}

#[no_mangle]
pub extern "C" fn earliest_arrival(earliest: f64, arrived: f64) -> f64 {
    if earliest.is_nan() || arrived.is_nan() {
        f64::NAN
    } else {
        earliest.min(arrived)
    }
}

#[test]
fn settled_ends_require_routing_and_no_newer_work() {
    let latest = latest_non_end(10., true, 30.);
    assert_eq!(latest, 10.);
    assert!(eligible_end(true, true, 10., latest));
    assert!(!eligible_end(false, true, 20., latest));
    assert!(!eligible_end(true, false, 20., latest));
    assert!(!eligible_end(
        true,
        true,
        10.,
        latest_non_end(latest, false, 11.)
    ));
    assert!(!eligible_end(
        true,
        true,
        30.,
        latest_non_end(latest, false, f64::NAN)
    ));
    assert_eq!(
        earliest_arrival(earliest_arrival(f64::INFINITY, 51.), 21.),
        21.
    );
    assert_eq!(earliest_arrival(21., 0.), 0.);
    assert!(earliest_arrival(f64::NAN, 21.).is_nan());
}
