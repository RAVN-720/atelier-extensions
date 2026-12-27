//! Compile the fixed, read-only ledger plan once. The host supplies the
//! visit and emission predicates. Report data stays in SQLite parameters.
//! Task membership includes work performed before the delivery window.
#[path = "../horizons.rs"]
mod horizons;
use horizons::{DAY, ELIGIBLE, PEERS, ROLLING};
use serde_json::{Value, json};

const FIELDS: &[&str] = &[
    "runtime",
    "model",
    "reasoning_effort",
    "lane",
    "at",
    "input_tokens",
    "cached_input_tokens",
    "cache_write_tokens",
    "output_tokens",
    "reasoning_tokens",
    "kind",
    "parent_kind",
    "task_id",
    "stage_record_id",
    "visit_id",
    "node_id",
    "attempt",
    "is_rework",
    "helper_purpose",
];
const TASK_KIND: &str = r"(kind IN ('stage','task_chat') OR (kind = 'subagent' AND parent_kind IN ('stage','subagent','task_chat')))";
const HEADLINE: &str = "MAX(0,input_tokens-cached_input_tokens)+output_tokens";
const QUALIFIED: &str = "(MAX(0,l.input_tokens-l.cached_input_tokens)+l.output_tokens)";

const REWORK: &str = r"COALESCE(l.is_rework,(SELECT CASE WHEN __VISIT__ THEN 1 ELSE 0 END FROM task_node_visits v WHERE v.id=l.visit_id),
    CASE WHEN l.visit_id IS NULL AND (l.kind='task_chat' OR (l.kind='subagent' AND l.parent_kind='task_chat')) THEN 0 END)";

