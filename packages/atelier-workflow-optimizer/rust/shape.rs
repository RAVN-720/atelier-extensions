//! Validate planned edits with host offsets. Only link spans are sorted.
//! No full sentence or URL is allocated in Wasm.
use crate::words::space;
use std::cmp::Ordering;
type Span = (usize, usize);

fn marked(n: usize, at: impl Fn(usize) -> u32) -> bool {
    let Some(i) = (0..n).find(|&j| !space(at(j))) else {
        return false;
    };
    let starts =
        |p: &[u8]| i + p.len() <= n && p.iter().enumerate().all(|(j, c)| at(i + j) == *c as u32);
    match at(i) {
        35 | 62 | 124 => true,
        45 | 42 | 43 => (i + 1 < n && space(at(i + 1))) || starts(b"---"),
        96 | 126 => i + 2 < n && at(i) == at(i + 1) && at(i) == at(i + 2),
        60 => starts(b"<!--"),
        64 => i + 1 < n && !space(at(i + 1)),
        48..=57 => {
            let j = (i + 1..n).find(|&k| !matches!(at(k), 48..=57)).unwrap_or(n);
            j + 1 < n && matches!(at(j), 46 | 41) && space(at(j + 1))
        }
        _ => false,
    }
}
fn columns(n: usize, mut at: impl FnMut(usize) -> u32) -> usize {
    if n < 2 || at(0) != 124 || at(n - 1) != 124 {
        return 0;
    }
    let mut count = 1;
    let mut prev = 0;
    for i in 0..n {
        let c = at(i);
        if matches!(c, 10 | 13 | 0x2028 | 0x2029) {
            return 0;
        }
        if c == 124 && prev != 92 {
            count += 1;
        }
        prev = c;
    }
    count
}
fn links(n: usize, at: &impl Fn(usize) -> u32) -> Vec<Span> {
    let mut result = Vec::new();
    let mut i = 0;
    while i + 1 < n {
        if at(i) != 93 || at(i + 1) != 40 {
            i += 1;
            continue;
        }
        i += 2;
        let a = i;
        while i < n {
            let c = at(i);
            if c == 41 || space(c) {
                break;
            }
            i += 1;
        }
        result.push((a, i - a));
    }
    // The original newline-joined signature treats a single empty
    // destination as equivalent to no links.
    if result.len() == 1 && result[0].1 == 0 {
        result.clear();
    }
    result.sort_unstable_by(|&a, &b| compare(a, at, b, at));
    result
}
fn compare(
    a: Span,
    left: &impl Fn(usize) -> u32,
    b: Span,
    right: &impl Fn(usize) -> u32,
) -> Ordering {
    a.1.cmp(&b.1).then_with(|| {
        (0..a.1)
            .map(|i| left(a.0 + i))
            .cmp((0..b.1).map(|i| right(b.0 + i)))
    })
}
fn same(n: usize, left: impl Fn(usize) -> u32, m: usize, right: impl Fn(usize) -> u32) -> bool {
    let a = links(n, &left);
    let b = links(m, &right);
    a.len() == b.len()
        && a.into_iter()
            .zip(b)
            .all(|(x, y)| compare(x, &left, y, &right).is_eq())
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn shape(mode: u32, n: usize, m: usize) -> usize {
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn unit(row: usize, i: usize) -> u32;
    }
    let left = |i| unsafe { unit(0, i) };
    match mode {
        0 => marked(n, left) as usize,
        1 => {
            if n < 4096 {
                return columns(n, left);
            }
            #[link(wasm_import_module = "env")]
            extern "C" {
                fn read_units(i: usize, offset: usize, ptr: *mut u16, capacity: usize) -> usize;
            }
            let mut data = [0u16; 4096];
            let mut start = n;
            let count = columns(n, |i| {
                if i < start || i >= start + data.len() {
                    if i == n - 1 || i == 0 {
                        return left(i);
                    }
                    start = i;
                    let size = (n - start).min(data.len());
                    unsafe {
                        read_units(0, start, data.as_mut_ptr(), size);
                    }
                }
                data[i - start] as u32
            });
            data.fill(0);
            std::hint::black_box(&data);
            count
        }
        2 => same(n, left, m, |i| unsafe { unit(1, i) }) as usize,
        _ => unreachable!(),
    }
}
#[test]
fn markdown() {
    for (value, mark, count) in [
        ("  5) ok", true, 0),
        ("  22.5", false, 0),
        (" @", false, 0),
        ("@x", true, 0),
        ("---", true, 0),
        ("|a\\|b|", true, 3),
        ("|a\r|", true, 0),
    ] {
        let s: Vec<_> = value.encode_utf16().collect();
        assert_eq!(marked(s.len(), |i| s[i] as u32), mark);
        assert_eq!(columns(s.len(), |i| s[i] as u32), count);
    }
}
#[test]
fn destinations() {
    let eq = |x: &str, y: &str| {
        let a: Vec<_> = x.encode_utf16().collect();
        let b: Vec<_> = y.encode_utf16().collect();
        same(a.len(), |i| a[i] as u32, b.len(), |i| b[i] as u32)
    };
    assert!(eq("]()", ""));
    assert!(!eq("]() ]()", ""));
    assert!(eq("](a) ](b 註記)", "](b) ](a"));
    assert!(!eq("](a) ](b)", "](a) ](a)"));
}

