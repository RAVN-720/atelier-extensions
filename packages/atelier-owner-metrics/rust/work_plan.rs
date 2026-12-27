//! Compile the host's work-point queries and scalar rules from the same
//! sources as the numeric Wasm policy. No SQL decoding in the hot path.
mod points;
use std::collections::BTreeMap;

// A compact page only holds the id, origin and rowid. Larger pages amortize
// rebuilding the host's owner-task union, independent of complexity size.
const PAGE_SIZE: usize = 2048;

fn quoted(text: &str) -> String {
    // SQL and field names are static printable ASCII. Reject characters
    // that Rust would escape differently from JSON.
    assert!(text.bytes().all(|b| b == b'\n' || (32..=126).contains(&b)));
    format!("{text:?}")
}

fn queries() -> String {
    let mut sql = BTreeMap::new();
    for entry in include_str!("work_points.sql").trim().split("\n\n") {
        let (name, query) = entry.strip_prefix("-- ").unwrap().split_once('\n').unwrap();
        assert!(name.bytes().all(|b| b.is_ascii_alphabetic()));
        assert!(!query.is_empty() && sql.insert(name, query.to_owned()).is_none());
    }
    let base = sql.remove("eligible").unwrap();
    assert_eq!(base.matches("{owners}").count(), 1);
    assert_eq!(base.matches('?').count(), 1);
    for (key, cursor) in [("eligible", ""), ("later", " AND t.rowid > ?")] {
        let page = format!("{base}{cursor} ORDER BY t.rowid LIMIT {PAGE_SIZE}");
        assert!(sql.insert(key, page).is_none());
    }
    assert!(sql
        .insert("stages", points::DELIVERY_ROWS.to_owned())
        .is_none());
    sql.iter()
        .map(|(key, query)| format!("{}:{}", quoted(key), quoted(query)))
        .collect::<Vec<_>>()
        .join(",\n")
}

fn main() {
    let names = [
        "backfillMs",
        "batch",
        "maxAttempts",
        "backoffMs",
        "timeoutMs",
        "checksPerDay",
        "checkEveryMs",
        "driftWindowMs",
        "failedRetryMs",
        "mainlineEveryMs",
        "mainlineWindowMs",
        "mainlineBatch",
    ];
    let rules = names
        .iter()
        .enumerate()
        .map(|(index, name)| {
            let value = points::point_rule(index);
            assert!(value.is_finite() && value > 0.);
            format!("{}:{value}", quoted(name))
        })
        .collect::<Vec<_>>()
        .join(",");
    assert!(points::point_rule(names.len()).is_nan());
    let tags = [
        "deployed",
        "deployed_needs_uat",
        "merged_no_deployment",
        "merged_no_deployment_needs_uat",
        "merged",
        "merged_needs_uat",
    ];
    println!(
        r#"{{"pageSize":{PAGE_SIZE},"rules":{{{rules}}},"scale":{:?},"limits":{:?},"stageTags":{tags:?},"sql":{{
{}
}}}}"#,
        points::SCALE,
        points::LIMITS,
        queries()
    );
}
