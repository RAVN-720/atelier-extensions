//! Expand the frozen audit corpus at build time. The live profile path still
//! accepts complete fixture sets. Preserve source and key order for v17.
use serde_json::{json, Value};
use std::collections::HashSet;

const SOURCE: &str = include_str!("audit.json");

fn run(value: &Value) -> bool {
    matches!(
        value.as_str(),
        Some("chat" | "stage" | "owner" | "subagent" | "router")
    )
}

fn expand(unit: &mut Value, source: &Value) {
    let id = unit["block"].as_str().expect("missing block id");
    let template = source["blocks"][id].as_object().expect("unknown block");
    let text = match (unit.get("text"), unit.get("rule")) {
        (Some(text), None) => text,
        (None, Some(rule)) => &source["rules"][rule.as_str().expect("invalid rule id")],
        _ => panic!("a fixture needs one text or shared rule"),
    };
    assert!(
        text.as_str().is_some_and(|text| !text.trim().is_empty()),
        "empty or unknown rule"
    );
    let mut row = json!({"block": id});
    row.as_object_mut().unwrap().extend(template.clone());
    assert!(matches!(
        row["kind"].as_str(),
        Some(
            "global_file"
                | "header"
                | "core"
                | "chat_rules"
                | "stage_rules"
                | "system_note"
                | "shared_goal"
                | "node_goal"
                | "node_role"
                | "workflow_prompt"
                | "skill"
                | "project_rules"
                | "description"
                | "repo_file"
                | "doc"
                | "charter"
                | "preamble"
        )
    ));
    assert!(matches!(
        row["placement"].as_str(),
        Some(
            "global_always"
                | "atelier_core"
                | "chat_only"
                | "stage_all"
                | "run_kind"
                | "stage_family"
                | "project"
                | "doc"
                | "routing"
                | "one_stage"
        )
    ));
    assert!(["label", "source"].iter().all(|key| row[key].is_string()));
    assert!(row["reaches"]
        .as_array()
        .is_some_and(|runs| !runs.is_empty() && runs.iter().all(run)));
    row["text"] = text.clone();
    *unit = row;
}

fn compile(mut source: Value) -> Value {
    let mut cases = source["cases"].take();
    let mut ids = HashSet::new();
    for group in [
        "contradictions",
        "layering",
        "duplication",
        "clarity",
        "sections",
        "precision",
    ] {
        let rows = cases[group]
            .as_array_mut()
            .expect("missing calibration list");
        assert!(!rows.is_empty());
        for row in rows {
            let id = row["id"].as_str().expect("missing case id");
            assert!(ids.insert(id.to_owned()), "duplicate calibration id {id}");
            match group {
                "contradictions" | "precision" => {
                    if group == "precision" {
                        assert_eq!(row["expected"], "none")
                    } else {
                        assert!(run(&row["run"]))
                    }
                    expand(&mut row["a"], &source);
                    expand(&mut row["b"], &source);
                }
                "layering" => {
                    assert!(matches!(
                        row["expected"].as_str(),
                        Some(
                            "global_always"
                                | "atelier_core"
                                | "chat_only"
                                | "stage_all"
                                | "project"
                                | "routing"
                                | "one_stage"
                                | "task"
                                | "on_demand_doc"
                        )
                    ));
                    expand(&mut row["unit"], &source);
                }
                "duplication" => {
                    let texts = row["texts"]
                        .as_array_mut()
                        .expect("missing duplicate group");
                    assert!(texts.len() >= 2);
                    for unit in texts {
                        expand(unit, &source)
                    }
                }
                _ => {
                    assert!(row["text"].is_string());
                    let valid =
                        |v: &Value| matches!(v.as_str(), Some("clear" | "several_rules_in_one"));
                    if group == "clarity" {
                        assert!(row.get("where").is_none_or(Value::is_string));
                        assert!(valid(&row["expected"]))
                    } else {
                        assert!(row["expected"]
                            .as_array()
                            .is_some_and(|values| !values.is_empty() && values.iter().all(valid)))
                    }
                }
            }
        }
    }
    cases
}

fn main() {
    println!("{}", compile(serde_json::from_str(SOURCE).unwrap()));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_both_inline_text_and_shared_rules() {
        let cases = compile(serde_json::from_str(SOURCE).unwrap());
        assert_eq!(
            cases["contradictions"][0]["a"]["label"],
            "shared REVIEW goal"
        );
        assert_eq!(
            cases["contradictions"][1]["a"]["text"],
            cases["precision"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == "no-subagents-vs-child-task")
                .unwrap()["a"]["text"]
        );
    }

    #[test]
    #[should_panic(expected = "empty or unknown rule")]
    fn rejects_missing_rules() {
        let mut source: Value = serde_json::from_str(SOURCE).unwrap();
        source["rules"] = json!({});
        compile(source);
    }
    #[test]
    #[should_panic(expected = "duplicate calibration id")]
    fn rejects_reused_ids() {
        let mut source: Value = serde_json::from_str(SOURCE).unwrap();
        source["cases"]["layering"][0]["id"] = source["cases"]["precision"][0]["id"].clone();
        compile(source);
    }
}
