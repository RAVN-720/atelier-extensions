//! Host identifiers and labels never enter the guest. Ask the adapter for
//! only the metadata fields needed by this owner category. Keep the original
//! strings and UTF-16 slice semantics when hydrating the top entries.
const DISPLAY: &str = r#"[
 {"kind":0,"id":"sourceId","title":"taskTitle","details":"projectName","open":true},
 {"kind":0,"id":"sourceId","fallback":"已刪除的任務","truncate":8,"open":false},
 {"kind":0,"id":"chatTaskId","title":"chatTaskTitle","details":"chatProjectName","open":true},
 {"kind":2,"id":"sourceId","title":"ownerName","prefix":"負責人：","detail":"負責人對話","open":true},
 {"kind":1,"id":"sourceId","title":"chatTitle","details":"chatProjectName","open":true},
 {"kind":1,"id":"sourceId","fallback":"已刪除的對話","truncate":8,"open":false},
 {"kind":2,"title":"label","fallback":"語音","detail":"語音","open":false},
 {"kind":2,"title":"label","fallback":"旁白","detail":"語音","open":false},
 {"kind":2,"title":"label","fallback":"其他自動化","detail":"自動化","open":false}
]"#;

#[unsafe(no_mangle)]
pub extern "C" fn display_ptr() -> *const u8 {
    DISPLAY.as_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn display_len() -> usize {
    DISPLAY.len()
}

// A run in the task's own chat belongs to the task, even when its owner
// also has a name. An empty existing title is distinct from a deleted row.
#[unsafe(no_mangle)]
pub extern "C" fn identity(
    source: u32,
    task: bool,
    linked: bool,
    owner: bool,
    chat: bool,
) -> usize {
    match source {
        0 if task => 0,
        0 => 1,
        1 if linked => 2,
        1 if owner => 3,
        1 if chat => 4,
        1 => 5,
        2 => 6,
        3 => 7,
        _ => 8,
    }
}

#[test]
fn precedence_and_metadata() {
    let rows: Vec<serde_json::Value> = serde_json::from_str(DISPLAY).unwrap();
    assert_eq!(rows.len(), 9);
    assert_eq!(rows[identity(1, false, true, true, true)]["kind"], 0);
    assert_eq!(rows[identity(1, false, false, true, true)]["kind"], 2);
    assert_eq!(rows[identity(0, false, false, false, true)]["open"], false);
    assert_eq!(rows[identity(1, false, false, false, false)]["truncate"], 8);
    assert_eq!(
        rows[identity(3, false, false, false, false)]["fallback"],
        "旁白"
    );
}
