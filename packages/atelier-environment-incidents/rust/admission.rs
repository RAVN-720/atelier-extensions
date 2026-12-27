//! Recheck the exact snapshot reviewed by the model, inside the host transaction.
//! The host owns SQLite, JSON equality, cancellation and all writes. No incident
//! text crosses the ABI. A missing, changed or extra row requires a fresh vote.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
enum Action {
    Retry,
    Closed,
    Duplicate,
    Shadow,
    Capacity,
    Link,
    Create,
}

#[repr(u32)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Query {
    Closed,
    Open,
    CreatedRecently,
    Active,
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "evidence")]
extern "C" {
    fn choice_unit(index: usize) -> u32;
    fn same(index: u32) -> i32;
    fn count(query: u32, window_ms: f64) -> u32;
}

const WEEK: f64 = 7. * 86_400_000.;

#[no_mangle]
pub extern "C" fn history_start(now: f64) -> f64 {
    now - WEEK
}

#[no_mangle]
pub extern "C" fn can_retry(attempt: u32) -> bool {
    attempt < 4
}

include!("../../../tools/incident-index.rs");

// Read the selector only, never a candidate or transcript. Reject an
// invalid digit or out-of-bounds index before visiting any later units.
fn candidate(length: usize, limit: usize, read: impl Fn(usize) -> u16) -> i32 {
    if length < 2 || limit == 0 || read(0) != b'i' as u16 {
        return -1;
    }
    (1..length)
        .try_fold(0, |value, i| advance(value, &[read(i)], limit))
        .map_or(-1, |value| value as i32)
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn match_index(length: usize, limit: usize) -> i32 {
    candidate(length, limit, |i| unsafe { choice_unit(i) as u16 })
}

fn decide(
    rows: u32,
    matched: bool,
    resolved: bool,
    shadow: bool,
    mut same: impl FnMut(u32) -> bool,
    mut query: impl FnMut(Query, f64) -> u32,
) -> Action {
    // The last step requires end-of-cursor, including for empty snapshots.
    if rows > 250 || !(0..=rows).all(&mut same) {
        return Action::Retry;
    }
    if query(Query::Closed, 1_800_000.) != 0 || resolved {
        return Action::Closed;
    }
    if !matched && query(Query::Open, 0.) != 0 {
        return Action::Duplicate;
    }
    if shadow {
        return Action::Shadow;
    }
    if matched {
        return Action::Link;
    }
    if super::at_capacity(
        query(Query::CreatedRecently, 600_000.),
        query(Query::Active, 0.),
    ) {
        Action::Capacity
    } else {
        Action::Create
    }
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn admit(rows: u32, matched: bool, resolved: bool, shadow: bool) -> u32 {
    decide(
        rows,
        matched,
        resolved,
        shadow,
        |i| unsafe { same(i) != 0 },
        |q, window| unsafe { count(q as u32, window) },
    ) as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_snapshot_required_including_terminator() {
        for n in [0, 1, 250] {
            for changed in 0..=n {
                let mut reads = 0;
                assert_eq!(
                    decide(
                        n,
                        false,
                        false,
                        false,
                        |i| {
                            reads += 1;
                            i != changed
                        },
                        |_, _| panic!()
                    ),
                    Action::Retry
                );
                assert_eq!(reads, changed + 1);
            }
        }
        assert_eq!(
            decide(251, false, false, false, |_| panic!(), |_, _| panic!()),
            Action::Retry
        );
    }
    #[test]
    fn priority_and_limits() {
        for bits in 0..128 {
            let bit = |i: i32| bits & (1 << i) != 0;
            let (matched, resolved, closed, duplicate, shadow, busy, full) =
                (bit(0), bit(1), bit(2), bit(3), bit(4), bit(5), bit(6));
            let action = decide(
                1,
                matched,
                resolved,
                shadow,
                |_| true,
                |q, window| match q {
                    Query::Closed => {
                        assert_eq!(window, 1_800_000.);
                        closed as u32
                    }
                    Query::Open => {
                        assert!(!matched);
                        duplicate as u32
                    }
                    Query::CreatedRecently => {
                        assert!(!matched && !shadow);
                        assert_eq!(window, 600_000.);
                        2 + busy as u32
                    }
                    Query::Active => 1 + full as u32,
                },
            );
            let expected = match (resolved || closed, matched, duplicate, shadow, busy || full) {
                (true, ..) => Action::Closed,
                (_, false, true, ..) => Action::Duplicate,
                (_, _, _, true, _) => Action::Shadow,
                (_, true, ..) => Action::Link,
                (_, _, _, _, true) => Action::Capacity,
                _ => Action::Create,
            };
            assert_eq!(action, expected);
        }
    }
    #[test]
    fn bounds() {
        assert_eq!(history_start(604_800_000.), 0.);
        assert!(can_retry(3) && !can_retry(4));
        let choose = |s: &str| {
            let units: Vec<_> = s.encode_utf16().collect();
            candidate(units.len(), 250, |i| units[i])
        };
        for value in [
            "i",
            "i-1",
            "i0.5",
            "i250",
            "i4294967296",
            "i1\n",
            "i０",
            "I0",
            "iNaN",
            "iInfinity",
        ] {
            assert_eq!(choose(value), -1);
        }
        assert_eq!(choose("i000249"), 249);
        assert_eq!(candidate(100_000, 1, |i| if i == 0 { 105 } else { 48 }), 0);
        assert_eq!(candidate(100_000, 1, |i| [105, 49][i]), -1);
    }
}

// These six immutable, parameterized reads are the only statements exposed
// by the observer kernel. The first four follow Query order. History is read
// before the model call and streamed again under the admission transaction.
static READS: [&str; 6] = [
    r#"SELECT 1 AS n FROM environment_incidents WHERE host=? AND fingerprint=? AND resolved_at IS NOT NULL
    AND (resolved_at>=? OR (resolved_at>=? AND resolution_kind IN ('false_positive','duplicate'))) LIMIT 1"#,
    r#"SELECT 1 AS n FROM environment_incidents WHERE host=? AND fingerprint=? AND resolved_at IS NULL"#,
    r#"SELECT count(*) AS n FROM environment_incidents WHERE host=? AND created_at>=?"#,
    r#"SELECT count(*) AS n FROM environment_incidents WHERE host=? AND resolved_at IS NULL"#,
    r#"SELECT id,task_id AS taskId,node_id AS nodeId,title,evidence,host,fingerprint,
    resolved_at AS resolvedAt,resolution_kind AS resolutionKind FROM environment_incidents
    WHERE host=? AND fingerprint=? AND (resolved_at IS NULL OR resolved_at>=?) ORDER BY resolved_at IS NOT NULL,resolved_at DESC,id LIMIT 250"#,
    r#"
    SELECT s.*, c.offset AS cursorOffset FROM (
    SELECT 'stage:' || r.id AS source, r.id AS runId, r.task_id AS taskId, r.node_id AS nodeId, r.visit_id AS visitId,
      'agent-runs' AS directory, r.completed_at AS completedAt
      FROM task_stage_records r JOIN task_node_visits v ON v.id=r.visit_id
      WHERE v.status='active' AND r.created_at>=? AND NOT EXISTS (SELECT 1 FROM task_stage_records newer WHERE newer.visit_id=r.visit_id AND newer.created_at>r.created_at)
    UNION ALL
    SELECT 'chat:' || r.id, r.id, c.task_id, sr.node_id, sr.visit_id, 'chat-runs', r.completed_at
      FROM chat_turns r JOIN conversations c ON c.id=r.conversation_id JOIN tasks t ON t.id=c.task_id
      LEFT JOIN task_stage_records sr ON sr.id=c.task_record_id
      WHERE t.status!='done' AND (t.workflow_id IS NULL OR sr.visit_id IS NOT NULL)
      AND r.started_at>=? AND NOT EXISTS (SELECT 1 FROM chat_turns newer WHERE newer.conversation_id=r.conversation_id AND newer.started_at>r.started_at)
    ) s LEFT JOIN environment_observer_cursors c ON c.id=s.source
    WHERE COALESCE(c.finished,0)=0
  "#,
];

#[no_mangle]
pub extern "C" fn query_ptr(i: usize) -> *const u8 {
    READS[i].as_ptr()
}
#[no_mangle]
pub extern "C" fn query_len(i: usize) -> usize {
    READS[i].len()
}

#[test]
fn read_shapes() {
    for (sql, params) in READS.into_iter().zip([4, 2, 2, 1, 3, 2]) {
        assert!(sql.trim_start().starts_with("SELECT ") && !sql.contains(';'));
        assert_eq!(sql.matches('?').count(), params);
    }
}
