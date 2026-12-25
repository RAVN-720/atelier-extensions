//! Compile the timeline's precedence table. The browser collects facts once.
//! No code generation or dynamic evaluation crosses the view sandbox.
const STATES: [&str; 9] = [
    "done",
    "blocked",
    "waiting",
    "review",
    "user",
    "paused",
    "scheduled",
    "active",
    "idle",
];
const MIX: [&str; 7] = [
    "done",
    "active",
    "scheduled",
    "idle",
    "review",
    "waiting",
    "blocked",
];
const BLOCKED: u8 = 1;
const DEPENDS: u8 = 2;
const ASK: u8 = 4;
const OTHER: u8 = 8;
const VIEWER: u8 = 16;
const PAUSED: u8 = 32;
const RUNNING: u8 = 64;
const DONE: u8 = 128;

fn classify(bits: u8) -> u8 {
    for (fact, index) in [
        (DONE, 0),
        (BLOCKED, 1),
        (DEPENDS, 2),
        (ASK, 3),
        (OTHER, 2),
        (VIEWER, 4),
        (PAUSED, 5),
        (RUNNING, 7),
    ] {
        if bits & fact != 0 {
            return index;
        }
    }
    8
}
fn compile() -> String {
    let status: Vec<_> = (0..=255).map(classify).collect();
    let mut filters = Vec::new();
    let mut rules = Vec::new();
    for state in STATES {
        let mix = match state {
            "user" => "review",
            "paused" => "active",
            x => x,
        };
        let group = MIX.iter().position(|&s| s == mix).unwrap();
        let filter = match state {
            "idle" => "null".to_owned(),
            "paused" => r#""active""#.to_owned(),
            x => format!(r#""{x}""#),
        };
        let attention = matches!(state, "user" | "review");
        let minor = !attention && !matches!(state, "blocked" | "waiting");
        filters.push(format!(r#""{state}":{filter}"#));
        rules.push(format!(
            r#""{state}":{{"group":{group},"attention":{attention},"minor":{minor}}}"#
        ));
    }
    format!(
        r#"{{"states":{STATES:?},"mix":{MIX:?},"status":{status:?},"rules":{{{}}},"filters":{{{}}},"stages":{{"blocked":{BLOCKED},"failed":{BLOCKED},"awaiting_user":{ASK},"paused":{PAUSED}}},"bits":{{"blocked":{BLOCKED},"depends":{DEPENDS},"ask":{ASK},"other":{OTHER},"viewer":{VIEWER},"running":{RUNNING},"done":{DONE}}}}}"#,
        rules.join(","),
        filters.join(",")
    )
}
fn main() {
    println!("{}", compile())
}
#[test]
fn priority() {
    for bits in 0..=255 {
        let expected = if bits & DONE != 0 {
            "done"
        } else if bits & BLOCKED != 0 {
            "blocked"
        } else if bits & DEPENDS != 0 {
            "waiting"
        } else if bits & ASK != 0 {
            "review"
        } else if bits & OTHER != 0 {
            "waiting"
        } else if bits & VIEWER != 0 {
            "user"
        } else if bits & PAUSED != 0 {
            "paused"
        } else if bits & RUNNING != 0 {
            "active"
        } else {
            "idle"
        };
        assert_eq!(STATES[classify(bits) as usize], expected);
    }
}
#[test]
fn groups() {
    let out = compile();
    assert!(out.contains(r#""user":{"group":4,"attention":true,"minor":false}"#));
    assert!(out.contains(r#""paused":"active""#));
    assert!(out.contains(r#""idle":null"#));
}
