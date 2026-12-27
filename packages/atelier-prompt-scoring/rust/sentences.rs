//! Workflow sentence policy over exact JavaScript string units. The longest
//! pointer is 159 units. Longer text needs only the example prefix.
use super::sections::space;
use std::cell::RefCell;

fn lower(c: u16) -> u16 {
    if (65..=90).contains(&c) {
        c + 32
    } else {
        c
    }
}
fn after<'a>(text: &'a [u16], prefix: &str) -> Option<&'a [u16]> {
    let mut rest = text.iter();
    for unit in prefix.encode_utf16() {
        if rest.next().copied().map(lower) != Some(unit) {
            return None;
        }
    }
    Some(rest.as_slice())
}
fn colon(unit: u16) -> bool {
    matches!(unit, 58 | 0xff1a)
}
fn pointer(text: &[u16]) -> bool {
    for prefix in [
        "load",
        "see",
        "read",
        "reference",
        "detail",
        "details",
        "讀取",
        "參考",
        "詳見",
        "見",
    ] {
        if let Some(rest) = after(text, prefix) {
            let n = rest.iter().take_while(|&&u| space(u)).count();
            if rest.get(n).is_some_and(|&u| colon(u)) {
                return true;
            }
            if n > 0 && matches!(prefix, "見" | "詳見" | "參考" | "see") {
                let path = rest[n..].strip_prefix(&[91]).unwrap_or(&rest[n..]);
                // A markdown path needs at least one path character before ".md".
                for (i, &unit) in path.iter().enumerate() {
                    if !matches!(unit, 45..=57 | 65..=90 | 95 | 96 | 97..=122) {
                        break;
                    }
                    if i > 0 && unit == 46 && after(&path[i..], ".md").is_some() {
                        return true;
                    }
                }
            }
        }
    }
    false
}
fn classify(text: &[u16], len: usize, quoted: bool, emphatic: bool) -> u32 {
    if quoted {
        return 1;
    }
    if len < 160 && pointer(text) {
        return 2;
    }
    for prefix in ["e.g.", "for example", "example", "例如", "範例"] {
        if let Some(&u) = after(text, prefix).and_then(|rest| rest.first()) {
            if space(u) || colon(u) || matches!(u, 44 | 0xff0c) {
                return 3;
            }
        }
    }
    if len < 12
        && text
            .iter()
            .filter(|&&u| (0x3400..=0x9fff).contains(&u))
            .count()
            < 4
    {
        return 4;
    }
    if len <= 60 && !emphatic && text.last().is_some_and(|&u| colon(u)) {
        return 4;
    }
    0
}

// Coalesce only whitespace runs containing LF. Preserve other whitespace,
// including lone carriage returns, as it was in the judged sentence.
fn line(text: &[u16], out: &mut Vec<u16>) {
    let mut i = 0;
    while i < text.len() {
        if !space(text[i]) {
            out.push(text[i]);
            i += 1;
            continue;
        }
        let start = i;
        let mut newline = false;
        while i < text.len() && space(text[i]) {
            newline |= text[i] == 10;
            i += 1;
        }
        if newline {
            out.push(32);
        } else {
            out.extend_from_slice(&text[start..i]);
        }
    }
}
fn format_rule(text: &[u16], table: bool, out: &mut Vec<u16>) {
    if !table {
        return line(text, out);
    }
    for cell in text.split(|&unit| unit == 124) {
        if let Some(start) = cell.iter().position(|&unit| !space(unit)) {
            let end = cell.iter().rposition(|&unit| !space(unit)).unwrap();
            if !out.is_empty() {
                out.extend_from_slice(&[32, 0x2014, 32]);
            }
            line(&cell[start..=end], out);
        }
    }
}

thread_local! {
    pub(super) static TEXT: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
    static OUT: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}
#[no_mangle]
pub extern "C" fn sentence_input(n: usize) -> *mut u16 {
    TEXT.with_borrow_mut(|text| {
        text.resize(n, 0);
        text.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn sentence_shape(len: usize, quoted: bool, emphatic: bool) -> u32 {
    TEXT.with_borrow_mut(|text| {
        let kind = classify(text, len, quoted, emphatic);
        text.fill(0);
        kind
    })
}
#[no_mangle]
pub extern "C" fn render_rule(table: bool) -> usize {
    OUT.with_borrow_mut(|out| {
        out.clear();
        TEXT.with_borrow_mut(|text| {
            format_rule(text, table, out);
            text.fill(0);
        });
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn rule_output() -> *mut u16 {
    OUT.with_borrow_mut(|out| out.as_mut_ptr())
}

#[test]
fn prefixes_and_lengths() {
    let check = |s: &str| {
        let units: Vec<_> = s.encode_utf16().collect();
        classify(&units, units.len(), false, false)
    };
    assert_eq!(check("See [a.MD]"), 2);
    assert_eq!(check("see .md"), 4);
    assert_eq!(check("讀取 ："), 2);
    assert_eq!(check("範例，"), 3);
    assert_eq!(check("四個字元"), 0);
    assert_eq!(check(&format!("see:{}", "x".repeat(155))), 2);
    assert_eq!(check(&format!("see:{}", "x".repeat(156))), 0);
}
#[test]
fn lines_and_cells() {
    let mut out = vec![];
    format_rule(
        &" | a  b | | c  \n   d |".encode_utf16().collect::<Vec<_>>(),
        true,
        &mut out,
    );
    assert_eq!(String::from_utf16(&out).unwrap(), "a  b — c d");
}

pub(super) fn with_input<R>(f: impl FnOnce(&[u16]) -> R) -> R {
    TEXT.with_borrow_mut(|text| {
        let result = f(text);
        text.fill(0);
        result
    })
}
