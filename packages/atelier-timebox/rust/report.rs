//! Timebox reports and composer durations. Work directly on UTF-16 so even
//! a 120-unit title ending with a surrogate matches the host's string API.
use std::cell::RefCell;
type Text<'a> = &'a [u16];
fn ws(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
pub(super) fn normalized(t: Text) -> Vec<u16> {
    let mut out = Vec::with_capacity(t.len());
    let mut space = false;
    for &c in t {
        if ws(c) {
            space = !out.is_empty();
            continue;
        }
        if space {
            out.push(32);
            space = false;
        }
        out.push(match c {
            0xff10..=0xff19 | 0xff0e | 0xff1a => c - 0xfee0,
            _ => c,
        });
    }
    out
}
fn digit(c: u16) -> Option<u32> {
    Some(match char::from_u32(c as u32)? {
        '零' | '〇' => 0,
        '一' => 1,
        '二' | '兩' | '两' => 2,
        '三' => 3,
        '四' => 4,
        '五' => 5,
        '六' => 6,
        '七' => 7,
        '八' => 8,
        '九' => 9,
        _ => return None,
    })
}
const TEN: u16 = '十' as u16;
const HALF: u16 = '半' as u16;
const GE: u16 = '個' as u16;
pub(super) fn number(t: Text) -> Option<f64> {
    if matches!(t.first(), Some(48..=57)) {
        return String::from_utf16(t).ok()?.parse().ok();
    }
    let mut parts = t.split(|&c| c == TEN);
    let first = parts.next()?;
    let value = |p: Text, empty| match p {
        [] => Some(empty),
        [c] => digit(*c),
        _ => None,
    };
    if let Some(last) = parts.next() {
        return Some((value(first, 1)? * 10 + value(last, 0)?) as f64);
    }
    if first.len() == 1 {
        digit(first[0]).map(f64::from)
    } else {
        None
    }
}
fn prefix(t: Text, word: &str) -> bool {
    word.encode_utf16().enumerate().all(|(i, w)| {
        t.get(i).is_some_and(|&c| {
            c == w || (c < 128 && w < 128 && (c as u8).eq_ignore_ascii_case(&(w as u8)))
        })
    })
}
fn one_of(t: Text, words: &[&str]) -> Option<usize> {
    words
        .iter()
        .find(|w| prefix(t, w))
        .map(|w| w.encode_utf16().count())
}
fn spaces(t: Text, mut i: usize) -> usize {
    while t.get(i) == Some(&32) {
        i += 1;
    }
    i
}
fn take(t: Text, i: &mut usize, c: u16) -> bool {
    if t.get(*i) == Some(&c) {
        *i += 1;
        true
    } else {
        false
    }
}
fn hour(t: Text, mut i: usize) -> Option<(usize, bool)> {
    take(t, &mut i, GE);
    let half = take(t, &mut i, HALF);
    i = spaces(t, i);
    i += one_of(
        &t[i..],
        &["小時", "鐘頭", "hours", "hour", "hrs", "hr", "h"],
    )?;
    let tail = take(t, &mut i, HALF);
    Some((i, half || tail))
}
fn minute(t: Text, i: usize) -> Option<usize> {
    for word in ["分鐘", "分", "minutes", "minute", "mins", "min", "m"] {
        if prefix(&t[i..], word) {
            let end = i + word.encode_utf16().count();
            if !matches!(t.get(end), Some(65..=90 | 97..=122)) {
                return Some(end);
            }
        }
    }
    None
}
#[derive(Clone, Copy, PartialEq)]
enum Unit {
    Hour,
    Minute,
    Either,
}
fn replace_units(t: Text, unit: Unit, total: &mut f64) -> Vec<u16> {
    let mut out = Vec::with_capacity(t.len());
    let mut i = 0;
    while i < t.len() {
        let mut j = i;
        let mut advance = i + 1;
        if matches!(t[i], 48..=57) {
            while matches!(t.get(j), Some(48..=57)) {
                j += 1;
            }
            // Every suffix of this integer has the same following unit.
            advance = j;
            if t.get(j) == Some(&46) && matches!(t.get(j + 1), Some(48..=57)) {
                j += 1;
                while matches!(t.get(j), Some(48..=57)) {
                    j += 1;
                }
            }
        } else {
            while j < t.len() && j < i + 3 && (t[j] == TEN || digit(t[j]).is_some()) {
                j += 1;
            }
        }
        if j > i {
            let k = spaces(t, j);
            let matched = if unit != Unit::Minute {
                hour(t, k).map(|(end, half)| (end, 60., if half { 30. } else { 0. }))
            } else {
                None
            }
            .or_else(|| {
                if unit != Unit::Hour {
                    minute(t, k).map(|end| (end, 1., 0.))
                } else {
                    None
                }
            });
            if let Some((end, multiple, extra)) = matched {
                if let Some(n) = number(&t[i..j]) {
                    *total += (n * multiple).round() + extra;
                    out.push(32);
                } else if unit == Unit::Either {
                    out.push(32);
                } else {
                    out.extend_from_slice(&t[i..end]);
                }
                i = end;
                continue;
            }
        }
        out.extend_from_slice(&t[i..advance]);
        i = advance;
    }
    out
}
fn halves(t: Text, total: &mut f64) -> Vec<u16> {
    let mut out = Vec::with_capacity(t.len());
    let mut i = 0;
    while i < t.len() {
        if t[i] == HALF {
            let mut j = i + 1;
            take(t, &mut j, GE);
            if let Some(n) = one_of(&t[j..], &["小時", "鐘頭"]) {
                i = j + n;
                out.push(32);
                *total += 30.;
                continue;
            }
        }
        out.push(t[i]);
        i += 1;
    }
    out
}
pub(super) fn duration(t: Text) -> f64 {
    let mut total = 0.;
    let rest = replace_units(t, Unit::Hour, &mut total);
    let rest = halves(&rest, &mut total);
    replace_units(&rest, Unit::Minute, &mut total);
    total
}
fn title(t: Text) -> Vec<u16> {
    if let Some(i) = t.iter().position(|&x| x == 58) {
        let after = &t[spaces(t, i + 1)..];
        if !after.is_empty() {
            return after[..after.len().min(120)].to_vec();
        }
    }
    let mut ignored = 0.;
    let rest = replace_units(t, Unit::Either, &mut ignored);
    let rest = halves(&rest, &mut ignored);
    let mut out = vec![];
    let mut i = 0;
    while i < rest.len() {
        if let Some(n) = one_of(
            &rest[i..],
            &[
                "插入",
                "插進",
                "插",
                "臨時",
                "突然",
                "多了",
                "加個",
                "加",
                "一件事",
                "件事",
                "一件",
                "事情",
                "一個",
                "要",
                "有",
                "了",
                "，",
                ",",
                "。",
            ],
        ) {
            out.push(32);
            i += n;
        } else {
            out.push(rest[i]);
            i += 1;
        }
    }
    let mut clean = normalized(&out);
    clean.truncate(120);
    clean
}
fn includes(t: Text, words: &[&str]) -> bool {
    (0..t.len()).any(|i| one_of(&t[i..], words).is_some())
}
#[no_mangle]
pub extern "C" fn max_report() -> f64 {
    480.
}
fn report(t: Text) -> (i32, f64, Vec<u16>) {
    if includes(
        t,
        &[
            "做不完",
            "弄不完",
            "完成不了",
            "做不好",
            "來不及完",
            "來不及做完",
            "明天再",
            "明天繼續",
            "今天不做了",
            "先停",
        ],
    ) {
        return (1, 0., vec![]);
    }
    let minutes = duration(t);
    if minutes <= 0. || minutes > max_report() {
        return (0, 0., vec![]);
    }
    if includes(
        t,
        &["插", "臨時", "突然", "多一件", "多了一件", "加一件", "加個"],
    ) {
        return (2, minutes, title(t));
    }
    let kind = if includes(t, &["晚", "遲", "延後", "延遲", "拖", "慢"]) {
        3
    } else if includes(t, &["還要", "還需要", "還得", "再", "多", "延長", "加"]) {
        4
    } else {
        0
    };
    (kind, minutes, vec![])
}
#[derive(Default)]
struct Buffer {
    value: Vec<u16>,
    minutes: f64,
}
thread_local! {static BUF:RefCell<Buffer>=RefCell::new(Default::default());}
#[no_mangle]
pub extern "C" fn text_input(n: usize) -> *mut u16 {
    BUF.with_borrow_mut(|b| {
        b.value.resize(n, 0);
        b.value.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn text_length() -> usize {
    BUF.with_borrow(|b| b.value.len())
}
#[no_mangle]
pub extern "C" fn minutes() -> f64 {
    BUF.with_borrow(|b| b.minutes)
}
#[no_mangle]
pub extern "C" fn read_report(method: i32) -> f64 {
    if method == 4 {
        return BUF.with_borrow(|b| super::triage::stage_kind(&b.value) as f64);
    }
    BUF.with_borrow_mut(|b| {
        if method == 0 {
            return number(&b.value).unwrap_or(f64::NAN);
        }
        let clean = normalized(&b.value);
        if method == 1 {
            b.value = clean;
            return 0.;
        }
        if method == 2 {
            return duration(&clean);
        }
        let (action, minutes, title) = report(&clean);
        b.value = title;
        b.minutes = minutes;
        action as f64
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn parse(text: &str) -> (i32, f64, String) {
        let (kind, n, title) = report(&normalized(&text.encode_utf16().collect::<Vec<_>>()));
        (kind, n, String::from_utf16(&title).unwrap())
    }
    #[test]
    fn commands() {
        assert_eq!(parse("臨時要開會 ３０ 分"), (2, 30., "開會".into()));
        assert_eq!(parse("還需要一個半小時 二十分"), (4, 110., String::new()));
        assert_eq!(parse("晚 2.5hrs").1, 150.);
        assert_eq!(parse("先停 遲15min").0, 1);
        assert_eq!(parse("再 15months").0, 0);
        assert_eq!(parse("加個 30m：甲:乙").2, "甲:乙");
    }
}