fn plan() -> Value {
    let tokens = format!(
        r"COUNT(*) AS requests, COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)),0) AS uncachedInput,
  COALESCE(SUM(cache_write_tokens),0) AS cacheWrite, COALESCE(SUM(cached_input_tokens),0) AS cachedInput,
  COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(reasoning_tokens),0) AS reasoning,
  COALESCE(SUM({HEADLINE}),0) AS headline"
    );
    json!({
        "columns": FIELDS,
        "cte": projection(),
        "horizon": { "day": DAY, "history": ELIGIBLE + PEERS, "oldest": ELIGIBLE, "lead": ROLLING - DAY },
        "queries": {
            "tasks": r"SELECT d.task_id AS id, t.complexity AS assessment, COALESCE(w.credited_points,0) AS points,
    t.project_id AS projectId,p.name AS projectName,wf.name AS workflowName,f.name AS forkedFromName
    FROM delivered d JOIN work_units w ON w.task_id=d.task_id LEFT JOIN tasks t ON t.id=d.task_id
    LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN workflows wf ON wf.id=t.workflow_id LEFT JOIN workflows f ON f.id=wf.forked_from_workflow_id",
            "parts": format!(r"SELECT task_id AS taskId, CASE WHEN lane IN ('codex1','codex2','claude') OR lane GLOB 'codex-*' OR lane GLOB 'claude-*' THEN lane ELSE 'unknown' END AS lane,
    COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,{tokens}
    FROM task_ledger GROUP BY task_id,lane,runtime,model,reasoning_effort"),
            "shares": format!(r"SELECT COALESCE(SUM(CASE WHEN ({REWORK})=1 THEN {HEADLINE} ELSE 0 END),0) AS rework,
    COALESCE(SUM(CASE WHEN attempt>1 AND ({REWORK})=0 THEN {HEADLINE} ELSE 0 END),0) AS retry,
    COALESCE(SUM(CASE WHEN ({REWORK}) IS NULL THEN {HEADLINE} ELSE 0 END),0) AS unclassified FROM task_ledger l"),
            "records": r"SELECT r.task_id AS taskId,r.id,r.node_id AS nodeId,COALESCE(r.visit_id,r.id) AS visitKey,
    COALESCE((SELECT MAX(l.is_rework) FROM task_ledger l WHERE l.stage_record_id=r.id),
      CASE WHEN v.id IS NOT NULL THEN CASE WHEN __VISIT__ THEN 1 ELSE 0 END END) AS rework,
    COALESCE(n.workflow_id,t.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,
    COALESCE(n.name,r.node_id) AS nodeName,COALESCE(n.assignee_type,'') AS runtime,0 AS retained
    FROM task_stage_records r JOIN delivered d ON d.task_id=r.task_id LEFT JOIN tasks t ON t.id=r.task_id
    LEFT JOIN task_node_visits v ON v.id=r.visit_id LEFT JOIN workflow_nodes n ON n.id=r.node_id LEFT JOIN workflows w ON w.id=COALESCE(n.workflow_id,t.workflow_id)
    UNION ALL
    SELECT l.task_id AS taskId,l.stage_record_id AS id,l.node_id AS nodeId,COALESCE(l.visit_id,l.stage_record_id) AS visitKey,MAX(l.is_rework) AS rework,
      COALESCE(n.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,COALESCE(n.name,l.node_id) AS nodeName,
      COALESCE(n.assignee_type,MAX(CASE WHEN l.kind<>'subagent' THEN l.runtime END),MAX(l.runtime),'') AS runtime,1 AS retained
    FROM task_ledger l LEFT JOIN tasks t ON t.id=l.task_id LEFT JOIN workflow_nodes n ON n.id=l.node_id LEFT JOIN workflows w ON w.id=n.workflow_id
    WHERE l.stage_record_id IS NOT NULL AND l.node_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM task_stage_records r WHERE r.id=l.stage_record_id)
    GROUP BY l.stage_record_id,l.node_id,COALESCE(l.visit_id,l.stage_record_id)",
            "usage": format!(r"SELECT stage_record_id AS stageRecordId,COALESCE(runtime,'unknown') AS runtime,
    COALESCE(model,'unknown') AS model,reasoning_effort AS effort,{tokens},
    SUM(CASE WHEN kind='subagent' THEN {HEADLINE} ELSE 0 END) AS subagent,
    SUM(CASE WHEN attempt>1 THEN {HEADLINE} ELSE 0 END) AS retry
    FROM task_ledger WHERE stage_record_id IS NOT NULL GROUP BY stage_record_id,runtime,model,reasoning_effort"),
            "emissions": r"SELECT s.node_id AS nodeId,SUM(CASE WHEN EXISTS
    (SELECT 1 FROM task_node_visits p WHERE p.task_id=k.task_id AND p.node_id=k.to_node_id AND p.created_at<k.created_at) THEN 1 ELSE 0 END) AS rejections
    FROM workflow_tokens k JOIN workflow_edges g ON g.id=k.edge_id JOIN task_node_visits s ON s.id=k.source_visit_id
    WHERE k.task_id IN (SELECT task_id FROM delivered) AND __EMISSION__
      AND k.source_visit_id IN (SELECT visit_id FROM task_stage_records WHERE task_id IN (SELECT task_id FROM delivered)) GROUP BY s.node_id",
            "assignments": r"SELECT task_id AS taskId,node_id AS nodeId,
      record_id AS recordId,visit_id AS visitId,cell_json AS cell FROM model_routing_assignments
      WHERE task_id IN (SELECT task_id FROM delivered) ORDER BY created_at,id",
            "profiles": r"SELECT task_id AS taskId,node_id AS nodeId,cell_json AS cell
      FROM model_task_profiles WHERE task_id IN (SELECT task_id FROM delivered)",
            "window": format!(r"SELECT kind,CASE WHEN {TASK_KIND} THEN 1 ELSE 0 END AS task,
    CASE WHEN kind='helper' THEN COALESCE(NULLIF(helper_purpose,''),'輔助呼叫') ELSE kind END AS label,{tokens}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('outside','unknown') GROUP BY kind,task,label"),
            "models": format!(r"SELECT COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,{tokens}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('unknown','outside') GROUP BY runtime,model,reasoning_effort"),
            "scored": r"SELECT COUNT(*) AS n,COUNT(w.points) AS scored FROM tasks t LEFT JOIN work_units w ON w.task_id=t.id
    WHERE t.status='done' AND t.completed_at>=? AND t.completed_at<=?",
            "v2": format!(r", live AS (SELECT task_id,credited_points,state FROM work_points_v2 WHERE version=@v2 AND state IN ('credited','covered') AND live_at>=@from AND live_at<=@to)
    SELECT (SELECT COALESCE(SUM(credited_points),0) FROM live WHERE state='credited') AS points,
    (SELECT COALESCE(SUM({HEADLINE}),0) FROM ledger WHERE task_id IN (SELECT task_id FROM live) AND {TASK_KIND}) AS headline"),
            "samples": format!(include_str!("../../sql/samples.sql"), headline = QUALIFIED, task = TASK_KIND),
            "breakdown": format!(include_str!("../../sql/breakdown.sql"), headline = QUALIFIED, task = TASK_KIND, rework = REWORK),
            "deliveries": format!(include_str!("../../sql/deliveries.sql"), headline = QUALIFIED, task = TASK_KIND)
        }
    })
}

fn main() {
    println!("{}", plan());
}

fn projection() -> String {
    let columns = FIELDS.join(",");
    let projection = FIELDS
        .iter()
        .enumerate()
        .map(|(index, name)| format!("json_extract(value,'$[{index}]') AS {name}"))
        .collect::<Vec<_>>()
        .join(",");
    // Apply the delivered task filter inside each UNION branch, retaining
    // indexed access to model_requests for repeated consumers.
    format!(
        r"WITH fallback_ledger AS (SELECT {projection} FROM json_each(@fallback)),
    ledger AS (SELECT {columns} FROM model_requests UNION ALL SELECT * FROM fallback_ledger),
    delivered AS (SELECT task_id FROM work_units WHERE status='credited' AND credited_at>=@from AND credited_at<=@to),
    task_ledger AS (SELECT {columns} FROM model_requests WHERE task_id IN (SELECT task_id FROM delivered) AND {TASK_KIND}
      UNION ALL SELECT * FROM fallback_ledger WHERE task_id IN (SELECT task_id FROM delivered) AND {TASK_KIND})"
    )
}

#[test]
fn each_field_has_one_slot() {
    let fields = FIELDS;
    let sql = projection();
    assert_eq!(fields.len(), 19);
    for (i, name) in fields.iter().enumerate() {
        assert_eq!(
            sql.matches(&format!("json_extract(value,'$[{i}]') AS {name}"))
                .count(),
            1
        );
    }
    assert_eq!(sql.matches(TASK_KIND).count(), 2);
    assert_eq!(sql.matches("@fallback").count(), 1);
}

#[test]
fn only_the_host_predicates_stay_open() {
    let data = plan();
    let queries = data["queries"].as_object().unwrap();
    assert_eq!(queries.len(), 15);
    for (key, value) in queries {
        let sql = value.as_str().unwrap();
        let visits = match key.as_str() {
            "shares" => 3,
            "records" | "breakdown" => 1,
            _ => 0,
        };
        assert_eq!(sql.matches("__VISIT__").count(), visits, "{key}");
        assert_eq!(
            sql.matches("__EMISSION__").count(),
            usize::from(key == "emissions"),
            "{key}"
        );
        assert!(
            !sql.replace("__VISIT__", "")
                .replace("__EMISSION__", "")
                .contains("__")
        );
        assert!(!sql.contains(';'));
    }
}
