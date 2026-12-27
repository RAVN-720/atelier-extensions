//! Scoreboard policy. The host resolves timestamps, provenance and SQL cursors.
#[no_mangle]
pub extern "C" fn counter_rule(index: u32) -> f64 {
    [7., 14., 20., 0.3, 2., 12. * 3_600_000.]
        .get(index as usize)
        .copied()
        .unwrap_or(f64::NAN)
}

#[no_mangle]
pub extern "C" fn stage_flags(failed: bool, awaiting: bool, removed: bool, attempt: f64) -> u32 {
    u32::from(failed && !awaiting && !removed) | (u32::from(attempt > 1.) << 1)
}

#[no_mangle]
pub extern "C" fn counter_days(days: f64) -> f64 {
    days.trunc().clamp(1., 90.)
}

/// 0 = insufficient data, 1 = ineffective, 2 = effective, -1 = regressed.
/// Keep the order of operations of the original Poisson approximation.
#[no_mangle]
pub extern "C" fn counter_decision(a: f64, n: f64, b: f64, m: f64) -> i32 {
    let min = counter_rule(2);
    if !(n > 0. && m > 0. && a + n >= min && b + m >= min) {
        return 0;
    }
    let (r1, r2) = (a / n, b / m);
    let se = (a / (n * n) + b / (m * m)).sqrt();
    let significant = (r1 - r2).abs() >= counter_rule(4) * se && r1 != r2;
    if significant && r2 > r1 && (r1 == 0. || (r2 - r1) / r1 >= counter_rule(3)) {
        -1
    } else if significant && r2 < r1 && (r1 - r2) / r1 >= counter_rule(3) {
        2
    } else {
        1
    }
}

// Both the KPI and the legacy counter use the same readiness ordering.
#[no_mangle]
pub extern "C" fn window_action(
    changed: bool,
    now: f64,
    ready: f64,
    sufficient: bool,
    extended: bool,
) -> u32 {
    if changed {
        1
    } else if now < ready {
        2
    } else if sufficient {
        3
    } else if extended {
        4
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn flags_distinguish_retries_from_failures() {
        assert_eq!(stage_flags(true, true, false, 3.), 2);
        assert_eq!(stage_flags(true, false, true, 1.), 0);
        assert_eq!(stage_flags(true, false, false, 2.), 3);
    }
    #[test]
    fn verdict_distinguishes_empty_and_unchanged() {
        assert_eq!(counter_decision(20., 0., 30., 40.), 0);
        assert_eq!(counter_decision(0., 19., 0., 20.), 0);
        assert_eq!(counter_decision(0., 20., 0., 20.), 1);
        assert_eq!(counter_decision(0., 20., 4., 20.), -1);
        assert_eq!(counter_decision(4., 20., 0., 20.), 2);
        assert_eq!(counter_decision(100., 200., 71., 200.), 1);
        assert_eq!(counter_decision(100., 200., 70., 200.), 2);
    }
    #[test]
    fn incompatible_commit_precedes_readiness_and_extension() {
        assert_eq!(window_action(true, 1., 2., true, false), 1);
        assert_eq!(window_action(false, 1., 2., true, false), 2);
        assert_eq!(window_action(false, 2., 2., true, false), 3);
        assert_eq!(window_action(false, 3., 2., false, false), 0);
        assert_eq!(window_action(false, 3., 2., false, true), 4);
    }
}

// The host binds the same half-open date range for each cursor. The status
// badge needs only its own forms, independent of task and incident history.
const QUERIES: &str = concat!(
    r#"SELECT task_id, status, error_code, attempt, completed_at FROM task_stage_records
    WHERE completed_at >= ? AND completed_at < ? AND status IN ('done','failed') AND decided_by IS NOT 'human'"#,
    "\0",
    r#"SELECT a.task_id, a.conversation_id, a.created_at, c.task_id AS conversation_task_id
    FROM agent_interactions a LEFT JOIN conversations c ON c.id = a.conversation_id
    WHERE a.created_at >= ? AND a.created_at < ? AND a.scope_kind IN ('workflow-stage','chat-turn')"#,
    "\0",
    r#"SELECT body, ended_at FROM workflow_incident_ends
    WHERE ended_at >= ? AND ended_at < ? AND json_extract(body, '$.ask') IS NOT NULL"#,
    "\0",
    r#"WITH done AS (
      SELECT id, completed_at FROM tasks WHERE status='done' AND completed_at >= ? AND completed_at < ?
    ), visits AS (
      SELECT task_id, MAX(COUNT(DISTINCT visit_id) - 1, 0) AS extra FROM task_stage_records
      WHERE task_id IN (SELECT id FROM done) AND visit_id IS NOT NULL AND completed_at IS NOT NULL GROUP BY task_id, node_id
    ), reworks AS (
      SELECT task_id, SUM(extra) AS extra FROM visits GROUP BY task_id
    ), tokens AS (
      SELECT source_id, SUM(COALESCE(input_tokens, 0)) AS input FROM token_usage_events
      WHERE source='task' AND source_id IN (SELECT id FROM done) GROUP BY source_id
    )
    SELECT d.id, d.completed_at, r.extra, t.input FROM done d
      LEFT JOIN reworks r ON r.task_id=d.id LEFT JOIN tokens t ON t.source_id=d.id"#,
    "\0",
    r#"SELECT COUNT(*) FROM agent_interactions
    WHERE created_at >= ? AND created_at < ? AND scope_kind IN ('workflow-stage','chat-turn')
    AND conversation_id <> '' AND conversation_id IN (SELECT conversation_id FROM owner_conversations)"#,
);
#[no_mangle]
pub extern "C" fn counter_sql_ptr() -> *const u8 {
    QUERIES.as_ptr()
}
#[no_mangle]
pub extern "C" fn counter_sql_len() -> usize {
    QUERIES.len()
}

