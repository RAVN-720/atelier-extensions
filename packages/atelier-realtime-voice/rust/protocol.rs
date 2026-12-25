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
