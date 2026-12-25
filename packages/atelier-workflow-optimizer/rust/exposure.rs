//! Check hidden phrases by ordinal. Node owns normalized UTF-16 strings,
//! Rust owns word boundaries and the set of unaccounted-for lines.
use std::collections::BTreeSet;

#[derive(Default)]
struct Exposure {
    hidden: Vec<(usize, bool)>,
    pending: BTreeSet<usize>,
}

impl Exposure {
    fn matches(
        &self,
        len: usize,
        find: impl Fn(usize, usize) -> i32,
        unit: impl Fn(usize) -> u32,
    ) -> bool {
        self.hidden.iter().enumerate().any(|(id, &(n, han))| {
            let mut from = 0;
            while n <= len - from {
                let Ok(at) = usize::try_from(find(id, from)) else {
                    break;
                };
                if han || ((at == 0 || unit(at - 1) == 32) && (at + n == len || unit(at + n) == 32))
                {
                    return true;
                }
                from = at + 1;
            }
            false
        })
    }
    fn account(&mut self, row: usize, visible: bool) -> bool {
        if visible {
            self.pending.remove(&row);
        } else {
            self.pending.insert(row);
        }
        !self.pending.is_empty()
    }
}

#[cfg(target_arch = "wasm32")]
mod api {
    use super::*;
    use std::cell::RefCell;
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn hidden_index(id: usize, from: usize) -> i32;
        fn hidden_unit(at: usize) -> u32;
    }
    thread_local! {static STATE:RefCell<Exposure>=RefCell::new(Exposure::default());}

    #[no_mangle]
    pub extern "C" fn exposure_phrase(len: usize, han: bool) {
        if len > 0 {
            STATE.with_borrow_mut(|state| state.hidden.push((len, han)));
        }
    }
    #[no_mangle]
    pub extern "C" fn exposure_matches(len: usize) -> bool {
        STATE.with_borrow(|state| {
            state.matches(
                len,
                |i, from| unsafe { hidden_index(i, from) },
                |at| unsafe { hidden_unit(at) },
            )
        })
    }
    #[no_mangle]
    pub extern "C" fn exposure_account(id: usize, visible: bool) -> bool {
        STATE.with_borrow_mut(|state| state.account(id, visible))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn check(needle: &str, row: &str, han: bool) -> bool {
        let mut state = Exposure::default();
        state.hidden.push((needle.len(), han));
        state.matches(
            row.len(),
            |_, from| row[from..].find(needle).map_or(-1, |n| (n + from) as i32),
            |i| u32::from(row.as_bytes()[i]),
        )
    }
    #[test]
    fn exact_visibility_cancels_a_match() {
        assert!(!check("a b", "aa b", false));
        assert!(!check("a b", "a bc", false));
        assert!(check("a b", "see a b", false));
        assert!(check("a b", "aa b a b", false));
        let mut state = Exposure::default();
        assert!(state.account(1, false));
        assert!(state.account(1, false));
        assert!(state.account(2, true));
        assert!(!state.account(1, true));
    }
    #[test]
    fn han_substrings_do_not_require_spaces() {
        assert!(check("核心", "查核心資料", true));
        assert!(check("核心", "核心", true));
        let mut state = Exposure::default();
        assert!(state.account(1, false));
        assert!(state.account(2, false));
        assert!(state.account(1, true));
        assert!(!state.account(2, true));
    }
}
