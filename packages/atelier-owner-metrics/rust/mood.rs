//! The host owns message content, local dates, leases, and external calls.
const MINUTE: u32 = 60_000;
const BATCH: u32 = 10;
const PER_PASS: u32 = 3;
const PER_DAY: u32 = 40;
const MAX_ATTEMPTS: u32 = 3;
const PASS_INTERVAL: u32 = 10 * MINUTE;
const BACKOFF: u32 = 30 * MINUTE;
const LOOKBACK: u32 = 36 * 60 * MINUTE;

#[no_mangle]
pub extern "C" fn mood_limit(field: u32) -> u32 {
    [
        BATCH,
        PER_PASS,
        PER_DAY,
        PASS_INTERVAL,
        BACKOFF,
        MAX_ATTEMPTS,
        1500,
        400,
        LOOKBACK,
    ]
    .get(field as usize)
    .copied()
    .unwrap_or(0)
}

/// A forced pass still respects provider backoff. Register all eligible IDs
/// at quota, even though no text needs to be read or sent.
#[no_mangle]
pub extern "C" fn mood_capacity(now: f64, last: f64, backoff: f64, force: bool, used: f64) -> i32 {
    if now < backoff || (!force && now - last < PASS_INTERVAL as f64) {
        return -1;
    }
    let requests = (PER_DAY as f64 - used).ceil() as u32;
    (requests.min(PER_PASS) * BATCH) as i32
}

#[no_mangle]
pub extern "C" fn mood_pending(classified: bool, attempts: f64) -> bool {
    !classified && attempts < MAX_ATTEMPTS as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn force_skips_only_the_periodic_delay() {
        assert_eq!(mood_capacity(10., 9., 11., true, 0.), -1);
        assert_eq!(mood_capacity(10., 9., 10., false, 0.), -1);
        assert_eq!(mood_capacity(10., 9., 10., true, 39.), 10);
        assert_eq!(mood_capacity(10., f64::NAN, 0., false, 0.), 30);
        assert_eq!(mood_capacity(PASS_INTERVAL as f64, 0., 0., false, 40.), 0);
        assert_eq!(mood_capacity(10., 9., 0., true, 55.), 0);
    }
    #[test]
    fn finished_rows_leave_the_queue() {
        assert!(mood_pending(false, 2.));
        assert!(!mood_pending(false, 3.));
        assert!(!mood_pending(true, 0.));
    }
}

// A queued mood needs up to 1,500 UTF-16 units. A report displays only
// the opening 40, and a presence check only asks whether any text qualifies.
// Return the number of units to append, including a separating LF.
#[no_mangle]
pub extern "C" fn form_limit(mode: u32) -> u32 {
    match mode {
        1 => 40,
        2 => 1,
        3 => 80,
        _ => mood_limit(6),
    }
}
#[no_mangle]
pub extern "C" fn form_part(limit: u32, used: u32, length: u32) -> u32 {
    if length < 4 {
        return 0;
    }
    limit
        .saturating_sub(used)
        .min(length.saturating_add((used != 0) as u32))
}
#[test]
fn form_boundaries() {
    assert_eq!(form_part(form_limit(0), 0, 3), 0);
    assert_eq!(form_part(form_limit(0), 0, 99999), 1500);
    assert_eq!(form_part(form_limit(0), 1499, 4), 1);
    assert_eq!(form_part(form_limit(1), 4, 8), 9);
    assert_eq!(form_part(form_limit(1), 39, 4), 1);
    assert_eq!(form_part(form_limit(1), 40, 4), 0);
    assert_eq!(form_part(form_limit(2), 0, 4), 1);
    assert_eq!(form_part(form_limit(3), 75, 8000), 5);
}

// Stateless upper-bound search over the host's oldest outstanding requests.
// The host compares timestamps and locale-sensitive IDs. No text or mutable
// search cursor lives in the shared module. Bounds and probe fit in one byte
// each, with a negative result encoding the final insertion position.
const _: () = assert!(BATCH * PER_PASS < 256);
#[no_mangle]
pub extern "C" fn mood_probe(state: u32, earlier: bool) -> i32 {
    let (mut lo, mut hi) = (state >> 16, (state >> 8) & 255);
    if hi == 0 {
        hi = state
    } else if earlier {
        hi = state & 255
    } else {
        lo = (state & 255) + 1
    }
    if lo == hi {
        return !(lo as i32);
    }
    ((lo << 16) | (hi << 8) | ((lo + hi) / 2)) as i32
}
#[no_mangle]
pub extern "C" fn mood_cut(context: bool, size: u32) -> u32 {
    let limit = mood_limit(if context { 7 } else { 6 });
    if size > limit {
        limit
    } else {
        0
    }
}
#[test]
fn stable_positions() {
    for len in 0..=BATCH * PER_PASS {
        for pos in 0..=len {
            let mut probe = mood_probe(len, false);
            while probe >= 0 {
                let idx = (probe as u32) & 255;
                assert!(idx < len);
                probe = mood_probe(probe as u32, idx >= pos)
            }
            assert_eq!(!probe, pos as i32)
        }
    }
    assert_eq!(mood_cut(true, 400), 0);
    assert_eq!(mood_cut(true, 401), 400);
    assert_eq!(mood_cut(false, 1501), 1500);
}
