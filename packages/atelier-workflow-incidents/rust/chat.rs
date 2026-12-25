//! Select the UTF-16 tails of the two history regions without importing text.
//! The host visits newest messages first. Include the separator between rows
//! in the older row's budget, matching the original chronological join.
const HISTORY: usize = 8_000;
const EXECUTION: usize = 24_000;
const MAX_ROWS: usize = 30;

#[no_mangle]
pub extern "C" fn chat_rows() -> usize {
    MAX_ROWS
}

#[no_mangle]
pub extern "C" fn chat_kind(at: f64, start: f64, prompt: bool, automated: bool, user: bool) -> u32 {
    if prompt && automated && user {
        2
    } else if at >= start || prompt {
        1
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn chat_take(current: bool, used: usize, incoming: usize) -> usize {
    let limit = if current { EXECUTION } else { HISTORY };
    incoming.min(limit.saturating_sub(used))
}

#[no_mangle]
pub extern "C" fn chat_incomplete(
    rows: usize,
    prior: usize,
    current: usize,
    asked: usize,
    task: usize,
    clipped: bool,
) -> bool {
    rows >= MAX_ROWS
        || prior > HISTORY
        || current == 0
        || current > EXECUTION
        || asked > HISTORY
        || task > HISTORY
        || clipped
}

#[no_mangle]
pub extern "C" fn chat_outcome(interrupted: bool, waiting: bool) -> usize {
    if interrupted {
        2
    } else {
        usize::from(waiting)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_matching_prompt_can_be_relabelled() {
        assert_eq!(chat_kind(1., 2., true, true, true), 2);
        assert_eq!(chat_kind(1., 2., true, true, false), 1);
        assert_eq!(chat_kind(1., 2., false, true, true), 0);
        assert_eq!(chat_kind(2., 2., false, true, true), 1);
        assert_eq!(chat_outcome(true, true), 2);
        assert_eq!(chat_outcome(false, true), 1);
    }
    #[test]
    fn tails_include_the_separator_and_distinguish_exact_limits() {
        assert_eq!(chat_take(false, 7999, 200), 1);
        assert_eq!(chat_take(true, 24001, 200), 0);
        assert!(!chat_incomplete(29, 8000, 24000, 8000, 8000, false));
        assert!(chat_incomplete(30, 0, 1, 0, 0, false));
        assert!(chat_incomplete(1, 0, 0, 0, 0, false));
        assert!(chat_incomplete(1, 0, 1, 0, 8001, false));
        assert!(chat_incomplete(1, 0, 24001, 0, 0, false));
    }
}
