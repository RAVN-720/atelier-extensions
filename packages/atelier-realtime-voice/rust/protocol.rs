//! No provider text, SDP, account or thread identifiers enter the module.
//! Select aliases from the host's two-bit field tags (absent, other, number).
const NUMBER: u32 = 2;
fn tag(fields: u32, i: u32) -> u32 {
    (fields >> (2 * i)) & 3
}
#[no_mangle]
pub extern "C" fn usage(fields: u32) -> u32 {
    let mut selected = 0;
    let mut has_total = false;
    for (slot, (start, end)) in [(0, 3), (3, 6), (6, 9), (9, 11), (11, 13), (13, 16)]
        .into_iter()
        .enumerate()
    {
        if let Some(i) = (start..end).find(|&i| tag(fields, i) != 0) {
            let number = tag(fields, i) == NUMBER;
            // Nullish coalescing selects the first present alias, including
            // non-numeric input. Detail fields accept only numeric values.
            has_total |= slot < 2 && number;
            if slot < 2 || number {
                selected |= (i + 1) << (5 * slot);
            }
        }
    }
    if has_total {
        selected
    } else {
        0
    }
}

// 1 and 2 close the session. Transcript results encode role and finality.
// A combined provider role follows the same user-first precedence as before.
#[no_mangle]
pub extern "C" fn event(method: u32, user: bool, assistant: bool) -> u32 {
    match method {
        1 | 2 => method,
        3 | 4 if user || assistant => 3 + (method - 3) * 2 + (!user as u32),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ignores_unusable_reports() {
        assert_eq!(usage(0), 0);
        assert_eq!(usage(1 | NUMBER << 2), 0);
        assert_eq!(usage(NUMBER << 30), 0);
    }
    #[test]
    fn aliases_have_stable_priority() {
        for (slot, (begin, end)) in [(0, 3), (3, 6), (6, 9), (9, 11), (11, 13), (13, 16)]
            .into_iter()
            .enumerate()
        {
            for first in begin..end {
                let mut fields = if slot == 0 { NUMBER << 6 } else { NUMBER };
                for i in first..end {
                    fields |= NUMBER << (2 * i);
                }
                assert_eq!((usage(fields) >> (slot * 5)) & 31, first + 1);
            }
        }
        assert_eq!((usage(NUMBER | 1 << 12 | NUMBER << 14) >> 10) & 31, 0);
    }
    #[test]
    fn filters_unknown_roles_and_prefers_user() {
        assert_eq!(event(0, true, false), 0);
        assert_eq!(event(3, false, false), 0);
        assert_eq!(event(3, true, true), 3);
        assert_eq!(event(4, false, true), 6);
        assert_eq!(event(2, false, false), 2);
    }
}

// Dispatch without copying transcripts, provider payloads or identifiers.
// A late usage event still reaches accounting even when not for the client.
const CLIENT: u32 = 1;
const ANSWER: u32 = 2;
const TERMINAL: u32 = 4;
const CLEAR_ACTIVE: u32 = 8;
const FAILED: u32 = 16;

#[no_mangle]
pub extern "C" fn dispatch(
    method: u32,
    addressed: bool,
    active: bool,
    waiting: bool,
    same_waiter: bool,
) -> u32 {
    let current = !addressed || active;
    let target = waiting && (!addressed || same_waiter);
    let mut flags = if current || target { CLIENT } else { 0 };
    if method == 5 && target {
        flags |= ANSWER
    }
    if matches!(method, 1 | 2) {
        flags |= TERMINAL;
        if method == 1 {
            flags |= FAILED
        }
        if current {
            flags |= CLEAR_ACTIVE
        }
    }
    flags
}

#[test]
fn stale_events_cannot_end_another_thread_or_answer_its_offer() {
    assert_eq!(dispatch(1, true, false, true, false), TERMINAL | FAILED);
    assert_eq!(
        dispatch(2, true, true, false, false),
        CLIENT | TERMINAL | CLEAR_ACTIVE
    );
    assert_eq!(dispatch(5, true, false, true, false), 0);
    assert_eq!(dispatch(5, true, false, true, true), CLIENT | ANSWER);
    assert_eq!(dispatch(5, false, false, true, false), CLIENT | ANSWER);
    assert_eq!(dispatch(5, false, false, false, false), CLIENT);
    assert_eq!(dispatch(4, true, false, true, true), CLIENT);
}

// Voice fields are selected from presence bits. No provider text crosses
// this boundary. Empty strings are present and beat the partial transcript.
#[no_mangle]
pub extern "C" fn transcript_slot(text: bool, transcript: bool, nested: bool) -> u32 {
    match (text, transcript, nested) {
        (true, _, _) => 0,
        (_, true, _) => 1,
        (_, _, true) => 2,
        _ => 3,
    }
}
#[no_mangle]
pub extern "C" fn rpc_deadline_ms() -> u32 {
    20_000
}

#[no_mangle]
pub extern "C" fn voice_instruction(custom: bool, dictation: bool) -> u32 {
    if custom {
        0
    } else if dictation {
        1
    } else {
        2
    }
}

#[test]
fn provider_fields_and_instructions() {
    for bits in 0..8u32 {
        assert_eq!(
            transcript_slot(bits & 1 != 0, bits & 2 != 0, bits & 4 != 0),
            bits.trailing_zeros().min(3)
        );
    }
    assert_eq!(voice_instruction(true, true), 0);
    assert_eq!(voice_instruction(true, false), 0);
    assert_eq!(voice_instruction(false, true), 1);
    assert_eq!(voice_instruction(false, false), 2);
    assert_eq!(rpc_deadline_ms(), 20_000);
}

// A late response for a replaced session must not clear a newer session.
// 0 = accepted/obsolete, 1 = clear this closed session, 2 = propagate.
#[no_mangle]
pub extern "C" fn append_result(failed: bool, expired: bool, current: bool) -> u32 {
    match (failed, expired, current) {
        (true, false, _) => 2,
        (true, true, true) => 1,
        _ => 0,
    }
}
#[test]
fn append_failure_is_scoped_to_its_thread() {
    assert_eq!(append_result(false, false, true), 0);
    assert_eq!(append_result(true, true, false), 0);
    assert_eq!(append_result(true, true, true), 1);
    assert_eq!(append_result(true, false, true), 2);
    assert_eq!(append_result(true, false, false), 2);
}
