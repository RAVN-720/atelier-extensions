//! Calendar links survive unavailable providers. Only an internal event can
//! move, and its deletion must be persisted before the host reads the link again.
const SKIP: u8 = 0;
const WRITE_DEFAULT: u8 = 1;
const WRITE_EXISTING: u8 = 2;
const REMOVE: u8 = 3;
const MOVE: u8 = 4;

#[no_mangle]
pub extern "C" fn calendar_route(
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

#[no_mangle]
pub extern "C" fn calendar_write(linked: bool, same_provider: bool, same_signature: bool) -> u8 {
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
