//! Expand the frozen audit corpus at build time. The live profile path still
//! accepts complete fixture sets. Preserve source and key order for v17.
use serde_json::{json, Value};
use std::collections::HashSet;

const SOURCE: &str = include_str!("audit.json");

// Slots match run_scope::Runs. Other kinds enter a run by explicit ID or
// on demand. The same vocabulary validates audit fixtures and labels live units.
const BLOCKS: &[(&str, i32, &str)] = &[
    ("global_file", 0, "every agent run on this Mac"),
    ("header", 1, "every Atelier chat, stage and owner run"),
    ("core", 2, "every Atelier chat, stage and owner run"),
    ("chat_rules", 5, "Atelier chats only"),
    ("stage_rules", -1, "every workflow stage"),
    ("system_note", -1, "the stages the engine adds it to"),
    ("shared_goal", -1, "every stage built on it"),
    ("node_goal", -1, "that one stage"),
    ("node_role", -1, "that one stage"),
    ("workflow_prompt", -1, "every stage of that workflow"),
    ("skill", -1, "the stages it is bound to"),
    ("project_rules", 3, "that project's chats and stages"),
    ("description", -1, "read when routing new work"),
    ("repo_file", 4, "chats and stages in that checkout"),
    ("doc", -1, "read on demand"),
    ("charter", -1, "that owner run only"),
    ("preamble", -1, "that subagent type only"),
];

fn block_index() -> Value {
    let mut index = json!({});
    for &(kind, slot, audience) in BLOCKS {
        assert!(index[kind].is_null());
        index[kind] = json!({"audience": audience, "slot": slot});
    }
    index
}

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
    assert!(BLOCKS.iter().any(|&(kind, _, _)| row["kind"] == kind));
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
    if let Some(path) = std::env::args_os().nth(1) {
        std::fs::write(path, format!("{}\n", block_index())).unwrap();
    }
    println!("{}", compile(serde_json::from_str(SOURCE).unwrap()));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_base_slots_have_one_audience() {
        let index = block_index();
        assert_eq!(index.as_object().unwrap().len(), 17);
        for slot in 0..6 {
            assert_eq!(BLOCKS.iter().filter(|row| row.1 == slot).count(), 1);
        }
    }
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
