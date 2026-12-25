//! Project identity, owner selection and metric migrations. A stored
//! user-edited loop never crosses into the JS heap just for comparison.
const SEED:&str=concat!(
    "monitorLive\0SELECT t.conversation_id AS conversationId FROM chat_turns t JOIN conversations c ON c.id=t.conversation_id AND c.rail_turn_id=t.id WHERE t.id=? AND t.completed_at IS NULL AND t.interrupted_at IS NULL AND (EXISTS (SELECT 1 FROM owner_chats WHERE owner_id='atelier' AND t.conversation_id=owner_chats.conversation_id) OR EXISTS (SELECT 1 FROM owner_runs WHERE owner_id='atelier' AND t.conversation_id=owner_runs.conversation_id))\0",
    "monitorCount\0SELECT count(*) AS n FROM (SELECT 1 FROM owner_monitors WHERE owner_id='atelier' AND status='active' LIMIT ?) AS active_monitors\0",
    "monitorTask\0SELECT workflow_id AS workflowId FROM tasks WHERE id=?\0",
    "monitorNode\0SELECT 1 FROM workflow_nodes WHERE id=? AND workflow_id=?\0",
    "monitorCreate\0INSERT INTO owner_monitors (id, owner_id, request_id, status, conversation_id, source_turn_id, delivery, note, target, cursor, fired, created_at, updated_at) VALUES (?, 'atelier', ?, 'active', ?, ?, ?, ?, ?, ?, 0, ?, ?)\0",
    "monitorFields\0",r#"{"task":["taskId","states","stageNodeId","repeat"],"script":["command","cwd","timeoutMinutes","on"],"create":["requestId","sourceTurnId","note","delivery","task","script"],"states":["done","canceled","failed","waiting","active","missing"],"on":["exit","success","failure"],"delivery":["same_session","new_session"],"errors":["","delivery must be same_session or new_session","Give exactly one of task or script","task needs states, stageNodeId or both","task.repeat must be a boolean","script.on must be exit, success or failure"]}"#,"\0",
    "missing\0SELECT id, name FROM projects p WHERE kind='standard' AND status='active' AND NOT EXISTS (SELECT 1 FROM project_owners po WHERE po.project_id=p.id) ORDER BY sort_order, created_at, id\0",
    "link\0INSERT INTO project_owners (project_id, owner_id, created_at) VALUES (?, ?, ?)\0",
    "existing\0SELECT 1 FROM owners WHERE handle=?\0",
    "candidates\0SELECT id FROM projects WHERE name=? ORDER BY (id=?) DESC LIMIT 2\0",
    "pending\0SELECT 1 FROM efficiency_meta WHERE key='dispatch_project_cleared'\0",
    "clear\0UPDATE owners SET project_id=NULL WHERE handle='dispatch' AND kind='loop'\0",
    "cleared\0INSERT OR IGNORE INTO efficiency_meta (key,value) VALUES ('dispatch_project_cleared',?)\0",
    "metrics\0SELECT id, typeof(loop)='text' AND loop=? COLLATE BINARY AS legacy FROM owners WHERE handle='dispatch' AND NOT EXISTS (SELECT 1 FROM efficiency_meta WHERE key='dispatch_metrics_v2')\0",
    "points\0SELECT id, 0 AS legacy FROM owners WHERE handle='dispatch' AND NOT EXISTS (SELECT 1 FROM efficiency_meta WHERE key='dispatch_metrics_points_v2')\0",
    "retire\0UPDATE owner_metrics SET status='retired' WHERE owner_id=? AND kind='builtin' AND key=? AND status='active'\0",
    "replace\0UPDATE owner_metrics SET status='retired' WHERE owner_id=? AND kind='builtin' AND key=? AND status IN ('active','proposed')\0",
    "present\0SELECT 1 FROM owner_metrics WHERE owner_id=? AND kind='builtin' AND key=? AND status IN ('active','proposed')\0",
    "revise\0UPDATE owners SET loop=?, updated_at=? WHERE id=?\0",
    "record\0INSERT INTO efficiency_meta (key, value) VALUES (?, ?)\0",
    "legacy\0","Raise delivered work per unit of quota across Atelier's workflows. Read `efficiency.report` daily. Own repeated execution errors and extract verified scripts, stage instructions or skills using docs/workflow-friction.md in the Atelier source checkout and existing wakes. You may change workflow stage nodes (runtime, model, fallback model, goal) with `workflow.nodeUpdate`, and the tier routing descriptions of the tier workflows with `workflow.update`. Record every change with `changeRecord.create` (category 'workflow', expectedEffect naming the metric you expect to move) before or right after making it. Never edit measurement files (MEASUREMENT_PATHS) or the price table. Judge a change only after its cell has at least 5 delivered tasks.","\0",
);

