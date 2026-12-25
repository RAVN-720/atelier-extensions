//! Original intake ledger. Only scalar assessments and settlement facts
//! enter this policy. The host binds task identity and writes the receipt.
#[no_mangle]
pub extern "C" fn dimension(x: f64) -> f64 {
    if x.is_nan() {
        return x;
    }
    if x < 0.5 {
        0.
    } else if x < 1.5 {
        1.
    } else {
        2.
    }
}
#[no_mangle]
pub extern "C" fn intake_points(
    effort: f64,
    uncertainty: f64,
    scope: f64,
    verification: f64,
) -> f64 {
    1. + dimension(effort) + dimension(uncertainty) + dimension(scope) + dimension(verification)
}
#[no_mangle]
pub extern "C" fn intake_credit(points: f64, rework: f64, reopens: f64) -> f64 {
    points / (1. + 0.5 * (rework + reopens))
}
#[no_mangle]
pub extern "C" fn next_attempt(now: f64, attempts: f64) -> f64 {
    now + 600_000. * attempts
}

const KEEP: u32 = 0;
const CANCEL: u32 = 1;
const RESTORE: u32 = 2;
const REOPEN: u32 = 3;
const CREDIT: u32 = 4;
const RECREDIT: u32 = 5;
#[no_mangle]
pub extern "C" fn ledger_action(
    canceled: bool,
    done: bool,
    was_canceled: bool,
    credited: bool,
    assessed: bool,
    changed: bool,
) -> u32 {
    if canceled {
        return if was_canceled { KEEP } else { CANCEL };
    }
    // Canceled tasks retain the frozen assessment and reopen count.
    if was_canceled {
        return if done && assessed { CREDIT } else { RESTORE };
    }
    if !assessed {
        return KEEP;
    }
    if credited {
        if !done {
            return REOPEN;
        }
        return if changed { RECREDIT } else { KEEP };
    }
    if done {
        CREDIT
    } else {
        KEEP
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clamp_then_sum() {
        assert_eq!(intake_points(-0.5, 0.49999999999999994, 0.5, 1.5), 4.);
        assert_eq!(intake_points(2., 4., 4., 3.), 9.);
        assert!(dimension(f64::NAN).is_nan());
        assert_eq!(intake_credit(9., 2., 2.), 3.);
        assert_eq!(next_attempt(100., 3.), 1_800_100.);
    }
    #[test]
    fn only_repeat_completion_adds_another_reopen() {
        for (cancel, done, was_canceled, credited, scored, changed, result) in [
            (true, false, false, true, true, true, CANCEL),
            (true, false, true, false, true, true, KEEP),
            (false, true, true, false, true, true, CREDIT),
            (false, true, true, false, false, true, RESTORE),
            (false, false, false, true, true, true, REOPEN),
            (false, true, false, true, true, true, RECREDIT),
            (false, true, false, true, true, false, KEEP),
            (false, true, false, false, true, true, CREDIT),
            (false, true, false, false, false, true, KEEP),
        ] {
            assert_eq!(
                ledger_action(cancel, done, was_canceled, credited, scored, changed),
                result
            )
        }
    }
}

macro_rules! page_query {
    ($after:literal) => {
        concat!(r#"SELECT w.task_id AS taskId, w.points, w.reopens,
      t.completed_at AS completedAt, t.status AS current, w.status AS previous,
      t.completed_at IS NOT w.completed_at_seen AS changed
      FROM work_units w JOIN tasks t ON t.id=w.task_id
      WHERE "#, $after, r#" (
        (t.status='canceled')<>(w.status='canceled') OR
        (w.status='credited' AND w.points IS NOT NULL AND (t.status<>'done' OR t.completed_at IS NOT w.completed_at_seen)) OR
        (w.status='open' AND w.points IS NOT NULL AND t.status='done'))
      ORDER BY w.task_id LIMIT 256"#)
    };
}

// The signal crosses only numeric values, never a task body or a report.
#[no_mangle]
pub extern "C" fn sample_action(points: bool, measured: f64, changed: f64) -> u32 {
    if !points || measured <= changed {
        1
    } else {
        2
    }
}

#[test]
fn revisit_when_credit_changes_or_recovery_is_exhausted() {
    assert_eq!(sample_action(true, 4., 4.), 1);
    assert_eq!(sample_action(true, 5., 4.), 2);
    assert_eq!(sample_action(true, 0., f64::NAN), 2);
    assert_eq!(sample_action(false, 5., 4.), 1);
}

// Fixed statements and descriptors only. No user text enters the guest.
// Preserve the original OR IGNORE and frozen assessments. Order provisional
// samples by the unique (metric_id, date) key before recovery checks.
const PLAN: &str = concat!(
    "builtin:user_asks\0",
    r#"SELECT count(*) AS n FROM agent_interactions a LEFT JOIN conversations c ON c.id=a.conversation_id
        WHERE a.created_at>=? AND a.created_at<? AND a.scope_kind IN ('workflow-stage','chat-turn') AND COALESCE(a.task_id, c.task_id) IN (SELECT task_id FROM owner_loop_tasks WHERE owner_id=?)"#,
    "\0",
    "builtin:tasks_done\0",
    r#"SELECT count(*) AS n FROM tasks WHERE status='done' AND completed_at>=? AND completed_at<? AND id IN (SELECT task_id FROM owner_loop_tasks WHERE owner_id=?)"#,
    "\0",
    "builtin:comebacks\0",
    r#"SELECT COALESCE(SUM(extra), 0) AS n FROM (
          SELECT MAX(COUNT(DISTINCT visit_id) - 1, 0) AS extra FROM task_stage_records
          WHERE task_id IN (SELECT id FROM tasks WHERE status='done' AND completed_at>=? AND completed_at<? AND id IN (SELECT task_id FROM owner_loop_tasks WHERE owner_id=?))
            AND visit_id IS NOT NULL AND completed_at IS NOT NULL
          GROUP BY task_id, node_id)"#,
    "\0",
    "builtin:stage_failure_rate\0",
    r#"SELECT count(*) AS total,
          COALESCE(SUM(CASE WHEN status='failed' AND error_code IS NOT 'awaiting_user' AND error_code IS NOT 'account_removed' THEN 1 ELSE 0 END), 0) AS failed,
          COALESCE(SUM(CASE WHEN attempt>1 THEN 1 ELSE 0 END), 0) AS retried
        FROM task_stage_records WHERE completed_at>=? AND completed_at<? AND status IN ('done','failed') AND decided_by IS NOT 'human'
          AND task_id IN (SELECT task_id FROM owner_loop_tasks WHERE owner_id=?)"#,
    "\0",
    "builtin:hours_to_done\0",
    r#"SELECT count(*) AS n, AVG(completed_at - created_at) AS avgMs FROM tasks
        WHERE status='done' AND completed_at>=? AND completed_at<? AND id IN (SELECT task_id FROM owner_loop_tasks WHERE owner_id=?)"#,
    "\0",
    "probe_limits\0",
    "120000,65536,300,80",
    "\0",
    "pending\0",
    r#"SELECT value FROM efficiency_meta WHERE key='ledger_discovery_pending'"#,
    "\0",
    "samples\0",
    r#"SELECT date, measured_at AS measuredAt FROM owner_metric_samples WHERE metric_id=? AND error=? ORDER BY date LIMIT 256"#,
    "\0",
    "later\0",
    r#"SELECT date, measured_at AS measuredAt FROM owner_metric_samples WHERE metric_id=? AND error=? AND date>? ORDER BY date LIMIT 256"#,
    "\0",
    "project\0",
    r#"SELECT project_id AS projectId FROM tasks WHERE id = ?"#,
    "\0",
    "installed\0",
    r#"SELECT value FROM efficiency_meta WHERE key='installed_at'"#,
    "\0",
    "ensure\0",
    r#"INSERT OR IGNORE INTO work_units (task_id, origin, status, created_at, updated_at)
      SELECT id, CASE WHEN created_at < ? THEN 'backfill' ELSE 'live' END, 'open', ?, ? FROM tasks"#,
    "\0",
    "cancel\0",
    r#"UPDATE work_units SET status='canceled', credited_points=0, credited_at=?, updated_at=? WHERE task_id=?"#,
    "\0",
    "open\0",
    r#"UPDATE work_units SET status='open', credited_points=NULL, credited_at=NULL, reopens=?, updated_at=? WHERE task_id=?"#,
    "\0",
    "credit\0",
    r#"UPDATE work_units SET status='credited', credited_points=?, credited_at=?, completed_at_seen=?,
      rework_rounds=?, reopens=?, updated_at=? WHERE task_id=?"#,
    "\0",
    "assessment\0",
    r#"SELECT w.task_id AS taskId, w.assess_attempts AS attempts, t.title,
      CASE WHEN instr(t.notes,char(0))>0 THEN t.notes ELSE substr(t.notes,1,2000) END AS notes
      FROM work_units w JOIN tasks t ON t.id = w.task_id
      WHERE w.points IS NULL AND w.status <> 'canceled' AND w.assess_attempts < ? AND (w.next_assess_at IS NULL OR w.next_assess_at <= ?)
      ORDER BY t.created_at DESC LIMIT ?"#,
    "\0",
    "freeze\0",
    r#"UPDATE work_units SET points=?, assessment=?, assessed_at=?, updated_at=? WHERE task_id=? AND points IS NULL"#,
    "\0",
    "retry\0",
    r#"UPDATE work_units SET assess_attempts=?, next_assess_at=?, updated_at=? WHERE task_id=?"#,
    "\0",
    "page\0",
    page_query!(""),
    "\0",
    "next\0",
    page_query!("w.task_id > ? AND"),
    "\0",
    "WORK_LEDGER_PROMPT\0",
    r#"Assess the work a task needs on four dimensions, each an integer 0–2: effort = amount of work; uncertainty = unknowns/research; scope = affected systems/people; verification = cost of proving it works. Judge the task as written, not how it went. Return exactly one JSON object: {"dimensions":{"effort":0,"uncertainty":0,"scope":0,"verification":0},"reason":"one short sentence"}."#,
    "\0",
    "live\0",
    r#"eff_tokens_per_task,eff_points_v2_per_mtok,eff_rework_token_share,eff_overhead_token_share,eff_ledger_coverage"#,
    "\0",
    "retired\0",
    r#"eff_points_per_pct,eff_rework_cost_share,eff_overhead_share,eff_usage_coverage"#,
    "\0",
    "legacy\0",
    r#"eff_points_per_mtok"#,
    "\0",
    "POINTS_PROVISIONAL\0",
    r#"部分交付尚未計入點數，計入後會更新"#,
    "\0",
    "limits\0",
    "256,5,2,2000,180000,604800000",
);

#[no_mangle]
pub extern "C" fn ledger_ptr() -> *const u8 {
    PLAN.as_ptr()
}
#[no_mangle]
pub extern "C" fn ledger_len() -> usize {
    PLAN.len()
}

#[test]
fn stable_bounds_and_page_cursor() {
    let parts: Vec<_> = PLAN.split('\0').collect();
    assert_eq!(parts.len() % 2, 0);
    let catalog: std::collections::BTreeMap<_, _> = parts
        .chunks_exact(2)
        .map(|pair| (pair[0], pair[1]))
        .collect();
    assert_eq!(catalog.len() * 2, parts.len());
    let bounds: Vec<_> = catalog["limits"].split(',').collect();
    assert_eq!(bounds.len(), 6);
    assert!(catalog["page"].ends_with(&format!("LIMIT {}", bounds[0])));
    assert_eq!(
        catalog["next"].replace("w.task_id > ? AND", ""),
        catalog["page"]
    );
    assert!(catalog["assessment"].contains(&format!("substr(t.notes,1,{})", bounds[3])));
}

// Preserve the JS nearest-integer rule at negative halves and signed zero.
#[no_mangle]
pub extern "C" fn daily_value(hours: bool, count: f64, value: f64) -> f64 {
    if count == 0. || count.is_nan() {
        return f64::NAN;
    }
    if !hours {
        return value / count;
    }
    let x = value / 3_600_000. * 100.;
    let lower = x.floor();
    let rounded = if x - lower >= 0.5 { lower + 1. } else { lower };
    rounded.copysign(x) / 100.
}

// No probe bytes enter the guest. Keep the first stack's trailing cause
// since the last throw or caret marker. With no cause, use the last line.
#[no_mangle]
pub extern "C" fn probe_line(frame: bool, marker: bool, have_cause: bool, closed: bool) -> u32 {
    match (closed, frame, have_cause, marker) {
        (true, ..) => 0,
        (_, true, true, _) => 1,
        (_, true, false, _) => 2,
        (_, _, _, true) => 3,
        _ => 4,
    }
}
#[test]
fn probe_stack_boundaries() {
    assert_eq!(probe_line(false, false, false, false), 4);
    assert_eq!(probe_line(false, true, true, false), 3);
    assert_eq!(probe_line(true, false, false, false), 2);
    assert_eq!(probe_line(false, false, false, true), 0);
    assert_eq!(probe_line(true, false, true, false), 1);
    assert!(daily_value(false, 0., 3.).is_nan());
    assert_eq!(daily_value(false, 9., 3.), 1. / 3.);
    assert_eq!(daily_value(true, 1., 18000.), 0.01);
    assert_eq!(
        daily_value(true, 1., -18000.).to_bits(),
        (-0.0_f64).to_bits()
    );
}