// Shared action guide. The host supplies only the dynamic item JSON.
const GUIDE: &str = r##"What each kind of item asks for:
- rewrite: fix the fault named in "reason" in that sentence, keeping its meaning and staying one sentence. Answer {"id", "text"}; leave the item out when you cannot fix it without inventing a requirement.
- instruct: follow "instruction" (any language) in the named sentences, about the quoted words. Answer {"id", "edits": [{"sentence": <number>, "text": <the whole new sentence, or "" to remove it>}]}; when "instruction" is a numbered list also "done": the numbers you carried out in full.
- whole: follow "instruction" for the prompt as a whole, changing only the named sentences. Answer {"id", "edits": [...]} as above; to add a rule, put it on a new line after the sentence it follows. Text marked 照寫 is written exactly as it is.
- carry: "edited" is how the person rewrote the sentence "shown", a translation of "text". Answer {"id", "text"}: "text" changed to say what "edited" says, in the language of "text", untouched where the meaning is the same.
- carry_new: answer {"id", "text"}: "edited" written in the language of the instructions.
- carry_line: a heading or the head of a table. Answer {"id", "text"}: "edited" written in the language of the instructions as one line in the same form, without a heading marker; "text", when not null, is what it says now.
Carried texts keep the cells of a table row and every link's address as "edited" has them.
- locate: "words" were selected in "shown", a translation of "text". Answer {"id", "words"}: the exact part of "text" that says them, copied character for character and occurring once; when "edited" is not null also "text": what replaces that part, saying what "edited" says in the language of the instructions.

Reply with only a JSON array holding one answer per item."##;
#[no_mangle]
pub extern "C" fn guide_ptr() -> *const u8 {
    GUIDE.as_ptr()
}
#[no_mangle]
pub extern "C" fn guide_len() -> usize {
    GUIDE.len()
}

// The header separator may include blank lines, spaces or escaped Unicode
// whitespace. Match the longest valid separator and leave the first data
// row intact. Read the suffix through host offsets, never a copied string.
fn line_end(n: usize, start: usize, header: bool, blank: bool, at: impl Fn(usize) -> u32) -> usize {
    let mut stop = start;
    if header && start < n && at(start) == 10 {
        let mut cursor = start + 1;
        while cursor < n && space(at(cursor)) {
            cursor += 1;
        }
        if cursor < n && at(cursor) == 124 {
            let first = cursor;
            cursor += 1;
            let mut closing = false;
            while cursor < n {
                let c = at(cursor);
                if !space(c) {
                    if !matches!(c, 58 | 45 | 124) {
                        break;
                    }
                    closing = c == 124 && cursor > first + 1;
                } else if c == 10 && closing {
                    stop = cursor;
                    closing = false;
                }
                cursor += 1;
            }
            if closing && cursor == n {
                stop = cursor;
            }
        }
    }
    if blank {
        stop
    } else if stop + 1 < n && at(stop) == 10 && at(stop + 1) == 10 {
        stop + 2
    } else {
        (stop + 1).min(n)
    }
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn removal_end(n: usize, start: usize, header: bool, blank: bool) -> usize {
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn unit(row: usize, i: usize) -> u32;
    }
    line_end(n, start, header, blank, |i| unsafe { unit(0, i) })
}

#[test]
fn table_removal_handles_adjacent_rows_and_blank_lines() {
    for (suffix, keep, expected) in [
        ("\n|---|\n|a|", false, "\n|---|\n"),
        ("\n　|---|　\n\n|a|", true, "\n　|---|　"),
        ("\n|:--|\n|---|\n\nText", false, "\n|:--|\n|---|\n\n"),
        ("\n||\n|a|", true, ""),
        ("\n|a|", false, "\n"),
        ("\n|||", true, "\n|||"),
        ("", false, ""),
    ] {
        let data = suffix.encode_utf16().collect::<Vec<_>>();
        let end = line_end(data.len(), 0, true, keep, |i| data[i] as u32);
        assert_eq!(String::from_utf16(&data[..end]).unwrap(), expected);
    }
}