#[no_mangle]
pub extern "C" fn seed_ptr() -> *const u8 {
    SEED.as_ptr()
}
#[no_mangle]
pub extern "C" fn seed_len() -> usize {
    SEED.len()
}

// Retire v1 points separately. No new series for an owner who never
// opted into that metric. The general set is installed unconditionally.
#[no_mangle]
pub extern "C" fn install_metrics(points: bool, retired: bool) -> bool {
    !points || retired
}

#[test]
fn independent_metric_upgrades() {
    assert!(install_metrics(false, false));
    assert!(!install_metrics(true, false));
    assert!(install_metrics(true, true));
    let plans: Vec<_> = SEED.split_terminator('\0').collect();
    assert_eq!(plans.len(), 42);
    assert!(plans[27].contains("COLLATE BINARY"));
}
// Shared bounds for each owner sweep. Live authorization, opt-in, admission
// and persistence are checked by the host.
#[no_mangle]
pub extern "C" fn owner_limit(index: usize) -> u32 {
    [9, 8 * 60 + 30, 4, 150, 200, 40, 8, 80, 10]
        .get(index)
        .copied()
        .unwrap_or_default()
}

/// The query gives precedence to the configured project if supplied. Without
/// that identity the name must be unique. Two matches prove ambiguity.
#[no_mangle]
pub extern "C" fn project_match(count: usize, preferred: bool) -> bool {
    count == 1 || (count > 1 && preferred)
}

#[no_mangle]
pub extern "C" fn monitor_timeout(value: f64, min: f64, max: f64) -> bool {
    value.abs() <= 9_007_199_254_740_991. && value.trunc() == value && !(value < min || value > max)
}

#[no_mangle]
pub extern "C" fn review_due(hour: f64, project: bool) -> bool {
    !project && hour >= owner_limit(0) as f64
}
#[no_mangle]
pub extern "C" fn sample_due(minute: f64) -> bool {
    minute >= owner_limit(1) as f64
}
#[no_mangle]
pub extern "C" fn backoff(now: f64, failed: f64, delay: f64) -> bool {
    failed != 0. && now - failed < delay
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preferred_identity_is_the_only_tiebreaker() {
        assert!(!project_match(0, true));
        assert!(project_match(1, false));
        assert!(!project_match(2, false));
        assert!(project_match(2, true));
    }
    #[test]
    fn timeout_respects_the_host_version() {
        assert!(!monitor_timeout(0., 1., 360.));
        assert!(monitor_timeout(0., 0., 360.));
        assert!(monitor_timeout(360., 1., 360.));
        assert!(!monitor_timeout(1.5, 1., 360.));
        assert!(!monitor_timeout(9007199254740992., 0., f64::INFINITY));
        assert!(!monitor_timeout(f64::NAN, 0., 360.));
    }
    #[test]
    fn review_and_backoff_boundaries() {
        assert!(!review_due(8., false));
        assert!(!review_due(9., true));
        assert!(review_due(9., false));
        assert!(!sample_due(509.));
        assert!(sample_due(510.));
        assert!(backoff(99., 90., 10.));
        assert!(!backoff(100., 90., 10.));
        assert!(!backoff(1., 0., 10.));
    }
}

// Validate in wire order. Reject malformed deliveries before inspecting targets,
// and empty subscriptions before validating the optional repeat flag.
#[no_mangle]
pub extern "C" fn monitor_target(delivery: bool, task: bool, script: bool) -> u32 {
    if !delivery {
        1
    } else if task == script {
        2
    } else {
        0
    }
}
#[no_mangle]
pub extern "C" fn monitor_task(states: bool, stage: bool, repeat: bool, is_boolean: bool) -> u32 {
    if !states && !stage {
        3
    } else if repeat && !is_boolean {
        4
    } else {
        0
    }
}
#[test]
fn monitor_constraints() {
    for bits in 0usize..16 {
        let flag = |i: i32| (bits & (1 << i)) != 0;
        assert_eq!(
            monitor_target(flag(0), flag(1), flag(2)),
            [1, 2, 1, 0, 1, 0, 1, 2][bits & 7]
        );
        assert_eq!(
            monitor_task(flag(0), flag(1), flag(2), flag(3)),
            [3, 0, 0, 0, 3, 4, 4, 4, 3, 0, 0, 0, 3, 0, 0, 0][bits]
        );
    }
}
