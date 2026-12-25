//! Native source transitions consume only public event tags, never message,
//! command, reasoning, path, session, or tool payloads. The host retains its
//! own redaction and directory checks.
macro_rules! labels {
    ($first:literal, $($rest:literal),*) => {
        const TAGS: &[u8] = concat!($first,$(" ",$rest),*).as_bytes();
        const NAMES: &[&str] = &[$first,$($rest),*];
    }
}
labels!(
    "session_meta",
    "event_msg",
    "response_item",
    "error",
    "task_started",
    "turn_failed",
    "task_complete",
    "turn_aborted",
    "message",
    "item_completed",
    "user",
    "assistant",
    "analysis",
    "CommandExecution",
    "commandExecution",
    "McpToolCall",
    "mcpToolCall",
    "failed",
    "text",
    "input_text",
    "output_text"
);
fn name(id: i32) -> &'static str {
    NAMES.get(id as usize).copied().unwrap_or("")
}
#[no_mangle]
pub extern "C" fn tags() -> *const u8 {
    TAGS.as_ptr()
}
#[no_mangle]
pub extern "C" fn tags_len() -> usize {
    TAGS.len()
}

const META: u32 = 1;
const START: u32 = 2;
const FAILURE: u32 = 4;
const BODY: u32 = 8;
const COMMAND: u32 = 16;
const MCP: u32 = 32;
const END: u32 = 64;

#[no_mangle]
pub extern "C" fn event_action(
    event: i32,
    payload: i32,
    role: i32,
    channel: i32,
    item: i32,
    status: i32,
    failed: bool,
) -> u32 {
    match (name(event), name(payload)) {
        ("session_meta", _) => META,
        ("event_msg", "task_started") => START,
        ("error", _) | ("event_msg", "error") => FAILURE,
        ("event_msg", "turn_failed") => FAILURE | END,
        ("event_msg", "task_complete" | "turn_aborted") => END,
        ("response_item", "message")
            if matches!(name(role), "user" | "assistant") && name(channel) != "analysis" =>
        {
            BODY
        }
        ("event_msg", "item_completed")
            if matches!(name(item), "CommandExecution" | "commandExecution") && failed =>
        {
            COMMAND
        }
        ("event_msg", "item_completed")
            if matches!(name(item), "McpToolCall" | "mcpToolCall")
                && matches!(name(status), "failed" | "error") =>
        {
            MCP
        }
        _ => 0,
    }
}
#[no_mangle]
pub extern "C" fn visible_tag(tag: i32) -> bool {
    matches!(name(tag), "text" | "input_text" | "output_text")
}

/// -1 marks malformed evidence, 0 leaves the newer turn untouched, 1 rolls
/// the history forward without publishing, 2 accepts the end.
#[no_mangle]
pub extern "C" fn terminal(
    has_ids: bool,
    mismatch: bool,
    excluded: bool,
    at: f64,
    since: f64,
) -> i32 {
    if !has_ids || !at.is_finite() {
        -1
    } else if mismatch {
        0
    } else if !excluded && at >= since {
        2
    } else {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tag(s: &str) -> i32 {
        TAGS.split(|&b| b == 32)
            .position(|name| name == s.as_bytes())
            .map_or(-1, |n| n as i32)
    }
    #[test]
    fn event_table() {
        let action = |event, payload, role, channel, item, status| {
            event_action(
                tag(event),
                tag(payload),
                tag(role),
                tag(channel),
                tag(item),
                tag(status),
                true,
            )
        };
        assert_eq!(
            action("event_msg", "turn_failed", "", "", "", ""),
            FAILURE | END
        );
        assert_eq!(action("event_msg", "task_complete", "", "", "", ""), END);
        assert_eq!(
            action("response_item", "message", "assistant", "analysis", "", ""),
            0
        );
        assert_eq!(action("response_item", "message", "user", "", "", ""), BODY);
        assert_eq!(
            action(
                "event_msg",
                "item_completed",
                "",
                "",
                "McpToolCall",
                "failed"
            ),
            MCP
        );
        assert_eq!(
            action(
                "event_msg",
                "item_completed",
                "",
                "",
                "commandExecution",
                ""
            ),
            COMMAND
        );
        for name in ["text", "input_text", "output_text"] {
            assert!(visible_tag(tag(name)));
        }
        assert!(!visible_tag(tag("reasoning")));
    }
    #[test]
    fn late_and_excluded() {
        assert_eq!(terminal(true, false, false, f64::NAN, 0.), -1);
        assert_eq!(terminal(true, true, false, 1., 0.), 0);
        assert_eq!(terminal(true, false, true, 1., 0.), 1);
        assert_eq!(terminal(true, false, false, 1., 2.), 1);
        assert_eq!(terminal(true, false, false, 1., 1.), 2);
    }
}
