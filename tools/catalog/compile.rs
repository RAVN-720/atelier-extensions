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

// Each optional count appears once, in its own clause. Compile the eight
// possibilities once, so rendering only looks up the nonzero-count mask.
fn plans(text: &[u16], ends: [usize; 3]) -> Result<Vec<u32>, i32> {
    let [a, b, c] = ends;
    if !(0 < a && a < b && b < c && c < text.len()) {
        return Err(-3);
    }
    let separator = &text[..a];
    let clauses = [&text[a..b], &text[b..c], &text[c..]];
    if !slots(separator)?.is_empty() {
        return Err(-1);
    }
    for (i, clause) in clauses.iter().enumerate() {
        let ops = slots(clause)?;
        if ops.len() != 3 || ops[2] != i as u32 {
            return Err(-1);
        }
    }
    let mut out = Vec::new();
    for mask in 0..8 {
        let pos = out.len();
        out.push(0);
        for (i, clause) in clauses.iter().enumerate() {
            if mask & (1 << i) == 0 {
                continue;
            }
            if out.len() > pos + 1 {
                out.extend(separator.iter().copied().map(u32::from));
            }
            out.extend(clause.iter().copied().map(u32::from));
        }
        out[pos] = (out.len() - pos - 1) as u32;
    }
    Ok(out)
}

#[no_mangle]
pub extern "C" fn compile_plans(a: usize, b: usize, c: usize) -> i32 {
    INPUT.with_borrow(|v| match plans(v, [a, b, c]) {
        Ok(code) => OUTPUT.with_borrow_mut(|out| {
            *out = code;
            out.len() as i32
        }),
        Err(reason) => reason,
    })
}

// An owner charter binds every declared host field once. Resolve names
// during generation, so untrusted task names or personas remain plain text.
fn named(names: &[u16], text: &[u16]) -> Result<Vec<u32>, i32> {
    let keys: Vec<_> = if names.is_empty() {
        Vec::new()
    } else {
        names.split(|x| *x == 0).collect()
    };
    let mut seen = vec![false; keys.len()];
    let mut code = Vec::new();
    let mut i = 0;
    while i + 1 < text.len() {
        if text[i..i + 2] != [123, 123] {
            i += 1;
            continue;
        }
        let start = i;
        i += 2;
        let len = text[i..]
            .windows(2)
            .position(|s| s == [125, 125])
            .ok_or(-1)?;
        let key = &text[i..i + len];
        let slot = keys.iter().position(|k| *k == key).ok_or(-1)?;
        if key.is_empty() || seen[slot] {
            return Err(-1);
        }
        seen[slot] = true;
        i += len + 2;
        code.extend([start as u32, i as u32, slot as u32]);
    }
    if seen.contains(&false) {
        return Err(-1);
    }
    Ok(code)
}
#[no_mangle]
pub extern "C" fn compile_named(split: usize) -> i32 {
    INPUT.with_borrow(|v| {
        if split > v.len() {
            return -3;
        }
        match named(&v[..split], &v[split..]) {
            Ok(code) => OUTPUT.with_borrow_mut(|out| {
                *out = code;
                out.len() as i32
            }),
            Err(reason) => reason,
        }
    })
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
    #[test]
    fn nonempty_clauses_and_position_validation() {
        let code = plans(&units("、{0}{1}{2}"), [1, 4, 7]).unwrap();
        let mut stream = code.into_iter();
        for want in [
            "",
            "{0}",
            "{1}",
            "{0}、{1}",
            "{2}",
            "{0}、{2}",
            "{1}、{2}",
            "{0}、{1}、{2}",
        ] {
            let size = stream.next().unwrap() as usize;
            assert_eq!(
                stream
                    .by_ref()
                    .take(size)
                    .map(|v| v as u16)
                    .collect::<Vec<_>>(),
                units(want)
            );
        }
        assert_eq!(stream.next(), None);
        assert_eq!(plans(&units(",{0}{0}{2}"), [1, 4, 7]), Err(-1));
        assert_eq!(plans(&units(",{0}{1}{2}"), [1, 7, 4]), Err(-3));
    }
    #[test]
    fn named_fields_are_complete_unique_and_exact() {
        let fields = units("id\0owner");
        assert_eq!(
            named(&fields, &units("🦀{{owner}}{{id}}")).unwrap(),
            [2, 11, 1, 11, 17, 0]
        );
        for bad in ["{{id}}", "{{id}}{{id}}", "{{id}}{{owner", "{{name}}{{id}}"] {
            assert!(named(&fields, &units(bad)).is_err());
        }
        assert_eq!(named(&[], &units("plain {json}")).unwrap().len(), 0);
    }
}
