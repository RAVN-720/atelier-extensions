//! Only these data keys may travel with a mobile notification. Values, tokens,
//! credentials and notification bodies never cross the Wasm boundary.
const KEYS: &str = "taskId,conversationId,interactionId,interactionAuthority,notice,ownerId,workspace,endpoint,memberId,deviceId";
#[no_mangle]
pub extern "C" fn key_ptr() -> *const u8 { KEYS.as_ptr() }
#[no_mangle]
pub extern "C" fn key_len() -> usize { KEYS.len() }

// Classify provider codes without retaining or copying arbitrary provider text.
// 0 redacts the code, 1 keeps it, 2 also retires an unusable token.
fn classify(n: usize, at: impl Fn(usize) -> u32) -> u32 {
    let starts = |prefix: &[u8]| {
        n >= prefix.len() && prefix.iter().enumerate().all(|(i, &b)| at(i) == b as u32)
    };
    let offset = if starts(b"messaging/") { 10 } else if starts(b"app/") { 4 } else { return 0; };
    if n == offset || !(offset..n).all(|i| matches!(at(i), 45 | 97..=122)) {
        return 0;
    }
    for code in ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"] {
        if n == code.len() && starts(code.as_bytes()) { return 2; }
    }
    1
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" { fn code_unit(i: usize) -> u32; }

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn failure(n: usize) -> u32 {
    classify(n, |i| unsafe { code_unit(i) })
}

#[test]
fn exact_codes_and_redaction() {
    let check = |s: &str| classify(s.len(), |i| s.as_bytes()[i] as u32);
    for code in ["app/", "messaging/", "app/bad data", "app/錯", "messaging/x\n", "app/a1", "private/id"] {
        assert_eq!(check(code), 0);
    }
    for code in ["messaging/invalid-registration-token", "messaging/registration-token-not-registered"] {
        assert_eq!(check(code), 2);
    }
    for code in ["messaging/invalid-registration-tokens", "app/invalid-registration-token", "app/-"] {
        assert_eq!(check(code), 1);
    }
}
