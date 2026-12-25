//! The host binds these fixed public actions once. Never derive an action
//! from client input, or export private planner methods over the wire.
const ACTIONS: &str = concat!(
    "command input planningDraft timeboxPlanningDraft\0",
    "command input commitPlan timeboxCommitPlan\0",
    "command input day timeboxDay\0",
    "command empty now timeboxNow\0",
    "command input complete timeboxComplete\0",
    "command input extend timeboxExtend\0",
    "command input report timeboxReport\0",
    "command input applyReplan timeboxApplyReplan\0",
    "command input discardReplan timeboxDiscardReplan\0",
    "command empty startNext timeboxStartNext\0",
    "command input pullFragment timeboxPullFragment\0",
    "command input reclassify timeboxReclassify\0",
    "command input guessItem timeboxGuessItem\0",
    "command input dayView timeboxDayView\0",
    "command input addItem timeboxAddItem\0",
    "command input resizeBlock timeboxResizeBlock\0",
    "command input removeBlock timeboxRemoveBlock\0",
    "rule empty scheduleRules timeboxScheduleRules\0",
    "rule input saveScheduleRule timeboxSaveScheduleRule\0",
    "rule input removeScheduleRule timeboxRemoveScheduleRule\0",
);

#[no_mangle]
pub extern "C" fn actions_ptr() -> *const u8 {
    ACTIONS.as_ptr()
}
#[no_mangle]
pub extern "C" fn actions_len() -> usize {
    ACTIONS.len()
}

// Historical authors other than "agent" represent the user.
// Empty input on a new write means an agent request.
#[no_mangle]
pub extern "C" fn agent_author(stored: bool, empty: bool, agent: bool) -> bool {
    agent || (!stored && empty)
}

#[no_mangle]
pub extern "C" fn day_blocked(mask: u32, weekday: u32) -> bool {
    weekday < 7 && mask & (1 << weekday) == 0
}

#[test]
fn calendar_membership() {
    for mask in 0..128 {
        for day in 0..7 {
            assert_eq!(day_blocked(mask, day), (mask >> day) % 2 == 0);
        }
    }
    assert!(agent_author(false, true, false));
    assert!(!agent_author(true, true, false));
    for stored in [true, false] {
        assert!(agent_author(stored, false, true));
        assert!(!agent_author(stored, false, false));
    }
}

#[test]
fn public_methods_only() {
    let mut names = std::collections::BTreeSet::new();
    for action in ACTIONS.split_terminator('\0') {
        let fields: Vec<_> = action.split(' ').collect();
        assert!(matches!(fields[0], "rule" | "command"));
        assert!(matches!(fields[1], "input" | "empty"));
        assert!(fields[3].starts_with("timebox"));
        assert!(names.insert(fields[2]));
    }
    assert_eq!(names.len(), 20);
}

// Match the first validation failure. Reject fractions and NaN before
// converting to a minute count. A null pair disables the lunch window.
fn whole(n: f64, min: f64, max: f64) -> bool {
    (min..=max).contains(&n) && n == (n as u32) as f64
}
fn interval(start: f64, end: f64) -> bool {
    whole(start, 0., 1440.) && whole(end, 0., 1440.) && start < end
}
#[no_mangle]
pub extern "C" fn settings_error(
    start: f64,
    end: f64,
    no_start: bool,
    no_end: bool,
    lunch_start: f64,
    lunch_end: f64,
    buffer: f64,
    split: f64,
    rest_after: f64,
    rest: f64,
) -> u32 {
    if !interval(start, end) {
        return 1;
    }
    if no_start != no_end {
        return 2;
    }
    if !no_start && !interval(lunch_start, lunch_end) {
        return 3;
    }
    for (i, (value, min, max)) in [
        (buffer, 0., 60.),
        (split, 15., 240.),
        (rest_after, 30., 480.),
        (rest, 5., 60.),
    ]
    .into_iter()
    .enumerate()
    {
        if !whole(value, min, max) {
            return 4 + i as u32;
        }
    }
    0
}
#[test]
fn settings_bounds() {
    assert_eq!(
        settings_error(0., 1440., true, true, f64::NAN, f64::NAN, 0., 15., 30., 5.),
        0
    );
    assert_eq!(
        settings_error(0., 1440., false, false, 40., 41., 60., 240., 480., 60.),
        0
    );
    assert_eq!(
        settings_error(1., 1., true, false, 1., 2., 0., 15., 30., 5.),
        1
    );
    assert_eq!(
        settings_error(1., 2., true, false, 1., 2., 0., 15., 30., 5.),
        2
    );
    assert_eq!(
        settings_error(1., 2., false, false, 1., f64::NAN, 0., 15., 30., 5.),
        3
    );
    assert_eq!(
        settings_error(1., 2., false, false, 1., 2., 0., 15., 30., 5.5),
        7
    );
}
