//! Parse on UTF-16 boundaries. The host resolves wall-clock instants using
//! its current time zone and only materializes the selected document fields.
use super::RefCell;
type Text<'a> = &'a [u16];
fn ws(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
fn dot(c: u16) -> bool {
    !matches!(c, 10 | 13 | 0x2028 | 0x2029)
}
fn skip(t: Text, mut i: usize) -> usize {
    while i < t.len() && ws(t[i]) {
        i += 1;
    }
    i
}
fn trim(t: Text) -> (usize, usize) {
    let a = skip(t, 0);
    let mut b = t.len();
    while b > a && ws(t[b - 1]) {
        b -= 1;
    }
    (a, b)
}
fn starts(t: Text, s: &str) -> bool {
    s.encode_utf16()
        .enumerate()
        .all(|(i, x)| t.get(i) == Some(&x))
}
fn contains(t: Text, s: &str) -> bool {
    t.iter()
        .enumerate()
        .any(|(i, &c)| c == 60 && starts(&t[i..], s))
}
fn number(t: Text, i: &mut usize, n: usize) -> Option<usize> {
    let mut value = 0;
    for _ in 0..n {
        let d = *t.get(*i)?;
        if !(48..=57).contains(&d) {
            return None;
        }
        value = value * 10 + (d - 48) as usize;
        *i += 1;
    }
    Some(value)
}
fn heading(t: Text) -> Option<([usize; 5], usize)> {
    if !matches!(t,[35,35,c,..] if ws(*c)) {
        return None;
    }
    let mut i = skip(t, 2);
    let year = number(t, &mut i, 4)?;
    if *t.get(i)? != 45 {
        return None;
    }
    i += 1;
    let month = number(t, &mut i, 2)?;
    if *t.get(i)? != 45 {
        return None;
    }
    i += 1;
    let day = number(t, &mut i, 2)?;
    if !matches!(t.get(i), Some(32 | 84)) {
        return None;
    }
    i += 1;
    let mut hour = number(t, &mut i, 1)?;
    if *t.get(i)? != 58 {
        hour = hour * 10 + number(t, &mut i, 1)?;
    }
    if *t.get(i)? != 58 {
        return None;
    }
    i += 1;
    let minute = number(t, &mut i, 2)?;
    if matches!(t.get(i), Some(48..=57 | 65..=90 | 95 | 97..=122))
        || !t[i..].iter().copied().all(dot)
    {
        return None;
    }
    let marker = [
        "<!-- matter:start -->",
        "<!-- matter:fallback -->",
        "<!-- matter:close-asked -->",
        "<!-- matter:closed -->",
        "<!-- matter:reopened -->",
    ]
    .iter()
    .position(|s| contains(&t[i..], s))
    .map_or(0, |k| k + 1);
    Some(([year, month, day, hour, minute], marker))
}
fn legacy(line: Text, name: Text) -> usize {
    if starts(line, "Atelier：這次監看沒有排下次檢查") {
        return 2;
    }
    let closed = |at| starts(&line[skip(line, at)..], "確認結案");
    if (starts(line, "使用者") && closed(3))
        || (!name.is_empty() && line.starts_with(name) && closed(name.len()))
    {
        return 4;
    }
    if starts(line, "重新追蹤：") {
        return 5;
    }
    0
}
type Emit<'a> = &'a mut dyn FnMut([usize; 7]);
#[derive(Default)]
struct Log {
    active: bool,
    first: bool,
}

impl Log {
    fn lines(&mut self, t: Text, name: Text, emit: Emit) {
        let mut offset = 0;
        for raw in t.split(|&c| c == 10) {
            let (a, b) = trim(raw);
            let line = &raw[a..b];
            if let Some(([y, m, d, h, min], marker)) = heading(line) {
                emit([0, y, m, d, h, min, marker]);
                self.active = true;
                self.first = marker == 0;
            } else if matches!(line,[35,c,..]|[35,35,c,..] if ws(*c)) {
                self.active = false;
            } else if self.active && !line.is_empty() {
                let bullet = matches!(line,[45|42|43,c,..] if ws(*c));
                let start = if bullet { skip(line, 1) } else { 0 };
                emit([
                    1,
                    offset + a + start,
                    offset + b,
                    if self.first {
                        legacy(&line[start..], name)
                    } else {
                        0
                    },
                    0,
                    0,
                    0,
                ]);
                self.first = false;
            }
            offset += raw.len() + 1;
        }
    }
}

// Inspect line offsets in place. The host owns the UTF-16 string, even for
// a multi-megabyte file with a single ignored line.
struct Document<R, L> {
    read: R,
    newline: L,
}
impl<R: Fn(usize) -> u16, L: Fn(usize) -> usize> Document<R, L> {
    fn starts(&self, start: usize, end: usize, prefix: &[u8]) -> bool {
        end - start >= prefix.len()
            && prefix
                .iter()
                .enumerate()
                .all(|(i, c)| (self.read)(start + i) == *c as u16)
    }
    fn skip(&self, mut at: usize, end: usize) -> usize {
        while at < end && ws((self.read)(at)) {
            at += 1;
        }
        at
    }
    fn section(&self, start: usize, end: usize) -> Option<usize> {
        if end - start < 3 || !self.starts(start, end, b"##") || !ws((self.read)(start + 2)) {
            return None;
        }
        let a = self.skip(start + 2, end);
        if a == end {
            return (end - start >= 4).then_some(3);
        }
        let mut b = end;
        while b > a && ws((self.read)(b - 1)) {
            b -= 1;
        }
        if !(a..b).all(|i| dot((self.read)(i))) {
            return None;
        }
        let same = |s: &[u8]| {
            b - a == s.len()
                && s.iter().enumerate().all(|(i, c)| {
                    let u = (self.read)(a + i);
                    u < 128 && (u as u8).eq_ignore_ascii_case(c)
                })
        };
        Some(if same(b"what this is") {
            0
        } else if same(b"done condition") {
            1
        } else if same(b"identifiers") {
            2
        } else {
            3
        })
    }
    fn line(&self, start: usize, limit: usize) -> (usize, usize) {
        let lf = (self.newline)(start).min(limit);
        let end = if lf > start && lf < limit && (self.read)(lf - 1) == 13 {
            lf - 1
        } else {
            lf
        };
        (end, (lf + 1).min(limit))
    }
    fn parse(&self, size: usize, emit: Emit) {
        let mut spans = [(0, 0); 3];
        let mut active = 3;
        let mut start = 0;
        let mut template = false;
        // The original generator indents its headings by two spaces.
        // Only accept this layout in a document with its identifying preamble.
        let suffix = b"matters.md in the Atelier repo).";
        let matter = self.starts(0, size, b"# Matter: ");
        while start < size {
            let (end, next) = self.line(start, size);
            if matter
                && self.starts(start, end, b"  Atelier matter `")
                && end - start >= suffix.len()
                && self.starts(end - suffix.len(), end, suffix)
            {
                template = true;
            }
            let title = if template && self.starts(start, end, b"  ##") {
                start + 2
            } else {
                start
            };
            if let Some(id) = self.section(title, end) {
                active = id;
                if id < 3 {
                    spans[id] = (next, next);
                }
            } else if end - start >= 2 && (self.read)(start) == 35 && ws((self.read)(start + 1)) {
                active = 3;
            } else if active < 3 {
                spans[active].1 = end;
            }
            start = next;
        }
        for (id, &(a, b)) in spans[..2].iter().enumerate() {
            emit([id + 2, a, b, 0, 0, 0, 0]);
        }
        let (mut start, limit) = spans[2];
        while start < limit {
            let (end, next) = self.line(start, limit);
            let i = self.skip(start, end);
            if end - i >= 2 && matches!((self.read)(i), 45 | 42) && ws((self.read)(i + 1)) {
                let left = self.skip(i + 1, end);
                if (left..end).all(|j| dot((self.read)(j))) {
                    if let Some(p) = (left..end)
                        .find(|&j| self.starts(j, end, b": "))
                        .filter(|&p| p > left)
                    {
                        emit([4, left, p, p + 2, end, 0, 0]);
                    }
                }
            }
            start = next;
        }
    }
}

#[cfg(test)]
fn agents(t: Text, emit: Emit) {
    Document {
        read: |i: usize| t[i],
        newline: |i: usize| {
            t[i..]
                .iter()
                .position(|&c| c == 10)
                .map_or(t.len(), |n| n + i)
        },
    }
    .parse(t.len(), emit);
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn brief(size: usize) {
    Document {
        read: |i| unsafe { unit(i) as u16 },
        newline: |i| unsafe { newline(i) },
    }
    .parse(size, &mut |[k, a, b, c, d, e, f]| unsafe {
        field(k, a, b, c, d, e, f)
    });
}

#[cfg(target_arch = "wasm32")]
thread_local! { static LOG:RefCell<Log>=RefCell::new(Log::default()); }
thread_local! {static SOURCE:RefCell<Vec<u16>>=const{RefCell::new(vec![])};}
#[no_mangle]
pub extern "C" fn reserve(size: usize) -> *mut u16 {
    SOURCE.with_borrow_mut(|buf| {
        buf.resize(size, 0);
        buf.as_mut_ptr()
    })
}
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn unit(index: usize) -> u32;
    fn newline(start: usize) -> usize;
    fn field(kind: usize, a: usize, b: usize, c: usize, d: usize, e: usize, f: usize);
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn parse(size: usize) {
    SOURCE.with_borrow(|buf| {
        let (t, name) = buf.split_at(size);
        let mut emit = |[k, a, b, c, d, e, f]: [usize; 7]| unsafe { field(k, a, b, c, d, e, f) };
        LOG.with_borrow_mut(|log| log.lines(t, name, &mut emit))
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_line_and_end_survive_chunk_boundaries() {
        let mut parser = Log::default();
        let name = "Ada".encode_utf16().collect::<Vec<_>>();
        let mut rows = vec![];
        for part in [
            "## 2026-01-01T8:05\r\n",
            "\n",
            "- Ada 確認結案\n",
            "- Ada 確認結案\n# End\n",
            "ignored",
        ] {
            parser.lines(
                &part.encode_utf16().collect::<Vec<_>>(),
                &name,
                &mut |row| rows.push(row),
            );
        }
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1][3], 4);
        assert_eq!(rows[2][3], 0);
    }

    #[test]
    fn log_boundaries() {
        let t: Vec<_> = "## 2026-01-01T8:05\r\n- Ada 確認結案\n# End\nignored"
            .encode_utf16()
            .collect();
        let mut out = vec![];
        Log::default().lines(&t, &"Ada".encode_utf16().collect::<Vec<_>>(), &mut |row| {
            out.push(row)
        });
        assert_eq!(out[0], [0, 2026, 1, 1, 8, 5, 0]);
        assert_eq!(out[1][3], 4);
        assert_eq!(out.len(), 2);
    }
    #[test]
    fn sections() {
        let t: Vec<_> = "## Identifiers\n- Old: A\n## identifiers\r\n* New: B"
            .encode_utf16()
            .collect();
        let mut out = vec![];
        agents(&t, &mut |row| out.push(row));
        assert_eq!(out.len(), 3);
        assert_eq!(String::from_utf16(&t[out[2][1]..out[2][2]]).unwrap(), "New");
    }
}

// Inspect only the bounded log tail. A cut through a surrogate pair must
// behave exactly like slicing the last 8192 UTF-16 code units in the view.
fn recent_line(text: &[u16]) -> std::ops::Range<usize> {
    let offset = text.len().saturating_sub(8192);
    let tail = &text[offset..];
    let (_, end) = trim(tail);
    let line = tail[..end].rsplit(|c| *c == 10).next().unwrap_or_default();
    let end = offset + end;
    end - line.len() + skip(line, 0)..end
}

#[no_mangle]
pub extern "C" fn last_line() -> usize {
    SOURCE.with_borrow_mut(|buf| {
        let line = recent_line(buf);
        let count = line.len();
        buf.copy_within(line, 0);
        count
    })
}

#[test]
fn tail_edges() {
    let mut units: Vec<_> = "old\n\u{feff}new label\r\n\u{3000}\n"
        .encode_utf16()
        .collect();
    assert_eq!(
        String::from_utf16(&units[recent_line(&units)]).unwrap(),
        "new label"
    );
    units.extend("🚀".encode_utf16());
    units.extend(std::iter::repeat_n(120, 8191));
    assert_eq!(units[recent_line(&units)][0], 0xde80);
    assert!(recent_line(&[32, 13, 10]).is_empty());
    assert!(recent_line(&[]).is_empty());
}

// Host normalization uses the installed Unicode tables. Generate the ASCII
// path component in-place, preserving the old 48-character cut and trim.
fn slug(buf: &mut [u16]) -> usize {
    let mut count = 0;
    let mut separator = false;
    for i in 0..buf.len() {
        let unit = buf[i];
        if !(48..=57).contains(&unit) && !(97..=122).contains(&unit) {
            separator = count != 0;
            continue;
        }
        if count + usize::from(separator) >= 48 {
            break;
        }
        if separator {
            buf[count] = 45;
            count += 1;
            separator = false;
        }
        buf[count] = unit;
        count += 1;
    }
    count
}

#[no_mangle]
pub extern "C" fn matter_slug() -> usize {
    SOURCE.with_borrow_mut(|buf| slug(buf))
}

#[test]
fn ascii_directory_components() {
    for (text, expected) in [
        (" --- a -- bc...4/5 ", "a-bc-4-5"),
        ("😀試", ""),
        (
            "12345678901234567890123456789012345678901234567 9",
            "12345678901234567890123456789012345678901234567",
        ),
        (
            "1234567890123456789012345678901234567890123456 89",
            "1234567890123456789012345678901234567890123456-8",
        ),
    ] {
        let mut data: Vec<u16> = text.encode_utf16().collect();
        let count = slug(&mut data);
        assert_eq!(String::from_utf16(&data[..count]).unwrap(), expected);
    }
}
