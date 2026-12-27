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
const ITEM: u32 = 5;
const BREAK: u32 = 6;
const JUDGED: u32 = 7;
const IGNORED: u32 = 8;
const FENCED: u32 = 9;
const BUDGET: u32 = 600;

// Rules always retain the complete group. Smaller paragraphs travel intact,
// accompanied by the item spans for clarity. When a paragraph outgrows the
// budget, stream its nonblank groups (one row per fenced line) instead.
// At most one small paragraph's coordinates survive between input chunks.
#[derive(Default)]
struct Paragraph {
    pending: Vec<[u32; 5]>,
    wide: bool,
}
impl Paragraph {
    fn widen(&mut self, out: &mut Vec<u32>) {
        self.wide = true;
        out.extend([BREAK, 0, 0, 0, 0]);
        for row in self.pending.drain(..) {
            out.extend(row);
        }
    }
    fn row(&mut self, out: &mut Vec<u32>, start: u32, row: [u32; 5]) {
        if !self.wide && row[2] - start > BUDGET {
            self.widen(out);
        }
        if self.wide {
            out.extend(row);
        } else {
            self.pending.push(row);
        }
    }
    fn finish(&mut self, out: &mut Vec<u32>, start: u32, end: u32, base: u32) {
        if !self.wide && end - start > BUDGET {
            self.widen(out);
        }
        if self.wide {
            out.extend([BREAK, 0, 0, 0, 0]);
        } else {
            out.extend([PARAGRAPH, start, end, base, 0]);
            for mut row in self.pending.drain(..).filter(|row| row[0] == JUDGED) {
                row[0] = ITEM;
                out.extend(row);
            }
        }
        self.wide = false;
    }
}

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
    pack: Option<Paragraph>,
    paragraph: u32,
    base: u32,
    lf: Option<u32>,
    last_lf: u32,
    out: Vec<u32>,
}
impl Reader {
    fn flush(&mut self) {
        if let Some(group) = self.open.take() {
            if let Some(pack) = &mut self.pack {
                let mut row = group;
                row[0] = if group[0] == SINGLE { IGNORED } else { JUDGED };
                pack.row(&mut self.out, self.paragraph, row);
            }
            if group[0] != SINGLE || self.pack.is_none() {
                self.out.extend(group)
            }
        }
    }
    fn finish_paragraph(&mut self, end: u32) {
        if let Some(pack) = &mut self.pack {
            pack.finish(&mut self.out, self.paragraph, end, self.base);
        } else {
            self.out
                .extend([PARAGRAPH, self.paragraph, end, self.base, 0]);
        }
    }
    fn end_line(&mut self) {
        let l = std::mem::take(&mut self.line);
        if self.fence || l.is_fence() {
            self.flush();
            if l.is_fence() {
                self.fence = !self.fence;
            }
            if l.length != 0 {
                if let Some(pack) = &mut self.pack {
                    pack.row(
                        &mut self.out,
                        self.paragraph,
                        [FENCED, self.start, self.offset, self.row, 1],
                    );
                }
            }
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
                self.finish_paragraph(first);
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
            self.finish_paragraph(self.offset);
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
pub extern "C" fn section_feed(first: bool, done: bool, pack: bool) -> usize {
    SCAN.with_borrow_mut(|r| {
        if first {
            *r = Reader {
                pack: pack.then(Paragraph::default),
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
    fn packing_survives_every_chunk_split() {
        let body: Vec<_> = format!(
            "a\n\n  - Test this.\n    detail\n~~~\n{}\n~~~\n\n# x",
            "x".repeat(610)
        )
        .encode_utf16()
        .collect();
        let scan = |chunk| {
            let mut r = Reader {
                pack: Some(Paragraph::default()),
                ..Default::default()
            };
            let mut out = vec![];
            for part in body.chunks(chunk) {
                r.feed(part, false);
                out.extend_from_slice(&r.out);
            }
            r.feed(&[], true);
            out.extend_from_slice(&r.out);
            out
        };
        let expected = scan(body.len());
        for chunk in 1..=body.len() {
            assert_eq!(scan(chunk), expected);
        }
        let kinds: Vec<u32> = expected.chunks_exact(5).map(|s| s[0]).collect();
        assert_eq!(
            kinds,
            [
                PROSE, PARAGRAPH, ITEM, BULLET, BREAK, JUDGED, FENCED, FENCED, FENCED, BREAK,
                PARAGRAPH
            ]
        );
        assert_eq!(section_join(PARAGRAPH, 596, 2), 2);
        assert_eq!(section_join(PARAGRAPH, 597, 2), 0);
        assert_eq!(section_join(JUDGED, 597, 2), 1);
    }
    #[test]
    fn bounded_paragraph_bookkeeping() {
        let mut r = Reader {
            pack: Some(Paragraph::default()),
            ..Default::default()
        };
        for _ in 0..1000 {
            r.feed(&[64, 97, 10].repeat(256), false);
            assert!(r.pack.as_ref().unwrap().pending.len() <= BUDGET as usize);
            assert!(r.out.len() < 3000);
        }
        assert!(r.pack.unwrap().wide);
    }
    #[test]
    fn long_input() {
        let mut out = Vec::new();
        scan(&[65, 10, 10].repeat(200000), &mut out);
        assert_eq!(&out[out.len() - 3..], [600000, 600000, 400000]);
    }
}

// Match the last complete sentence before the UTF-16 budget. The caller
// supplies exactly one unit of lookahead for the English start predicate.
// Pack line advance with width so the bridge never splits fragments again.
fn cut(window: &[u16], sentences: bool) -> u32 {
    let budget = window.len() - 1;
    let mut end = 0;
    if sentences {
        for (i, &c) in window[..budget].iter().enumerate() {
            match c {
                0x3002 | 0xff01 | 0xff1f | 0xff1b => end = i + 1,
                46 | 33 | 63 => {
                    let mut next = i + 1;
                    while next <= budget && space(window[next]) {
                        next += 1
                    }
                    if next > i + 1
                        && next <= budget
                        && matches!(window[next],65..=90|48..=57|96|34|39|40|42|91|0x3400..=0x9fff)
                    {
                        end = next;
                    }
                }
                _ => {}
            }
        }
    }
    if end == 0 {
        end = window
            .iter()
            .rposition(|&c| c == 32)
            .filter(|i| i * 2 >= budget)
            .unwrap_or(budget);
        if (0xd800..=0xdbff).contains(&window[end - 1]) {
            end -= 1
        }
    }
    let rows = window[..end].iter().filter(|&&c| c == 10).count();
    end as u32 | (rows as u32) << 16
}
#[no_mangle]
pub extern "C" fn section_cut(sentences: bool) -> u32 {
    TEXT.with_borrow_mut(|v| {
        let result = cut(v, sentences);
        v.fill(0);
        result
    })
}

/// Number of newlines to insert. Zero starts a piece. Oversized groups
/// start separately and every cut before the last fragment ends a piece.
#[no_mangle]
pub extern "C" fn section_join(kind: u32, used: u32, width: u32) -> u32 {
    let gap = if kind == PARAGRAPH { 2 } else { 1 };
    if used == 0 || used + gap + width > BUDGET {
        0
    } else {
        gap
    }
}
#[test]
fn budget_cut() {
    let scan = |s: &str, on| cut(&s.encode_utf16().collect::<Vec<_>>(), on);
    assert_eq!(scan("abc.\nA!", true), 5 | (1 << 16));
    assert_eq!(scan("abc.\na!", true), 6 | (1 << 16));
    assert_eq!(scan("abc。太長", true), 4);
    assert_eq!(scan("abc。太長", false), 5);
    assert_eq!(scan("abc🌱", false), 3);
    assert_eq!(scan("abc xx", false), 3);
}

// Fence runs can cross feed boundaries. Emit only potential headings outside
// fences. The bridge extracts the title from the original line (including the
// exact ECMAScript dot/whitespace and non-greedy capture semantics).
#[derive(Default)]
struct Outline {
    row: u32,
    start: u32,
    offset: u32,
    fence: u16,
    width: u32,
    first: u16,
    run: u32,
    gap: bool,
    suffix: bool,
    spaces: bool,
    out: Vec<u32>,
}
impl Outline {
    fn feed(&mut self, text: &[u16], last: bool) {
        self.out.clear();
        for &c in text {
            if c == 10 {
                self.end();
            } else if self.first == 0 {
                if space(c) {
                    self.spaces |= c != 32;
                } else if c == 35
                    && !self.spaces
                    && self.offset - self.start <= 3
                    && self.fence == 0
                {
                    self.out.extend([self.start, self.row + 1]);
                    self.first = 1;
                } else {
                    self.first = if matches!(c, 96 | 126) { c } else { 1 };
                    self.run = 1;
                }
            } else if !self.gap && self.first == c {
                self.run += 1;
            } else {
                self.gap = true;
                self.suffix |= !space(c);
            }
            self.offset += 1;
        }
        if last {
            self.end();
        }
    }
    fn end(&mut self) {
        if matches!(self.first, 96 | 126) && self.run >= 3 {
            if self.fence == 0 {
                self.fence = self.first;
                self.width = self.run;
            } else if self.first == self.fence && self.run >= self.width && !self.suffix {
                self.fence = 0;
            }
        }
        self.start = self.offset + 1;
        self.row += 1;
        self.first = 0;
        self.run = 0;
        self.gap = false;
        self.suffix = false;
        self.spaces = false;
    }
}
thread_local! { static OUTLINE:RefCell<Outline>=RefCell::new(Outline::default()); }
#[no_mangle]
pub extern "C" fn outline_feed(first: bool, last: bool) -> usize {
    OUTLINE.with_borrow_mut(|r| {
        if first {
            *r = Outline {
                out: std::mem::take(&mut r.out),
                ..Outline::default()
            }
        }
        TEXT.with_borrow_mut(|v| {
            r.feed(v, last);
            v.fill(0)
        });
        r.out.len()
    })
}
#[no_mangle]
pub extern "C" fn outline_spans() -> *const u32 {
    OUTLINE.with_borrow(|r| r.out.as_ptr())
}

#[test]
fn heading_candidates() {
    let s =
        "   # ok\n    # no\n\t# no\n~~~~js\n# no\n~~~\n# no\n~~~~ x\n# no\n\u{feff}~~~~~\r\n# yes";
    let input: Vec<_> = s.encode_utf16().collect();
    for n in 1..=input.len() {
        let mut r = Outline::default();
        let mut out = Vec::new();
        for part in input.chunks(n) {
            r.feed(part, false);
            out.extend_from_slice(&r.out);
        }
        assert_eq!(out, [0, 1, input.len() as u32 - 5, 11]);
    }
}
