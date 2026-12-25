//! Shared SQL and positional projection. A report binds only values, never
//! field names or SQL from the host. Keep task membership independent of
//! the request window so pre-window work still contributes to delivery.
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
const TOKEN_SUM: &str = r"COUNT(*) AS requests, COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)),0) AS uncachedInput,
  COALESCE(SUM(cache_write_tokens),0) AS cacheWrite, COALESCE(SUM(cached_input_tokens),0) AS cachedInput,
  COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(reasoning_tokens),0) AS reasoning,
  COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)+output_tokens),0) AS headline";

pub(super) fn projection() -> Option<Vec<u8>> {
    let columns = FIELDS.join(",");
    let projection = FIELDS
        .iter()
        .enumerate()
        .map(|(index, name)| format!("json_extract(value,'$[{index}]') AS {name}"))
        .collect::<Vec<_>>()
        .join(",");
    // Apply the delivered task filter inside each UNION branch, retaining
    // indexed access to model_requests for repeated consumers.
    let sql = format!(
        r"WITH fallback_ledger AS (SELECT {projection} FROM json_each(@fallback)),
    ledger AS (SELECT {columns} FROM model_requests UNION ALL SELECT * FROM fallback_ledger),
    delivered AS (SELECT task_id FROM work_units WHERE status='credited' AND credited_at>=@from AND credited_at<=@to),
    task_ledger AS (SELECT {columns} FROM model_requests WHERE task_id IN (SELECT task_id FROM delivered) AND {TASK_KIND}
      UNION ALL SELECT * FROM fallback_ledger WHERE task_id IN (SELECT task_id FROM delivered) AND {TASK_KIND})"
    );
    serde_json::to_vec(&(FIELDS, sql, TASK_KIND, TOKEN_SUM)).ok()
}

#[test]
fn each_field_has_one_slot() {
    let (fields, sql, _, _): (Vec<String>, String, String, String) =
        serde_json::from_slice(&projection().unwrap()).unwrap();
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
