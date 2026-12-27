//! Compile settings write admission and receipt effects for browser views.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Action {
    Ignore,
    Start,
    Replay,
    Publish,
    Revalidate,
}
use Action::*;

#[derive(Clone, Copy)]
enum View {
    Disk,
    Asana,
}

const ACTIVE: u8 = 1;
const BUSY: u8 = 2;
const PENDING: u8 = 4;
const RETRY: u8 = 8;

fn admit(view: View, flags: u8) -> Action {
    let disk = matches!(view, View::Disk);
    let retry = flags & RETRY != 0;
    let pending = flags & PENDING != 0;
    if flags & BUSY != 0 || (disk && flags & ACTIVE == 0) || (retry && !pending) {
        Ignore
    } else if pending && (disk || retry) {
        Replay
    } else {
        Start
    }
}

fn receipt(view: View, has_rules: bool) -> Action {
    match view {
        View::Disk => Revalidate,
        View::Asana if has_rules => Publish,
        View::Asana => Ignore, // e.g. an OAuth URL, not settings
    }
}

fn table(view: View) -> String {
    let actions: Vec<_> = (0..16)
        .map(|flags| format!("\"{:?}\"", admit(view, flags)))
        .collect();
    format!(
        r#"{{"admit":[{}],"receipt":["{:?}","{:?}"]}}"#,
        actions.join(","),
        receipt(view, false),
        receipt(view, true)
    )
}

fn main() {
    println!(
        r#"{{"active":{ACTIVE},"busy":{BUSY},"pending":{PENDING},"retry":{RETRY},"disk":{},"asana":{}}}"#,
        table(View::Disk),
        table(View::Asana)
    );
}

#[test]
fn inactive_disk_and_concurrent_writes_are_blocked() {
    for flags in 0..16 {
        if flags & ACTIVE == 0 {
            assert_eq!(admit(View::Disk, flags), Ignore);
        }
        for view in [View::Disk, View::Asana] {
            if flags & BUSY != 0 {
                assert_eq!(admit(view, flags), Ignore);
            }
            if flags & RETRY != 0 {
                assert_ne!(admit(view, flags), Start);
            }
        }
    }
}

#[test]
fn retain_payload_until_receipt() {
    for view in [View::Disk, View::Asana] {
        assert_eq!(admit(view, ACTIVE), Start);
        assert_eq!(admit(view, ACTIVE | RETRY), Ignore);
        assert_eq!(admit(view, ACTIVE | PENDING | RETRY), Replay);
    }
    assert_eq!(admit(View::Disk, ACTIVE | PENDING), Replay);
    assert_eq!(admit(View::Asana, ACTIVE | PENDING), Start);
    assert_eq!(receipt(View::Disk, false), Revalidate);
    assert_eq!(receipt(View::Asana, false), Ignore);
    assert_eq!(receipt(View::Asana, true), Publish);
}
