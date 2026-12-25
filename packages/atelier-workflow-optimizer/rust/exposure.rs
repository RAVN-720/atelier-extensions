//! A translated draft may contain hidden words only in an already visible row.
//! Keep matching draft rows, then discard each one the visible text accounts for.
use std::{cell::RefCell, collections::BTreeSet};

#[derive(Default)]
struct Exposure {
    hidden: Vec<String>,
    pending: BTreeSet<String>,
}

impl Exposure {
    fn accept(&mut self, op: u32, text: &str) -> bool {
        match op {
            0 if !text.is_empty() => self.hidden.push(format!(" {text} ")),
            1 if !text.is_empty() => self.hidden.push(text.to_owned()),
            2 if !self.hidden.is_empty() && !text.is_empty() => {
                let row = format!(" {text} ");
                if self.hidden.iter().any(|needle| row.contains(needle)) {
                    self.pending.insert(text.to_owned());
                }
            }
            3 => {
                self.pending.remove(text);
            }
            0..=2 => {}
            _ => panic!("unknown exposure operation"),
        }
        !self.pending.is_empty()
    }
}

thread_local! {static STATE:RefCell<Exposure>=RefCell::new(Exposure::default());}

thread_local! {static INPUT:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};}

#[no_mangle]
pub extern "C" fn exposure_input(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|v| {
        v.resize(len, 0);
        v.as_mut_ptr()
    })
}

// The adapter uses a private instance per draft. Invalid input fails the check.
#[no_mangle]
pub extern "C" fn exposure(op: u32) -> bool {
    INPUT.with_borrow(|bytes| {
        let text = std::str::from_utf8(bytes).expect("invalid normalized text");
        STATE.with_borrow_mut(|state| state.accept(op, text))
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_visibility_cancels_a_match() {
        let mut state = Exposure::default();
        state.accept(0, "a b");
        assert!(!state.accept(2, "aa b"));
        assert!(!state.accept(2, "a bc"));
        assert!(state.accept(2, "see a b"));
        assert!(state.accept(2, "see a b"));
        assert!(state.accept(3, "a b"));
        assert!(!state.accept(3, "see a b"));
    }
    #[test]
    fn han_substrings_do_not_require_spaces() {
        let mut state = Exposure::default();
        state.accept(1, "核心");
        assert!(state.accept(2, "查核心資料"));
        assert!(state.accept(2, "核心"));
        assert!(state.accept(3, "核心"));
        assert!(!state.accept(3, "查核心資料"));
    }
}
