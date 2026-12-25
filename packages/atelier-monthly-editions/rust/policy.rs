//! Parse stored numeric pins without lossy UTF-16 conversion or floating point.
//! -1 denotes the calendar and -2 is the initial state before the first digit.
#[no_mangle]
pub extern "C" fn digit(previous: i32, unit: u32) -> i32 {
    if previous == -1 || !(48..=57).contains(&unit) {
        return -1;
    }
    let next = previous.max(0) * 10 + unit as i32 - 48;
    if next < 12 { next } else { -1 }
}

#[no_mangle]
pub extern "C" fn refresh_ms() -> u32 {
    60_000
}

#[test]
fn calendar_and_legacy_pins() {
    let pin = |value: &str| value.encode_utf16().fold(-2, |prev, unit| digit(prev, unit.into()));
    for n in 0..12 {
        assert_eq!(pin(&format!("{n:08}")), n);
    }
    for bad in ["", "１", " 1", "-0", "1\n", "2.0", "00012", "1e0"] {
        assert!(pin(bad) < 0);
    }
    assert_eq!(pin(&format!("{}11", "0".repeat(10000))), 11);
}
