//! Scan the text and then the screenshot in bounded UTF-16 chunks. All
//! offsets are JavaScript string offsets, including split surrogate pairs.
const LIMIT: u32 = 20;
const WIDTH: u32 = 500;
const DAY_LIMIT: u32 = 90;

#[derive(PartialEq, Debug)]
enum Choice {
    Day(u32),
    Date(u32),
    Title(u32, u32),
    Fallback,
}
#[derive(Default)]
struct Scan {
    offset: u32,
    line: u32,
    first: Option<u32>,
    end: u32,
    dashes: u32,
    matches: u16,
    typed: bool,
    titles: u32,
}
fn space(c: u16) -> bool {
    matches!(c,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
impl Scan {
    fn line_end(&mut self, image: bool, emit: &mut impl FnMut(Choice)) {
        if let Some(start) = self.first.take() {
            if !image || (!self.typed && self.titles < LIMIT && self.dashes != 3) {
                emit(Choice::Title(start, self.end.min(start + WIDTH)));
                self.titles += 1;
                self.typed = !image;
            }
        }
        self.dashes = 0;
        self.line = self.offset;
    }
    fn feed(&mut self, units: &[u16], image: bool, last: bool, mut emit: impl FnMut(Choice)) {
        for &unit in units {
            let position = self.offset;
            self.offset += 1;
            // Bit i marks a partial date ending at pattern position i.
            // Dash positions 4 and 7 distinguish YYYY-MM-DD. Clear all
            // partial matches on success, like a non-overlapping scan.
            const DASH: u16 = (1 << 4) | (1 << 7);
            let mask = match unit {
                48..=57 => 0x3ff ^ DASH,
                45 => DASH,
                _ => 0,
            };
            self.matches = ((self.matches << 1) | 1) & mask;
            if self.matches & (1 << 9) != 0 {
                emit(Choice::Date(self.offset - 10));
                self.matches = 0;
            }
            if image && (self.typed || self.titles == LIMIT) {
                continue;
            }
            if image && unit == 10 {
                self.line_end(true, &mut emit);
                continue;
            }
            if position == self.line + self.dashes && self.dashes < 3 && unit == 45 {
                self.dashes += 1;
            }
            if !space(unit) {
                self.first.get_or_insert(position);
                self.end = self.offset;
            }
        }
        if last {
            self.line_end(image, &mut emit);
            self.offset = 0;
            self.line = 0;
            self.matches = 0;
            if image && !self.typed {
                emit(Choice::Fallback);
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    const UNITS: usize = 4096;
    thread_local! {
        static DATA:RefCell<[u16;UNITS]>=const{RefCell::new([0;UNITS])};
        static SCAN:RefCell<Scan>=RefCell::new(Scan::default());
    }
    extern "C" {
        fn title(start: u32, end: u32);
        fn date(start: u32);
        fn day(offset: u32);
        fn fallback();
    }
    fn emit(event: Choice) {
        // Callbacks are synchronous. Every request owns its Wasm instance.
        unsafe {
            match event {
                Choice::Title(a, b) => title(a, b),
                Choice::Date(at) => date(at),
                Choice::Day(n) => day(n),
                Choice::Fallback => fallback(),
            }
        }
    }
    #[no_mangle]
    pub extern "C" fn start() -> *mut u16 {
        days(emit);
        DATA.with_borrow_mut(|buf| buf.as_mut_ptr())
    }
    #[no_mangle]
    pub extern "C" fn capacity() -> usize {
        UNITS
    }
    #[no_mangle]
    pub extern "C" fn feed(n: usize, image: bool, last: bool) {
        DATA.with_borrow(|buf| SCAN.with_borrow_mut(|scan| scan.feed(&buf[..n], image, last, emit)))
    }
}
fn days(mut emit: impl FnMut(Choice)) {
    for offset in 0..=DAY_LIMIT {
        emit(Choice::Day(offset));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run(text: &str, image: &str) -> Vec<Choice> {
        let mut events = Vec::new();
        let mut scan = Scan::default();
        for (part, source) in [(false, text), (true, image)] {
            for unit in source.encode_utf16() {
                scan.feed(&[unit], part, false, |e| events.push(e));
            }
            scan.feed(&[], part, true, |e| events.push(e));
        }
        events
    }
    #[test]
    fn date_overlaps_and_source_boundaries() {
        assert_eq!(
            run("10001-12-320002-11-21", " 2024-01-03"),
            [
                Choice::Date(1),
                Choice::Date(11),
                Choice::Title(0, 21),
                Choice::Date(1)
            ]
        );
        let mut offsets = Vec::new();
        days(|e| offsets.push(e));
        assert_eq!((offsets.len(), offsets.pop()), (91, Some(Choice::Day(90))));
    }
    #[test]
    fn trim_without_altering_header_rule() {
        assert_eq!(
            run("\u{feff}", "--- test\n --- \n 😁\n"),
            [
                Choice::Title(10, 13),
                Choice::Title(16, 18),
                Choice::Fallback
            ]
        );
    }
    #[test]
    fn later_lines_still_supply_dates() {
        let result = run("", &("x\n".repeat(30) + "2099-01-01"));
        assert_eq!(&result[20..], [Choice::Date(60), Choice::Fallback]);
        assert_eq!(run(&"a".repeat(800), ""), [Choice::Title(0, 500)]);
    }
}
