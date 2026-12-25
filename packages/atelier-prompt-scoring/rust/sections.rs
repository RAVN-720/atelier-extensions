//! One bounded reader for both scoring units and section grouping. Offsets
//! count UTF-16 units; a chunk boundary can fall even inside a marker.
use std::cell::RefCell;
pub(super) fn space(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
const SINGLE: u32 = 0;
const BULLET: u32 = 1;
const PROSE: u32 = 2;
const TABLE: u32 = 3;
const PARAGRAPH: u32 = 4;

#[derive(Default)]
struct Line {
    indent: u32,
    prefix: [u16; 4],
    length: u32,
    trimmed: u32,
    last: u16,
    separator: bool,
    digits: bool,
    marker: bool,
    gap: bool,
    bullet: bool,
}
impl Line {
    fn push(&mut self, c: u16) {
        let ws = space(c);
        if self.length == 0 && ws {
            self.indent += 1;
            return;
        }
        if self.length < 4 {
            self.prefix[self.length as usize] = c
        }
        if self.length == 0 {
            self.separator = c == 124;
            self.digits = (48..=57).contains(&c);
            self.marker = matches!(c, 42 | 43 | 45);
        } else {
            self.separator &= ws || matches!(c, 58 | 124 | 45);
            self.bullet |= self.gap && !ws;
            self.gap = ws && (self.gap || self.marker);
            self.marker = self.digits && matches!(c, 46 | 41);
            self.digits &= (48..=57).contains(&c);
        }
        self.length += 1;
        if !ws {
            self.last = c;
            self.trimmed = self.length
        }
    }
    fn is_fence(&self) -> bool {
        matches!(self.prefix, [96, 96, 96, _] | [126, 126, 126, _])
    }
    fn ignored(&self) -> bool {
        self.prefix[0] == 35
            || self.prefix == [60, 33, 45, 45]
            || (self.prefix[0] == 64 && self.trimmed > 1 && !space(self.prefix[1]))
    }
}

#[derive(Default)]
struct Reader {
    offset: u32,
    start: u32,
    row: u32,
    line: Line,
    fence: bool,
    header: bool,
    open: Option<[u32; 5]>,
    paragraph: u32,
    base: u32,
    lf: Option<u32>,
    last_lf: u32,
    out: Vec<u32>,
}
impl Reader {
    fn flush(&mut self) {
        if let Some(group) = self.open.take() {
            self.out.extend(group)
        }
    }
    fn end_line(&mut self) {
        let l = std::mem::take(&mut self.line);
        if l.is_fence() {
            self.flush();
            self.fence = !self.fence;
            return;
        }
        if self.fence {
            return;
        }
        if l.length == 0 {
            self.flush();
            self.header = false;
            return;
        }
        let kind = if l.ignored() {
            SINGLE
        } else if l.prefix[0] == 124 {
            if l.separator && l.trimmed >= 3 && l.last == 124 {
                SINGLE
            } else if !self.header {
                self.header = true;
                SINGLE
            } else {
                TABLE
            }
        } else if l.bullet {
            BULLET
        } else {
            if let Some(group) = &mut self.open {
                if group[0] == PROSE || l.indent >= 2 {
                    group[2] = self.offset;
                    group[4] += 1;
                    return;
                }
            }
            PROSE
        };
        self.flush();
        self.open = Some([kind, self.start, self.offset, self.row, 1]);
        if kind == SINGLE || kind == TABLE {
            self.flush()
        }
    }
    fn boundary(&mut self) {
        if let Some(first) = self.lf.take() {
            if self.last_lf != first {
                self.out
                    .extend([PARAGRAPH, self.paragraph, first, self.base, 0]);
                self.paragraph = self.last_lf + 1;
                self.base = self.row;
            }
        }
    }
    fn feed(&mut self, text: &[u16], done: bool) {
        self.out.clear();
        let mut cursor = 0;
        while cursor < text.len() {
            // A fenced line needs only its first three non-indented units.
            // Once the opening character rules out a fence, skip to LF.
            if self.fence
                && self.line.length != 0
                && (self.line.length >= 3 || !matches!(self.line.prefix[0], 96 | 126))
            {
                let rest = &text[cursor..];
                let skip = rest.iter().position(|&c| c == 10).unwrap_or(rest.len());
                self.offset += skip as u32;
                cursor += skip;
                if cursor == text.len() {
                    break;
                }
            }
            let c = text[cursor];
            cursor += 1;
            if c == 10 {
                self.end_line();
                self.lf.get_or_insert(self.offset);
                self.last_lf = self.offset;
                self.row += 1;
                self.start = self.offset + 1;
            } else {
                if !space(c) {
                    self.boundary()
                }
                self.line.push(c);
            }
            self.offset += 1;
        }
        if done {
            self.end_line();
            self.flush();
            self.boundary();
            self.out
                .extend([PARAGRAPH, self.paragraph, self.offset, self.base, 0]);
        }
    }
}

thread_local! {
    static TEXT:RefCell<Vec<u16>>=const{RefCell::new(Vec::new())};
    static SCAN:RefCell<Reader>=RefCell::new(Reader::default());
}
#[no_mangle]
pub extern "C" fn section_text(n: usize) -> *mut u16 {
    TEXT.with_borrow_mut(|v| {
        v.resize(n, 0);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn section_feed(first: bool, done: bool) -> usize {
    SCAN.with_borrow_mut(|r| {
        if first {
            *r = Reader {
                out: std::mem::take(&mut r.out),
                ..Reader::default()
            }
        }
        TEXT.with_borrow_mut(|text| {
            r.feed(text, done);
            text.fill(0)
        });
        r.out.len()
    })
}
#[no_mangle]
pub extern "C" fn spans() -> *const u32 {
    SCAN.with_borrow(|r| r.out.as_ptr())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn scan(body: &[u16], out: &mut Vec<u32>) {
        let mut r = Reader::default();
        out.clear();
        let mut chunks = body.chunks(4096).peekable();
        while let Some(chunk) = chunks.next() {
            r.feed(chunk, chunks.peek().is_none());
            for entry in r.out.chunks_exact(5) {
                if entry[0] == PARAGRAPH {
                    out.extend(&entry[1..4]);
                }
            }
        }
    }
    #[test]
    fn state_survives_every_split() {
        let body: Vec<_> = "3. word\n  cont\na\nb\n\n| H |\n|---|\n| body |\n~~~\nhidden\n~~~\n# x"
            .encode_utf16()
            .collect();
        let mut r = Reader::default();
        r.feed(&body, true);
        assert_eq!(
            r.out
                .chunks_exact(5)
                .map(|e| (e[0], e[4]))
                .collect::<Vec<_>>(),
            [
                (BULLET, 2),
                (PROSE, 2),
                (PARAGRAPH, 0),
                (SINGLE, 1),
                (SINGLE, 1),
                (TABLE, 1),
                (SINGLE, 1),
                (PARAGRAPH, 0)
            ]
        );
        for i in 0..=body.len() {
            let mut parts = Reader::default();
            parts.feed(&body[..i], false);
            let mut joined = parts.out.clone();
            parts.feed(&body[i..], true);
            joined.extend(parts.out);
            assert_eq!(joined, r.out);
        }
    }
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
