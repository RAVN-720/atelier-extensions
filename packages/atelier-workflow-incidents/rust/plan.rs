//! Compile the fixed request costs and bounded reads once, outside the daemon.
use serde_json::{json, Value};

fn overhead(operator: bool, asked: bool, template: &Value) -> usize {
    let mut state = json!({"end": null, "existingIncidents":[]});
    if operator {
        state["observation"] = template["observation"].clone();
    }
    let mut questions = json!({"verdict":template["verdict"],"existing":template["existing"]});
    if asked {
        questions["ask"] = template["ask"].clone();
        questions["existing"]["instructions"] = template["whenAsked"].clone();
    }
    // The host serializes the end separately. All fixed fields are ASCII.
    let encoded = json!({"state":state,"questions":questions}).to_string();
    assert!(encoded.is_ascii());
    encoded.len() - "null".len()
}

fn main() {
    let template: Value = serde_json::from_str(include_str!("questions.json")).unwrap();
    let costs = [false, true]
        .map(|operator| [false, true].map(|asked| overhead(operator, asked, &template)));
    let mut queries = serde_json::Map::new();
    for entry in include_str!("discovery.sql").trim().split("\n\n") {
        let (key, sql) = entry.strip_prefix("-- ").unwrap().split_once('\n').unwrap();
        let sql = sql.replace("{batch}", "32").replace("{questionCount}", "3");
        assert!(queries.insert(key.into(), Value::String(sql)).is_none());
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({"overhead":costs,"sql":queries})).unwrap()
    );
}
