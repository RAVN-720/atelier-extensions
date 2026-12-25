//! Calendar links survive unavailable providers. Only an internal event can
//! move, and its deletion must be persisted before the host reads the link again.
const SKIP: u8 = 0;
const WRITE_DEFAULT: u8 = 1;
const WRITE_EXISTING: u8 = 2;
const REMOVE: u8 = 3;
const MOVE: u8 = 4;

fn calendar_route(
    linked: bool,
    available: bool,
    internal: bool,
    local_default: bool,
    removed: bool,
) -> u8 {
    match (linked, available, removed, internal, local_default) {
        (true, false, ..) | (false, _, true, ..) => SKIP,
        (true, true, true, ..) => REMOVE,
        (true, true, _, true, false) => MOVE,
        (true, true, _, false, _) => WRITE_EXISTING,
        _ => WRITE_DEFAULT,
    }
}

fn calendar_write(linked: bool, same_provider: bool, same_signature: bool) -> u8 {
    if !linked || !same_provider {
        WRITE_DEFAULT
    } else if same_signature {
        SKIP
    } else {
        WRITE_EXISTING
    }
}

#[no_mangle]
pub extern "C" fn calendar_end(start: f64, end: f64, minute: f64) -> f64 {
    if minute.is_nan() || start.is_nan() || end.is_nan() {
        f64::NAN
    } else {
        (start + 1.).max(end.min(minute))
    }
}

// Operations requested from the host. Provider handles, timestamps,
// identifiers, titles and signatures remain opaque.
const UPDATE: u8 = 5;
const CREATE: u8 = 6;
const RECORD: u8 = 7;
// Initial flags describe the link, provider availability and ownership.
// On WRITE the first three describe the refreshed link, writer and signature.
// On UPDATE the first reports success vs not_found. Errors abort the step.

#[no_mangle]
pub extern "C" fn calendar_step(
    state: u8,
    linked: bool,
    same: bool,
    internal: bool,
    local_default: bool,
    removed: bool,
) -> u8 {
    match state {
        0 => calendar_route(linked, same, internal, local_default, removed),
        REMOVE => SKIP,
        MOVE => WRITE_DEFAULT,
        WRITE_DEFAULT | WRITE_EXISTING => match calendar_write(linked, same, internal) {
            SKIP => SKIP,
            WRITE_EXISTING => UPDATE,
            _ => CREATE,
        },
        UPDATE if !linked => CREATE,
        UPDATE | CREATE => RECORD,
        _ => SKIP,
    }
}

#[no_mangle]
pub extern "C" fn calendar_keep(
    focus: bool,
    fragment: bool,
    deleted: bool,
    has_event: bool,
) -> bool {
    (focus || fragment) && (!deleted || has_event)
}

#[test]
fn transitions_do_not_duplicate_successful_events() {
    let after = |action, ok| calendar_step(action, ok, false, false, false, false);
    assert_eq!(after(REMOVE, true), SKIP);
    assert_eq!(after(MOVE, true), WRITE_DEFAULT);
    assert_eq!(after(WRITE_DEFAULT, false), CREATE);
    assert_eq!(
        calendar_step(WRITE_EXISTING, true, true, false, false, false),
        UPDATE
    );
    assert_eq!(
        calendar_step(WRITE_EXISTING, true, true, true, false, false),
        SKIP
    );
    assert_eq!(after(UPDATE, false), CREATE);
    assert_eq!(after(UPDATE, true), RECORD);
    assert_eq!(after(CREATE, true), RECORD);
    assert!(!calendar_keep(false, false, false, true));
    assert!(!calendar_keep(true, false, true, false));
    assert!(calendar_keep(false, true, true, true));
}

#[test]
fn respect_ownership_and_tombstones() {
    for deleted in [false, true] {
        assert_eq!(calendar_route(true, false, false, false, deleted), SKIP);
    }
    assert_eq!(calendar_route(false, false, false, true, true), SKIP);
    assert_eq!(
        calendar_route(true, true, false, true, false),
        WRITE_EXISTING
    );
    assert_eq!(calendar_route(true, true, true, false, false), MOVE);
    assert_eq!(calendar_route(true, true, true, false, true), REMOVE);
    assert_eq!(calendar_route(true, true, true, true, false), WRITE_DEFAULT);
    assert_eq!(calendar_write(true, true, true), SKIP);
    assert_eq!(calendar_write(true, false, true), WRITE_DEFAULT);
    assert_eq!(calendar_write(true, true, false), WRITE_EXISTING);
    assert_eq!(calendar_end(480., 540., 0.), 481.);
    assert_eq!(calendar_end(480., 540., 510.), 510.);
    assert_eq!(calendar_end(480., 540., 600.), 540.);
}
