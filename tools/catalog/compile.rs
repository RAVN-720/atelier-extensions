//! Build-time compiler for the two view locales. Browser offsets are UTF-16.
//! The output is data, never executable source.
use std::cell::RefCell;
thread_local! {
    static INPUT: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

fn slots(text: &[u16]) -> Result<Vec<u32>, i32> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let start = i;
        i += 1;
        if text[start] != 123 {
            continue;
        }
        let mut number = Some(0u32);
        while let Some(&digit @ 48..=57) = text.get(i) {
            number = number.and_then(|n| n.checked_mul(10)?.checked_add((digit - 48) as u32));
            i += 1;
        }
        if i > start + 1 && text.get(i) == Some(&125) {
            i += 1;
            out.extend([start as u32, i as u32, number.ok_or(-2)?]);
        }
    }
    Ok(out)
}

fn compile_pair(source: &[u16], english: &[u16]) -> Result<Vec<u32>, i32> {
    let mut first = slots(source)?;
    let second = slots(english)?;
    let indices = |slots: &[u32]| {
        let mut ids = slots
            .chunks_exact(3)
            .map(|triple| triple[2])
            .collect::<Vec<_>>();
        ids.sort_unstable();
        ids
    };
    if indices(&first) != indices(&second) {
        return Err(-1);
    }
    first.extend(second);
    Ok(first)
}

#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u16 {
    INPUT.with_borrow_mut(|v| {
        v.resize(len, 0);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn compile(split: usize) -> i32 {
    INPUT.with_borrow(|v| {
        if split > v.len() {
            return -3;
        }
        match compile_pair(&v[..split], &v[split..]) {
            Ok(code) => OUTPUT.with_borrow_mut(|out| {
                *out = code;
                out.len() as i32
            }),
            Err(reason) => reason,
        }
    })
}
#[no_mangle]
pub extern "C" fn program() -> *const u32 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn units(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    #[test]
    fn offsets_and_reordering() {
        assert_eq!(
            compile_pair(&units("🧩{0}{12}"), &units("{12}/{0}")).unwrap(),
            [2, 5, 0, 5, 9, 12, 0, 4, 12, 5, 8, 0]
        );
        assert_eq!(compile_pair(&units("{1}{1}"), &units("{1}")), Err(-1));
        assert_eq!(compile_pair(&units("A{0}"), &units("B{1}")), Err(-1));
    }
    #[test]
    fn literal_braces_and_overflow() {
        assert_eq!(slots(&units("{x}{}{{0}}")).unwrap(), [6, 9, 0]);
        assert!(slots(&units("plain")).unwrap().is_empty());
        assert_eq!(slots(&units("{99999999999}")), Err(-2));
    }
}
