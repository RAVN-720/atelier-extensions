//! UTF-16 keeps host offsets exact, including split surrogate pairs. This
//! synchronous, import-free Wasm module never receives environment values.
use std::cell::UnsafeCell;
mod admission;
mod circuit;
mod recovery;
const SIZE: usize = 8192;
thread_local! {static DATA: UnsafeCell<[u16; SIZE]> = const { UnsafeCell::new([0; SIZE]) };}
#[no_mangle]
pub extern "C" fn buffer() -> *mut u16 {
    DATA.with(|cell| cell.get().cast())
}
fn input<T>(len: usize, read: impl FnOnce(&[u16]) -> T) -> T {
    // No callbacks into the host, and exactly one caller per instance.
    DATA.with(|cell| unsafe { read(&(&*cell.get())[..len]) })
}
fn whitespace(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
fn label(c: u16) -> bool {
    matches!(c,45|46|48..=57|95|97..=122)
}
#[no_mangle]
pub extern "C" fn valid(kind: u32, len: usize) -> bool {
    input(len, |s| match kind {
        0 => {
            s.iter().any(|&c| !whitespace(c))
                && s.iter().all(|&c| !matches!(c,0..=8|11..=12|14..=31))
        }
        1 => (1..=160).contains(&len) && s.iter().all(|&c| label(c) || matches!(c, 58 | 65..=90)),
        2 => len == 40 && s.iter().all(|&c| matches!(c,48..=57|97..=102)),
        3 => {
            len >= 14
                && s[..11].iter().copied().eq("github.com/".encode_utf16())
                && s[11..].split(|&c| c == 47).count() == 2
                && s[11..]
                    .split(|&c| c == 47)
                    .all(|part| !part.is_empty() && part.iter().copied().all(label))
        }
        _ => false,
    })
}
const PREFIX: &str = "\n\n![驗證截圖](";
#[no_mangle]
pub extern "C" fn prefix() -> usize {
    DATA.with(|cell| unsafe {
        let array = &mut *cell.get();
        for (i, x) in PREFIX.encode_utf16().enumerate() {
            array[i] = x
        }
        PREFIX.encode_utf16().count()
    })
}
#[no_mangle]
pub extern "C" fn marker(len: usize) -> i32 {
    input(len, |s| {
        s.windows(PREFIX.encode_utf16().count())
            .position(|part| part[0] == 10 && part.iter().copied().eq(PREFIX.encode_utf16()))
            .map_or(-1, |n| n as i32)
    })
}
#[no_mangle]
pub extern "C" fn tracker(len: usize) -> bool {
    DATA.with(|cell| unsafe {
        let chars = &mut (&mut *cell.get())[..len];
        for x in chars {
            *x = match *x {
                45 => 95,
                97..=122 => *x - 32,
                0..=127 => *x,
                _ => return false,
            }
        }
        true
    })
}
// Negative values are valid before 1970. Below the earliest supported date
// reserve two sentinels for malformed and normalized-but-nonexistent dates.
const INVALID: i64 = -70_000_000_000_000;
const NORMALIZED: i64 = INVALID - 1;
fn number(s: &[u16]) -> Option<i64> {
    s.iter().try_fold(0, |acc, &c| {
        if (48..=57).contains(&c) {
            Some(acc * 10 + i64::from(c - 48))
        } else {
            None
        }
    })
}
fn utc(s: &[u16]) -> Option<i64> {
    if !matches!(s.len(), 20 | 22..=24)
        || s[4] != 45
        || s[7] != 45
        || s[10] != 84
        || s[13] != 58
        || s[16] != 58
        || s.last() != Some(&90)
    {
        return None;
    }
    let ms = if s.len() == 20 {
        0
    } else {
        if s[19] != 46 {
            return None;
        }
        number(&s[20..s.len() - 1])? * 10i64.pow((24 - s.len()) as u32)
    };
    let y = number(&s[..4])?;
    let m = number(&s[5..7])?;
    let d = number(&s[8..10])?;
    let hour = number(&s[11..13])?;
    let minute = number(&s[14..16])?;
    let sec = number(&s[17..19])?;
    if !(1..=12).contains(&m)
        || !(1..=31).contains(&d)
        || hour > 24
        || minute > 59
        || sec > 59
        || (hour == 24 && (minute + sec + ms) > 0)
    {
        return None;
    }
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let months = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if hour == 24 || d > months[m as usize - 1] {
        return Some(NORMALIZED);
    }
    // Count Gregorian days beginning at 0000-01-01 (a leap year).
    let days = y * 365 + (y + 3) / 4 - (y + 99) / 100
        + (y + 399) / 400
        + months[..m as usize - 1].iter().sum::<i64>()
        + d
        - 1
        - 719528;
    Some((((days * 24 + hour) * 60 + minute) * 60 + sec) * 1000 + ms)
}
#[no_mangle]
pub extern "C" fn timestamp(len: usize) -> f64 {
    input(len, |s| utc(s).unwrap_or(INVALID) as f64)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn load(s: &str) -> usize {
        let v: Vec<_> = s.encode_utf16().collect();
        unsafe { buffer().copy_from_nonoverlapping(v.as_ptr(), v.len()) };
        v.len()
    }
    #[test]
    fn times() {
        for (v, result) in [
            ("1970-01-01T00:00:00Z", 0),
            ("0000-01-01T00:00:00Z", -62167219200000),
            ("9999-12-31T23:59:59.999Z", 253402300799999),
            ("2000-02-29T00:00:00.1Z", 951782400100),
            ("1900-02-29T00:00:00Z", NORMALIZED),
            ("2001-05-01T24:00:00Z", NORMALIZED),
            ("2001-05-01T24:00:00.01Z", INVALID),
            ("2001-05-01T24:00:00.0000Z", INVALID),
        ] {
            assert_eq!(timestamp(load(v)), result as f64)
        }
    }
    #[test]
    fn validation() {
        for (k, v, ok) in [
            (0, "\u{a0}\u{feff}", false),
            (0, "交付\t", true),
            (0, "x\u{b}", false),
            (1, "J:v1.0", true),
            (1, "a/", false),
            (2, "0123456789abcdef0123456789abcdef12345678", true),
            (3, "github.com/a/b", true),
            (3, "github.com/a/b/c", false),
            (3, "github.com/A/b", false),
        ] {
            assert_eq!(valid(k, load(v)), ok)
        }
    }
    #[test]
    fn markdown() {
        let n = prefix();
        assert_eq!(marker(n), 0);
        assert_eq!(marker(load("🧪\n\n![驗證截圖](x)")), 2);
        assert_eq!(marker(load("\n![驗證截圖](x)")), -1)
    }
    #[test]
    fn provider() {
        assert!(tracker(load("a-01")));
        assert_eq!(input(4, String::from_utf16_lossy), "A_01");
        assert!(!tracker(load("ä")))
    }
}
