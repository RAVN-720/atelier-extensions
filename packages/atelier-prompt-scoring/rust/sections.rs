//! Locate Markdown paragraph ranges and their zero-based line offsets in
//! one pass, using UTF-16 positions and JavaScript whitespace semantics.
use std::cell::RefCell;
pub(super) fn space(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
fn scan(body: &[u16], out: &mut Vec<u32>) {
    out.clear();
    let (mut i, mut start, mut line, mut base) = (0, 0, 0, 0);
    while i < body.len() {
        if body[i] != 10 {
            i += 1;
            continue;
        }
        let boundary = i;
        let mut last = i;
        while i < body.len() && space(body[i]) {
            if body[i] == 10 {
                line += 1;
                last = i;
            }
            i += 1;
        }
        // Greedy LF, whitespace, LF. Indentation following the final LF
        // belongs to the next paragraph.
        if last != boundary {
            out.extend_from_slice(&[start as u32, boundary as u32, base]);
            base = line;
            start = last + 1;
        }
    }
    out.extend_from_slice(&[start as u32, body.len() as u32, base]);
}
thread_local! {
    static TEXT:RefCell<Vec<u16>>=const{RefCell::new(Vec::new())};
    static SPANS:RefCell<Vec<u32>>=const{RefCell::new(Vec::new())};
}
#[no_mangle]
pub extern "C" fn section_text(n: usize) -> *mut u16 {
    TEXT.with_borrow_mut(|v| {
        v.resize(n, 0);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn paragraphs() -> usize {
    SPANS.with_borrow_mut(|out| {
        TEXT.with_borrow_mut(|text| {
            scan(text, out);
            text.fill(0)
        });
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn spans() -> *const u32 {
    SPANS.with_borrow(|out| out.as_ptr())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn line_coordinates() {
        let mut out = Vec::new();
        scan(
            &"a\nb\n  \n\u{feff}\n  字"
                .encode_utf16()
                .collect::<Vec<_>>(),
            &mut out,
        );
        assert_eq!(out, [0, 3, 0, 9, 12, 4]);
        scan(&"x\n\u{85}\n".encode_utf16().collect::<Vec<_>>(), &mut out);
        assert_eq!(out, [0, 4, 0]);
    }
    #[test]
    fn long_input() {
        let mut out = Vec::new();
        scan(&[65, 10, 10].repeat(200000), &mut out);
        assert_eq!(&out[out.len() - 3..], [600000, 600000, 400000]);
    }
}