#[no_mangle]
pub extern "C" fn counter_history(days: f64) -> f64 {
    if days <= counter_rule(0) {
        counter_rule(0)
    } else {
        days - 1.
    }
}

#[test]
fn history_includes_the_last_week() {
    assert_eq!(counter_history(1.), 7.);
    assert_eq!(counter_history(7.), 7.);
    assert_eq!(counter_history(8.), 7.);
    assert_eq!(counter_history(90.), 89.);
    assert_eq!(QUERIES.split('\0').count(), 5);
    assert!(QUERIES.split('\0').all(|q| q.matches('?').count() == 2));
}

// One instance per window. Fold the seven daily columns once for all five
// rates, without materializing a second copy of the per-day report.
thread_local! { static TOTALS: std::cell::Cell<[f64; 7]> = const { std::cell::Cell::new([0.; 7]) }; }

#[no_mangle]
pub extern "C" fn counter_day(
    records: f64,
    failed: f64,
    retries: f64,
    asks: f64,
    avoidable: f64,
    done: f64,
    reworks: f64,
) {
    TOTALS.with(|totals| {
        let mut values = totals.get();
        for (value, delta) in values
            .iter_mut()
            .zip([records, failed, retries, asks, avoidable, done, reworks])
        {
            *value += delta;
        }
        totals.set(values);
    })
}

#[no_mangle]
pub extern "C" fn counter_sum(index: usize) -> f64 {
    TOTALS.with(|totals| totals.get().get(index).copied().unwrap_or(f64::NAN))
}

#[no_mangle]
pub extern "C" fn counter_rate(n: f64, d: f64, scale: f64) -> f64 {
    if d == 0. {
        f64::NAN
    } else {
        scale * n / d
    }
}

#[test]
fn empty_and_partial_windows() {
    assert!(counter_rate(0., 0., 10.).is_nan());
    counter_day(3., 1., 1., 2., 1., 1., 1.);
    counter_day(1., 0., 1., 0., 0., 2., 0.);
    assert_eq!(counter_rate(counter_sum(3), counter_sum(0), 10.), 5.);
    assert_eq!(counter_rate(counter_sum(6), counter_sum(5), 1.), 1. / 3.);
}
