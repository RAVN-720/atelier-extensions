//! Compile the ordered v17 corpus and workflow question tables together.
//! Keep the comparison strings and available moves on the same row.
use serde_json::{json, Value};

pub const PLACEMENTS: &[(&str, &str, &[&str])] = &[
    ("global_always", "the user's machine-wide file, read by every agent run in every project on this machine, Atelier or not", &["project", "on_demand_doc"]),
    ("atelier_core", "Atelier system rules, sent to every Atelier chat, stage and owner run in every project", &["chat_only", "stage_all", "project", "one_stage", "on_demand_doc"]),
    ("chat_only", "Atelier chat rules, sent to every chat turn in every project", &["project", "on_demand_doc"]),
    ("stage_all", "Atelier stage rules, sent to every workflow stage of every workflow and project", &["project", "one_stage", "on_demand_doc"]),
    ("run_kind", "the charter or preamble of one kind of run (an owner, or one subagent type)", &["project", "on_demand_doc"]),
    ("stage_family", "a goal or note shared by one kind of stage (for example every Review) across workflows and projects", &["project", "routing", "task"]),
    ("project", "one project's rules, sent to that project's chats and stages", &["routing", "one_stage", "task", "on_demand_doc"]),
    ("doc", "a document read on demand", &[]),
    ("routing", "a description read only when choosing a project or workflow for new work", &["project", "one_stage", "task"]),
    ("one_stage", "one stage's goal in one workflow", &[]),
];

// Same order as PROMPT_LAYER_KEYS and the tags used by places.rs.
const WORKFLOW: &[(&str, &str, &str)] = &[
    ("global", "about the person or this computer; needed by every agent run in any project", "和你或這台電腦有關，不只這個流程"),
    ("atelier", "needed by every step of every workflow", "每個流程的每一步都適用"),
    ("project", "about one project's repository, delivery or environment", "是一個專案的規則"),
    ("workflow", "a convention that two or more steps of this workflow share", "這個流程的好幾步都適用"),
    ("step", "what one step produces, what counts as done there, or which exit it takes", "是某一步的產出或出口"),
    ("skill", "how to do one kind of work; it still holds with every step and workflow name removed", "拿掉步驟名稱仍然成立，是一種做法"),
    ("doc", "detail needed only in a specific situation, read when that comes up", "特定情況才用得到"),
    ("schema", "the shape or the allowed values of an output field", "是產出欄位的形狀或允許的值"),
    ("task", "about one task's specifics", "只和一張任務有關"),
    ("routing", "only for choosing a workflow for new work", "只用來選流程"),
];

pub fn compile() -> Value {
    let mut current = json!({});
    let mut narrower = json!({});
    for &(key, description, _) in PLACEMENTS {
        assert!(current[key].is_null());
        current[key] = json!(description);
    }
    // Terminal placements follow all the selectable ones in the public map.
    for &(key, _, choices) in PLACEMENTS.iter().filter(|row| !row.2.is_empty()) {
        narrower[key] = json!(choices);
    }
    for key in ["one_stage", "doc"] {
        assert!(current[key].is_string() && narrower[key].is_null());
        narrower[key] = json!([]);
    }
    let mut places = json!({});
    let mut reasons = json!({});
    for &(key, description, reason) in WORKFLOW {
        assert!(places[key].is_null());
        places[key] = json!(description);
        reasons[key] = json!(reason);
    }

    let mut budgets = json!({});
    let mut runs = json!({});
    // A document loads on demand. The two workflow limits follow the
    // original corpus kinds in the public budget map.
    for (kind, budget, mask) in [
        ("global_file", 6000, 3),
        ("header", 1500, 3),
        ("core", 4000, 3),
        ("chat_rules", 3000, 1),
        ("stage_rules", 5000, 2),
        ("system_note", 1500, 0),
        ("shared_goal", 2000, 0),
        ("node_goal", 2000, 0),
        ("node_role", 200, 0),
        ("project_rules", 3000, 0),
        ("description", 600, 0),
        ("repo_file", 8000, 0),
        ("charter", 5000, 0),
        ("preamble", 1000, 0),
        ("workflow_prompt", 1500, 0),
        ("skill", 6000, 0),
    ] {
        assert!(budgets[kind].is_null() && super::BLOCKS.iter().any(|b| b.0 == kind));
        budgets[kind] = json!(budget);
        if mask != 0 {
            runs[kind] = json!(mask);
        }
    }
    assert_eq!(budgets.as_object().unwrap().len() + 1, super::BLOCKS.len());
    json!({
        "current": current, "narrower": narrower, "places": places, "reasons": reasons,
        "budgets": budgets, "runs": runs,
        "kinds": {
            "rule": "it tells the agent to do, check, choose or avoid something",
            "explanation": "it explains, introduces or gives a reason; nothing to follow",
            "example": "an example or sample of something",
            "quote": "someone else's words or a sample of text to produce",
            "pointer": "it only says where to read more",
        }
    })
}

#[test]
fn all_questions_have_a_home_and_registered_reply_choices() {
    let plan = compile();
    for &(key, _, choices) in PLACEMENTS {
        assert_eq!(plan["narrower"][key], json!(choices));
        for choice in choices {
            assert!(super::layer_choice(choice));
            assert_ne!(key, *choice);
        }
    }
    assert!(plan["budgets"]["doc"].is_null());
    assert_eq!(plan["runs"], json!({"global_file":3,"header":3,"core":3,"chat_rules":1,"stage_rules":2}));
}
