//! Whole-snapshot s2tw conversion against compact sorted UTF-16 tables.
//! Each record is (pool offset, key length, replacement length, segment flag).
use std::cell::RefCell;
type Text<'a> = &'a [u16];
static DATA: &[u8] = include_bytes!(env!("LEXICON"));
fn int(at: usize) -> usize {
    u32::from_le_bytes(DATA[at..at + 4].try_into().unwrap()) as usize
}
fn unit(at: usize) -> u16 {
    u16::from_le_bytes([DATA[at], DATA[at + 1]])
}
#[derive(Clone, Copy)]
struct Table {
    start: usize,
    count: usize,
    pool: usize,
}
fn tables() -> [Table; 3] {
    let mut at = 0;
    let mut groups = std::array::from_fn(|_| {
        let count = int(at);
        let start = at + 4;
        at = start + count * 12;
        Table {
            start,
            count,
            pool: 0,
        }
    });
    for group in &mut groups {
        group.pool = at;
    }
    groups
}
#[derive(Clone, Copy)]
struct Entry {
    key: usize,
    bytes: usize,
}
impl Entry {
    fn append(self, out: &mut Vec<u16>) {
        let len = unit(self.key + 6) as usize;
        let start = self.bytes + 2 * unit(self.key + 4) as usize;
        out.extend((0..len).map(|n| unit(start + 2 * n)))
    }
    fn letter(self, i: usize) -> Option<u16> {
        (i < (unit(self.key + 4) as usize)).then(|| unit(self.bytes + i * 2))
    }
}
impl Table {
    fn entry(self, n: usize) -> Entry {
        let key = self.start + 12 * n;
        Entry {
            key,
            bytes: self.pool + int(key),
        }
    }
    // Narrow the lexical interval one code unit at a time. Exact keys
    // precede all longer alternatives, so the last complete match wins.
    fn lookup(self, text: Text, segment: bool) -> Option<(usize, Entry)> {
        let (mut from, mut to, mut best) = (0, self.count, None);
        for (i, &c) in text.iter().enumerate() {
            let mut lo = from;
            let mut hi = to;
            while lo < hi {
                let m = (lo + hi) / 2;
                if self.entry(m).letter(i) < Some(c) {
                    lo = m + 1
                } else {
                    hi = m
                }
            }
            from = lo;
            hi = to;
            while lo < hi {
                let m = (lo + hi) / 2;
                if self.entry(m).letter(i) <= Some(c) {
                    lo = m + 1
                } else {
                    hi = m
                }
            }
            to = lo;
            if from == to {
                break;
            }
            let item = self.entry(from);
            if unit(item.key + 4) as usize == i + 1 {
                if !segment || int(item.key + 8) != 0 {
                    best = Some((i + 1, item));
                }
                from += 1;
                if from == to {
                    break;
                }
            }
        }
        best
    }
    fn convert(self, text: Text, out: &mut Vec<u16>) {
        let ends = sequence_ends(text);
        let mut i = 0;
        while i < text.len() {
            if let Some((len, entry)) = self.lookup(&text[i..], false) {
                entry.append(out);
                i += len;
            } else {
                let next = skip(text, i, &ends);
                out.extend_from_slice(&text[i..next]);
                i = next;
            }
        }
    }
}
fn skip(text: Text, i: usize, ends: &[usize]) -> usize {
    if !ends.is_empty() {
        return ends[i];
    }
    if matches!(text[i], 0xd800..=0xdbff) && matches!(text.get(i + 1), Some(0xdc00..=0xdfff)) {
        i + 2
    } else {
        i + 1
    }
}
// An unmatched ideographic description sequence passes through as one unit.
// Resolve nested descriptions backwards without recursion on malformed input.
fn sequence_ends(text: Text) -> Vec<usize> {
    if !text.iter().any(|&c| matches!(c, 0x2ff0..=0x2fff)) {
        return vec![];
    }
    let mut ends = vec![0; text.len()];
    for i in (0..text.len()).rev() {
        let arity = match text[i] {
            0x2ff2..=0x2ff3 => 3,
            0x2ff0..=0x2fff => 2,
            _ => 0,
        };
        let mut next = skip(text, i, &[]);
        for _ in 0..arity {
            if next == text.len() {
                next = i + 1;
                break;
            }
            next = ends[next];
        }
        ends[i] = next;
    }
    ends
}
fn normalize(input: Text, out: &mut Vec<u16>) {
    let [normal, common, taiwan] = tables();
    let mut text = Vec::with_capacity(input.len());
    normal.convert(input, &mut text);
    let ends = sequence_ends(&text);
    let mut tmp = vec![];
    let mut segment = |s: Text, matched: Option<Entry>| {
        if s.is_empty() {
            return;
        }
        tmp.clear();
        // The segmentation dictionary is a subset of the first pass.
        // A boundary already has the longest possible match in its segment.
        if let Some(entry) = matched {
            entry.append(&mut tmp);
        } else {
            common.convert(s, &mut tmp);
        }
        taiwan.convert(&tmp, out);
    };
    let (mut run, mut i) = (0, 0);
    while i < text.len() {
        if let Some((n, entry)) = common.lookup(&text[i..], true) {
            segment(&text[run..i], None);
            segment(&text[i..i + n], Some(entry));
            i += n;
            run = i;
        } else {
            i = skip(&text, i, &ends)
        }
    }
    segment(&text[run..], None);
}
thread_local! {static INPUT:RefCell<Vec<u16>>=const{RefCell::new(vec![])};static OUTPUT:RefCell<Vec<u16>>=const{RefCell::new(vec![])};}
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u16 {
    INPUT.with(|x| {
        let mut buf = x.borrow_mut();
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn convert() -> *const u16 {
    INPUT.with(|text| {
        OUTPUT.with(|x| {
            let mut out = x.borrow_mut();
            out.clear();
            normalize(&text.borrow(), &mut out);
            out.as_ptr()
        })
    })
}
#[no_mangle]
pub extern "C" fn length() -> usize {
    OUTPUT.with(|x| x.borrow().len())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn check(s: &str) -> String {
        let mut out = Vec::new();
        normalize(&s.encode_utf16().collect::<Vec<_>>(), &mut out);
        String::from_utf16(&out).unwrap()
    }
    #[test]
    fn phrases() {
        assert_eq!(check("发展 头发 🌕"), "發展 頭髮 🌕");
        assert_eq!(check("软件和鼠标"), "軟件和鼠標");
    }
    #[test]
    fn ids() {
        assert_eq!(check("⿰⿱发门车 后台"), "⿰⿱发门车 後臺");
        assert_eq!(check("⿰门"), "⿰門");
    }
    #[test]
    fn invalid() {
        let mut out = Vec::new();
        normalize(&[0xdc00, 0xd800], &mut out);
        assert_eq!(out, [0xdc00, 0xd800]);
    }
}
