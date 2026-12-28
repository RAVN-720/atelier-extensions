//! Only these data keys may travel with a mobile notification. Values, tokens,
//! credentials and notification bodies never cross the Wasm boundary.
// APNs policy and the named app belong to this extension. The transport can
// read the single project setting but cannot select another SDK credential.
const POLICY: &str = r#"{
  "app":"atelier-push", "title":"Atelier", "redacted":"delivery-failed",
  "message":{"token":null,"data":{},"notification":{"title":null,"body":null},
    "apns":{"headers":{"apns-topic":"ai.atelier.mobile","apns-push-type":"alert","apns-priority":"10"},
            "payload":{"aps":{"sound":"default","mutable-content":1}}}}
}"#;

#[no_mangle]
pub extern "C" fn policy_ptr() -> *const u8 {
    POLICY.as_ptr()
}
#[no_mangle]
pub extern "C" fn policy_len() -> usize {
    POLICY.len()
}

const FIELDS: [&str; 13] = [
    "taskId",
    "conversationId",
    "interactionId",
    "interactionAuthority",
    "notice",
    "ownerId",
    "workspace",
    "endpoint",
    "memberId",
    "deviceId",
    "senderId",
    "senderName",
    "avatarUrl",
];

// The bridge exposes synchronous local handles for one SDK call. Never hold
// them across await. A send can reuse only the matching named app.
fn plan(
    count: usize,
    mut matches: impl FnMut(usize) -> bool,
    mut bind: impl FnMut(Option<usize>),
    mut present: impl FnMut(&'static str) -> bool,
    mut copy: impl FnMut(&'static str),
) -> Option<usize> {
    let app = (0..count).find(|&i| matches(i));
    bind(app);
    for field in FIELDS {
        if present(field) {
            copy(field);
        }
    }
    app
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn named(i: usize) -> bool;
    fn bind(app: i32);
    fn has(ptr: *const u8, n: usize) -> bool;
    fn include(ptr: *const u8, n: usize);
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn prepare(apps: usize) {
    plan(
        apps,
        |i| unsafe { named(i) },
        |app| unsafe { bind(app.map_or(-1, |i| i as i32)) },
        |s| unsafe { has(s.as_ptr(), s.len()) },
        |s| unsafe { include(s.as_ptr(), s.len()) },
    );
}

#[test]
fn routing_preserves_field_order_and_first_named_app() {
    let mut fields = vec![];
    let index = plan(
        4,
        |i| i >= 1,
        |app| assert_eq!(app, Some(1)),
        |k| matches!(k, "avatarUrl" | "deviceId" | "workspace" | "secret"),
        |k| fields.push(k),
    );
    assert_eq!(index, Some(1));
    assert_eq!(fields, ["workspace", "deviceId", "avatarUrl"]);
    assert_eq!(
        plan(
            0,
            |_| panic!(),
            |app| assert_eq!(app, None),
            |_| false,
            |_| panic!()
        ),
        None
    );
    assert_eq!(
        plan(
            2,
            |_| false,
            |app| assert_eq!(app, None),
            |_| false,
            |_| panic!()
        ),
        None
    );
}

// Classify provider codes without retaining or copying arbitrary provider text.
// 0 redacts the code, 1 keeps it, 2 also retires an unusable token.
fn classify(n: usize, at: impl Fn(usize) -> u32) -> u32 {
    let starts = |prefix: &[u8]| {
        n >= prefix.len() && prefix.iter().enumerate().all(|(i, &b)| at(i) == b as u32)
    };
    let offset = if starts(b"messaging/") {
        10
    } else if starts(b"app/") {
        4
    } else {
        return 0;
    };
    if n == offset || !(offset..n).all(|i| matches!(at(i), 45 | 97..=122)) {
        return 0;
    }
    for code in [
        "messaging/registration-token-not-registered",
        "messaging/invalid-registration-token",
    ] {
        if n == code.len() && starts(code.as_bytes()) {
            return 2;
        }
    }
    1
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn code_unit(i: usize) -> u32;
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn failure(n: usize) -> u32 {
    classify(n, |i| unsafe { code_unit(i) })
}

#[test]
fn exact_codes_and_redaction() {
    let check = |s: &str| classify(s.len(), |i| s.as_bytes()[i] as u32);
    for code in [
        "app/",
        "messaging/",
        "app/bad data",
        "app/錯",
        "messaging/x\n",
        "app/a1",
        "private/id",
    ] {
        assert_eq!(check(code), 0);
    }
    for code in [
        "messaging/invalid-registration-token",
        "messaging/registration-token-not-registered",
    ] {
        assert_eq!(check(code), 2);
    }
    for code in [
        "messaging/invalid-registration-tokens",
        "app/invalid-registration-token",
        "app/-",
    ] {
        assert_eq!(check(code), 1);
    }
}
