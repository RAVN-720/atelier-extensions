//! Scan the exact UTF-16 code units used by the editor. Emit only the requested
//! projection to avoid allocating sentence arrays for hidden text or headings.
mod edits;
use std::cell::RefCell;
type Text<'a> = &'a [u16];
fn ws(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
fn trim_start(t: Text, mut a: usize, b: usize) -> usize {
    while a < b && ws(t[a]) {
        a += 1;
    }
    a
}
fn trim_end(t: Text, a: usize, mut b: usize) -> usize {
    while b > a && ws(t[b - 1]) {
        b -= 1;
    }
    b
}
fn prefix(t: Text, s: &[u8]) -> bool {
    t.len() >= s.len() && s.iter().enumerate().all(|(i, &c)| t[i] == c as u16)
}
fn front(t: Text) -> Option<(usize, usize)> {
    if !prefix(t, b"---\n") {
        return None;
    }
    for i in 4..t.len() {
        if t[i] == 10 && prefix(&t[i + 1..], b"---") && (t.len() == i + 4 || t[i + 4] == 10) {
            return Some((i, (i + 5).min(t.len())));
        }
    }
    None
}
fn bullet(t: Text, a: usize, b: usize) -> Option<usize> {
    let mut k = a;
    if matches!(t[k], 45 | 42 | 43) {
        k += 1;
    } else {
        while k < b && matches!(t[k], 48..=57) {
            k += 1;
        }
        if k == a || k == b || !matches!(t[k], 46 | 41) {
            return None;
        }
        k += 1;
    }
    if k == b || !ws(t[k]) {
        None
    } else {
        Some(trim_start(t, k, b))
    }
}
const PROSE: usize = 0;
const BULLET: usize = 1;
const ROW: usize = 2;
const QUOTE: usize = 3;
const HEADING: usize = 4;
const HEADER: usize = 5;
const HIDDEN: usize = 6;
const FRONT: usize = 7;
const CODE: usize = 8;
const COMMENT: usize = 9;
struct Reader<'a, F: FnMut(usize, usize, usize, usize)> {
    t: Text<'a>,
    emit: F,
    mode: usize,
    open: Option<(usize, usize, usize, usize)>,
}
impl<F: FnMut(usize, usize, usize, usize)> Reader<'_, F> {
    fn push(&mut self, kind: usize, a: usize, b: usize, line: usize) {
        let a = trim_start(self.t, a, b);
        let b = trim_end(self.t, a, b);
        if b > a {
            (self.emit)(kind, a, b, line)
        }
    }
    fn flush(&mut self) {
        let Some((kind, mut a, b, line)) = self.open.take() else {
            return;
        };
        let t = self.t;
        if kind == PROSE {
            let mut i = a;
            while i < b {
                let ch = t[i];
                i += 1;
                if matches!(ch, 0x3002 | 0xff01 | 0xff1f | 0xff1b) {
                    self.push(PROSE, a, i, line);
                    a = i;
                } else if matches!(ch, 46 | 33 | 63) && i < b && ws(t[i]) {
                    let next = trim_start(t, i, b);
                    if next < b
                        && matches!(t[next],65..=90|48..=57|96|34|39|40|42|91|0x3400..=0x9fff)
                    {
                        self.push(PROSE, a, i, line);
                        a = next;
                    }
                    i = next;
                }
            }
        }
        self.push(kind, a, b, line)
    }
    fn scan(&mut self) {
        let t = self.t;
        let mut line = 0;
        if let Some((body, after)) = front(t) {
            if self.mode == 2 {
                let mut from = 4;
                for end in 4..=body {
                    if end == body || t[end] == 10 {
                        (self.emit)(HIDDEN, from, end, 0);
                        from = end + 1;
                    }
                }
            }
            if self.mode == 3 {
                (self.emit)(FRONT, 0, after, 0)
            }
            if self.mode == 4 {
                (self.emit)(FRONT, 4, body, after)
            }
            line = after;
        }
        if self.mode == 4 {
            return;
        }
        let mut fence = None;
        let mut table = false;
        while line <= t.len() {
            let start = line;
            let end = t[start..]
                .iter()
                .position(|&x| x == 10)
                .map_or(t.len(), |k| start + k);
            line = end + 1;
            let b = trim_end(t, start, end);
            let a = trim_start(t, start, b);
            let text = &t[a..b];
            if prefix(text, b"```") || prefix(text, b"~~~") {
                self.flush();
                if let Some(open) = fence.take() {
                    if self.mode == 3 {
                        (self.emit)(CODE, open, b, 0)
                    }
                } else {
                    fence = Some(start)
                }
                continue;
            }
            if fence.is_some() {
                if self.mode == 2 {
                    (self.emit)(HIDDEN, start, b, 0)
                }
                continue;
            }
            if a == b {
                self.flush();
                table = false;
                continue;
            }
            if t[a] == 35 || (t[a] == 64 && a + 1 < b && !ws(t[a + 1])) || prefix(text, b"<!--") {
                self.flush();
                if t[a] == 35 && self.mode == 1 {
                    let mut i = a;
                    while i < b && t[i] == 35 {
                        i += 1;
                    }
                    (self.emit)(HEADING, trim_start(t, i, b), b, start)
                }
                if prefix(text, b"<!--") {
                    if self.mode == 2 {
                        let last = if b - a >= 7 && prefix(&t[b - 3..], b"-->") {
                            b - 3
                        } else {
                            b
                        };
                        (self.emit)(HIDDEN, a + 4, last, 0)
                    }
                    if self.mode == 3 {
                        (self.emit)(COMMENT, start, b, 0)
                    }
                }
                continue;
            }
            if t[a] == 124 {
                self.flush();
                if b - a >= 3
                    && t[b - 1] == 124
                    && text.iter().all(|&x| ws(x) || matches!(x, 58 | 124 | 45))
                {
                    continue;
                }
                if !table {
                    table = true;
                    if self.mode == 1 {
                        (self.emit)(HEADER, a, b, start)
                    }
                } else if self.mode == 0 {
                    self.push(ROW, a, b, start)
                }
                continue;
            }
            if self.mode != 0 {
                continue;
            }
            if let Some(pos) = bullet(t, a, b) {
                self.flush();
                self.open = Some((BULLET, pos, b, start));
                continue;
            }
            if let Some((BULLET, _, ref mut stop, _)) = self.open {
                if a - start >= 2 {
                    *stop = b;
                    continue;
                }
                self.flush();
            }
            if t[a] == 62 {
                self.flush();
                let mut k = a;
                while k < b && t[k] == 62 {
                    k = trim_start(t, k + 1, b)
                }
                self.push(QUOTE, k, b, start);
                continue;
            }
            if let Some((_, _, ref mut stop, _)) = self.open {
                *stop = b
            } else {
                self.open = Some((PROSE, start, b, start))
            }
        }
        self.flush();
        if let Some(start) = fence {
            if self.mode == 3 {
                (self.emit)(CODE, start, t.len(), 0)
            }
        }
    }
}
fn language(t: Text) -> usize {
    let (mut kana, mut hangul, mut han, mut latin) = (0usize, 0usize, 0usize, 0usize);
    let (mut previous, mut simplified, mut traditional) = (false, false, false);
    for &c in t {
        let word = matches!(c,65..=90|97..=122);
        if word && !previous {
            latin += 1;
        }
        previous = word;
        match c {
            0x3040..=0x30ff => kana += 1,
            0xac00..=0xd7af => hangul += 1,
            0x3400..=0x9fff => {
                han += 1;
                match c {
                    20204 | 36825 | 35828 | 26102 | 24212 | 20026 | 23545 | 21457 | 29616
                    | 23454 | 35753 | 36807 | 36824 | 36827 | 21153 => simplified = true,
                    20497 | 36889 | 35498 | 26178 | 25033 | 28858 | 23565 | 30332 | 29694
                    | 23526 | 35731 | 36942 | 36996 | 36914 | 21209 => traditional = true,
                    _ => {}
                }
            }
            _ => {}
        }
    }
    if kana > 4 && kana * 4 > han {
        1
    } else if hangul > latin && hangul > han {
        2
    } else if han > 0 && han * 2 >= latin {
        if simplified && !traditional {
            3
        } else {
            4
        }
    } else if latin > 0 {
        5
    } else {
        0
    }
}
thread_local! {static INPUT:RefCell<Vec<u16>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u16 {
    INPUT.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}
#[cfg(target_arch = "wasm32")]
extern "C" {
    fn emit(kind: usize, start: usize, end: usize, line: usize);
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn scan(mode: usize) -> usize {
    INPUT.with(|cell| {
        let t = cell.borrow();
        if mode == 5 {
            return language(&t);
        }
        Reader {
            t: &t,
            mode,
            open: None,
            emit: |k, a, b, line| unsafe { emit(k, a, b, line) },
        }
        .scan();
        0
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn tokens(text: &str, mode: usize) -> Vec<String> {
        let mut result = vec![];
        let t: Vec<_> = text.encode_utf16().collect();
        Reader {
            t: &t,
            mode,
            open: None,
            emit: |_, a, b, _| result.push(String::from_utf16(&t[a..b]).unwrap()),
        }
        .scan();
        result
    }
    #[test]
    fn boundaries() {
        assert_eq!(
            tokens("🌕 A. Next！中文；一\n\n- line\n  more\n> quote", 0),
            ["🌕 A.", "Next！", "中文；", "一", "line\n  more", "quote"]
        )
    }
    #[test]
    fn projection() {
        let text =
            "---\na\n---\n# Heading\n| field |\n|:-|\n| r |\n~~~\n hidden \n~~~\n<!--keep-->";
        assert_eq!(tokens(text, 0), ["| r |"]);
        assert_eq!(tokens(text, 1), ["Heading", "| field |"]);
        assert_eq!(tokens(text, 2), ["a", " hidden", "keep"]);
        assert_eq!(tokens(text, 4), ["a"]);
    }
    #[test]
    fn languages() {
        for (text, id) in [
            ("Hello", 5),
            ("讓這", 4),
            ("让这", 3),
            ("한국어", 2),
            ("ありがとうございます", 1),
            ("!", 0),
        ] {
            assert_eq!(language(&text.encode_utf16().collect::<Vec<_>>()), id);
        }
    }
}
