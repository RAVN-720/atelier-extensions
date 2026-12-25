//! Stateless policy. The host supplies one synchronous projection at a time.
//! No project descriptions, credentials or pending decisions are stored here.
#![cfg_attr(target_arch = "wasm32", no_std)]
#![cfg_attr(not(any(test, target_arch = "wasm32")), allow(dead_code))]
#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

// Current hosts own routing and use the provider's generic choice API.
#[no_mangle]
pub extern "C" fn timeout_ms() -> u32 {
    20_000
}
#[no_mangle]
pub extern "C" fn accepts_count(n: u32) -> bool {
    n <= 255
}
#[no_mangle]
pub extern "C" fn accepts_answer(choice: bool, text: bool, listed: bool) -> bool {
    choice && text && listed
}

const NO_PROJECT: i32 = -1;
const UNKNOWN_INTENT: i32 = -2;
const NO_ELIGIBLE: i32 = -3;
const NO_SELECTION: i32 = -4;
const CHAT: i32 = 0;
const ASK_INTENT: i32 = 1;
const ASK_PROJECT: i32 = 2;
const ASK_OPTIONAL: i32 = 3;
const ASK_REQUIRED: i32 = 4;
const WORKFLOW: i32 = 5;

#[no_mangle]
pub extern "C" fn limit() -> u32 {
    600
}

#[no_mangle]
pub extern "C" fn begin(selected: i32, count: u32) -> i32 {
    match selected {
        -2 if count > 0 => ASK_PROJECT,
        -1 => NO_PROJECT,
        _ => ASK_INTENT,
    }
}

trait Candidates {
    fn active(&self, i: u32) -> bool;
    fn global(&self, i: u32) -> bool;
    fn matches_project(&self, i: u32) -> bool;
    fn offer(&mut self, i: u32);
}

// Only an explicit chat intent can bypass workflow selection when candidates
// exist. Development fails closed both before and after the asynchronous call.
fn advance(list: &mut impl Candidates, intent: u32, count: u32) -> i32 {
    match intent {
        0 => return UNKNOWN_INTENT,
        1 => return CHAT,
        _ => {}
    }
    let mut any = false;
    for i in 0..count {
        if list.active(i) && (list.global(i) || list.matches_project(i)) {
            any = true;
            list.offer(i);
        }
    }
    match (intent == 2, any) {
        (true, false) => NO_ELIGIBLE,
        (true, true) => ASK_REQUIRED,
        (false, false) => CHAT,
        (false, true) => ASK_OPTIONAL,
    }
}

#[no_mangle]
pub extern "C" fn finish(stage: i32, selected: bool) -> i32 {
    if selected {
        WORKFLOW
    } else if stage == ASK_REQUIRED {
        NO_SELECTION
    } else {
        CHAT
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn active(i: u32) -> bool;
        fn global(i: u32) -> bool;
        fn matches_project(i: u32) -> bool;
        fn offer(i: u32);
    }
    struct Host;
    impl Candidates for Host {
        fn active(&self, i: u32) -> bool {
            unsafe { active(i) }
        }
        fn global(&self, i: u32) -> bool {
            unsafe { global(i) }
        }
        fn matches_project(&self, i: u32) -> bool {
            unsafe { matches_project(i) }
        }
        fn offer(&mut self, i: u32) {
            unsafe { offer(i) }
        }
    }
    #[no_mangle]
    pub extern "C" fn choose(intent: u32, count: u32) -> i32 {
        advance(&mut Host, intent, count)
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    use std::io::Read;
    let mut wasm = String::new();
    std::io::stdin().read_to_string(&mut wasm).unwrap();
    let wasm = wasm.trim();
    assert!(
        wasm.starts_with("AGFzb")
            && wasm
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
    );
    print!("{}", include_str!("host.cjs").replace("WASM_BASE64", wasm));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transport_bounds() {
        assert_eq!(timeout_ms(), 20_000);
        assert!(accepts_count(255));
        assert!(!accepts_count(256));
        for bits in 0..8 {
            assert_eq!(
                accepts_answer(bits & 1 != 0, bits & 2 != 0, bits & 4 != 0),
                bits == 7
            );
        }
    }
    #[derive(Default)]
    struct List(Vec<u32>);
    impl Candidates for List {
        fn active(&self, i: u32) -> bool {
            i != 0
        }
        fn global(&self, i: u32) -> bool {
            i <= 1
        }
        fn matches_project(&self, i: u32) -> bool {
            i == 3
        }
        fn offer(&mut self, i: u32) {
            self.0.push(i)
        }
    }
    #[test]
    fn explicit_selection_skips_project_offers() {
        assert_eq!(begin(-1, 30), NO_PROJECT);
        assert_eq!(begin(-2, 30), ASK_PROJECT);
        assert_eq!(begin(-2, 0), ASK_INTENT);
        assert_eq!(begin(1, 30), ASK_INTENT);
    }
    #[test]
    fn eligibility_and_order() {
        let mut list = List::default();
        assert_eq!(advance(&mut list, 0, 4), UNKNOWN_INTENT);
        assert_eq!(advance(&mut list, 1, 4), CHAT);
        assert!(list.0.is_empty());
        assert_eq!(advance(&mut list, 2, 4), ASK_REQUIRED);
        assert_eq!(list.0, [1, 3]);
    }
    #[test]
    fn development_requires_a_selection() {
        assert_eq!(advance(&mut List::default(), 2, 1), NO_ELIGIBLE);
        assert_eq!(advance(&mut List::default(), 3, 1), CHAT);
        assert_eq!(finish(ASK_REQUIRED, false), NO_SELECTION);
        assert_eq!(finish(ASK_OPTIONAL, false), CHAT);
        assert_eq!(finish(ASK_REQUIRED, true), WORKFLOW);
    }
}
