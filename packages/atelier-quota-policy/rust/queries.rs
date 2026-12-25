// Read-only quota evidence queries. Count only fresh input and output tokens.
// A paused record ends at its last known timestamp. Waiting, human and script stages do not use agents.
pub(super) const EVENTS: &str = r#"WITH runs AS (SELECT r.created_at AS start, CASE WHEN r.completed_at IS NOT NULL THEN r.completed_at
      WHEN r.status = 'running' THEN ? WHEN r.status = 'failed' THEN COALESCE(r.user_paused_at, CAST(r.output_submitted_at AS INTEGER), r.created_at) END AS "end"
    FROM task_stage_records r JOIN workflow_nodes n ON n.id = r.node_id WHERE r.created_at < ? AND n.assignee_type IN ('codex','claude')), valid AS (
      SELECT start, "end" FROM runs WHERE "end" > ? AND "end" > start
    ), events AS (
      SELECT MAX(start, ?) AS at, 1 AS delta FROM valid
      UNION ALL SELECT "end", -1 FROM valid WHERE "end" < ?
    ) SELECT at, SUM(delta) AS delta FROM events GROUP BY at ORDER BY at"#;

// NOT INDEXED keeps rowid lookups for the two indexed ranges even before ANALYZE.
pub(super) const OPEN: &str = r#"SELECT t.title, COALESCE(n.name, r.node_id) AS node, e.started_at AS startedAt,
      (SELECT COALESCE(SUM(MAX(0, m.input_tokens - m.cached_input_tokens) + m.output_tokens), 0) FROM model_requests m WHERE m.root_session_id = e.session_id AND m.at > ? AND m.at <= ?) AS tokens,
      EXISTS(SELECT 1 FROM task_node_visits v JOIN agent_interactions q ON q.scope_kind = 'workflow-stage' AND q.scope_id = r.task_id
        AND q.scope_version = v.node_id || ':' || v.arrived_at AND q.status = 'pending' WHERE v.id = r.visit_id) AS formPending
    FROM token_usage_events e NOT INDEXED JOIN task_stage_records r ON r.id = e.ref_id LEFT JOIN tasks t ON t.id = e.source_id
    LEFT JOIN workflow_nodes n ON n.id = r.node_id
    WHERE e.rowid IN (
      SELECT rowid FROM token_usage_events WHERE ended_at > ?
      UNION ALL
      SELECT rowid FROM token_usage_events WHERE source = 'task' AND ended_at IS NULL)
      AND e.source = 'task' AND e.started_at <= ?
      AND (e.ended_at > ? OR (e.ended_at IS NULL AND r.status = 'running'))
    ORDER BY tokens DESC, e.started_at, e.rowid"#;

pub(super) const LANES: &str = r#"SELECT COALESCE(lane, '-') AS lane, SUM(MAX(0, input_tokens - cached_input_tokens) + output_tokens) AS tokens FROM model_requests
    WHERE at > ? AND at <= ? GROUP BY lane ORDER BY tokens DESC"#;

pub(super) const AGENTS: &str = r#"SELECT COUNT(*) AS runs, SUM(n) AS total, MAX(n) AS peak FROM (
    SELECT COUNT(DISTINCT CASE WHEN depth > 0 THEN thread_id END) AS n FROM model_requests
    WHERE at > ? AND at <= ? AND stage_record_id IS NOT NULL GROUP BY stage_record_id)"#;

pub(super) const TASKS: &str = r#"SELECT r.task_id AS taskId, t.title, SUM(MAX(0, r.input_tokens - r.cached_input_tokens) + r.output_tokens) AS tokens,
    COALESCE(w.rework_rounds, 0) AS rework FROM model_requests r LEFT JOIN tasks t ON t.id = r.task_id LEFT JOIN work_units w ON w.task_id = r.task_id
    WHERE r.at > ? AND r.at <= ? AND r.task_id IS NOT NULL GROUP BY r.task_id ORDER BY tokens DESC LIMIT ?"#;

pub(super) const STAGES: &str = r#"SELECT COALESCE(n.name, r.node_id) AS name, COUNT(DISTINCT r.stage_record_id) AS runs, SUM(MAX(0, r.input_tokens - r.cached_input_tokens) + r.output_tokens) AS tokens
    FROM model_requests r LEFT JOIN workflow_nodes n ON n.id = r.node_id
    WHERE r.at > ? AND r.at <= ? AND r.node_id IS NOT NULL GROUP BY COALESCE(n.name, r.node_id) ORDER BY tokens DESC LIMIT ?"#;

pub(super) const CHANGES: &str = r#"SELECT occurred_at AS at, category, title FROM change_records WHERE occurred_at > ? AND occurred_at <= ? ORDER BY occurred_at"#;
