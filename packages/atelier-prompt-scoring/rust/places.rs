//! Host owns the original UTF-16, localized names and node IDs. Only
//! placement tags, resource limits and booleans need to enter Wasm.
#[no_mangle]
pub extern "C" fn place_limit(slot: usize) -> u32 {
    [40, 160, 14, 80][slot]
}

// A signed count communicates both the output size and ellipsis policy.
#[no_mangle]
pub extern "C" fn place_line(units: i32, newline: i32, short: bool) -> i32 {
    let end = if newline < 0 { units } else { newline };
    let limit = place_limit(if short { 3 } else { 1 }) as i32;
    if end > limit {
        -limit
    } else {
        end
    }
}

// Tags correspond to the shared PROMPT_LAYER_KEYS ABI. Return 0 for no
// change, 1 an existing recipient, 2 a new skill, 3 the workflow itself,
// 4 its routing, and 5 an unbound destination.
#[no_mangle]
pub extern "C" fn place_target(tag: i32, picked: bool, in_workflow: bool) -> u32 {
    match tag {
        4 | 5 if picked => 1,
        5 => 2,
        4 if in_workflow => 0,
        3 | 4 => 3,
        9 => 4,
        _ => 5,
    }
}
#[no_mangle]
pub extern "C" fn place_review(known: bool, unjudgeable: bool, current: bool) -> bool {
    known && !unjudgeable && !current
}

#[test]
fn boundaries_and_fallbacks() {
    assert_eq!(place_line(9999, 0, false), 0);
    assert_eq!(place_line(9999, 80, true), 80);
    assert_eq!(place_line(9999, 81, true), -80);
    assert_eq!(place_line(160, -1, false), 160);
    assert_eq!(place_line(161, -1, false), -160);
    assert_eq!(place_target(4, false, true), 0);
    assert_eq!(place_target(4, false, false), 3);
    assert_eq!(place_target(5, false, false), 2);
    assert_eq!(place_target(4, true, true), 1);
    assert_eq!(place_target(5, true, true), 1);
    assert_eq!(place_target(3, false, false), 3);
    assert_eq!(place_target(9, false, false), 4);
    assert_eq!(place_target(-1, false, false), 5);
    assert!(place_review(true, false, false));
    assert!(!place_review(true, true, false));
    assert!(!place_review(false, false, false));
    assert!(!place_review(true, false, true));
}
