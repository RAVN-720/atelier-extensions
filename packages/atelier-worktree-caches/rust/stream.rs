//! Preserve the exact final nonblank line of child output. LF cannot split
//! a valid UTF-8 scalar. Leave malformed bytes in place for the Node decoder.
fn trim_end(mut line: &[u8]) -> &[u8] {
    loop {
        let n = match line {
            [.., 9..=13 | 32] => 1,
            [.., 0xc2, 0xa0] => 2,
            [.., 0xe1, 0x9a, 0x80]
            | [.., 0xe2, 0x80, 0x80..=0x8a | 0xa8 | 0xa9 | 0xaf]
            | [.., 0xe2, 0x81, 0x9f]
            | [.., 0xe3, 0x80, 0x80]
            | [.., 0xef, 0xbb, 0xbf] => 3,
            _ => return line,
        };
        line = &line[..line.len() - n];
    }
}

// [last nonblank line | unfinished line | next raw input]. Compact once
// per input chunk, even if it contains many thousands of diagnostics.
struct Reader {
    last: usize,
    used: usize,
    remaining: f64,
}

impl Reader {
    const fn new(limit: f64) -> Self {
        Self {
            last: 0,
            used: 0,
            remaining: limit,
        }
    }

    fn admit(&mut self, n: usize) -> bool {
        if self.remaining < n as f64 {
            self.remaining = -1.;
            return false;
        }
        self.remaining -= n as f64;
        true
    }

    fn consume(&mut self, buf: &mut [u8], finish: bool) {
        let cut = if finish {
            buf.len()
        } else if let Some(pos) = buf[self.used..].iter().rposition(|&b| b == b'\n') {
            self.used + pos + 1
        } else {
            self.used = buf.len();
            return;
        };
        let complete = trim_end(&buf[self.last..cut]);
        if !complete.is_empty() {
            let from = complete
                .iter()
                .rposition(|&b| b == b'\n')
                .map_or(0, |i| i + 1);
            let n = complete.len() - from;
            let start = self.last + from;
            buf.copy_within(start..start + n, 0);
            self.last = n;
        }
        buf.copy_within(cut.., self.last);
        self.used = self.last + buf.len() - cut;
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::Reader;
    use core::arch::wasm32::{memory_grow, memory_size};
    const PAGE: usize = 65536;
    static mut STATE: Reader = Reader::new(0.);
    static mut BASE: usize = 0;
    static mut END: usize = 0;

    // Each stream owns its instance. No allocator, shared memory or host
    // imports. Only the memory pages added after start belong to this reader.
    #[no_mangle]
    pub extern "C" fn start(limit: f64) -> usize {
        unsafe {
            BASE = memory_size::<0>() * PAGE;
            STATE = Reader::new(limit);
            END = 0;
            BASE
        }
    }

    #[no_mangle]
    pub extern "C" fn reserve(n: usize) -> usize {
        unsafe {
            let state = &mut *core::ptr::addr_of_mut!(STATE);
            if !state.admit(n) {
                return 0;
            }
            let Some(end) = state.used.checked_add(n) else {
                return 0;
            };
            let Some(len) = BASE.checked_add(end) else {
                return 0;
            };
            let pages = len.div_ceil(PAGE).saturating_sub(memory_size::<0>());
            if pages != 0 && memory_grow::<0>(pages) == usize::MAX {
                return 0;
            }
            END = end;
            BASE + state.used
        }
    }

    #[no_mangle]
    pub extern "C" fn consume(finish: bool) -> usize {
        unsafe {
            let state = &mut *core::ptr::addr_of_mut!(STATE);
            if END != 0 {
                let buf = core::slice::from_raw_parts_mut(BASE as *mut u8, END);
                state.consume(buf, finish);
                END = state.used;
            }
            state.last
        }
    }
}

#[test]
fn splits_and_limit() {
    let bytes = "a\n  字🙂\r\n  \u{feff}\n".as_bytes();
    for at in 0..=bytes.len() {
        let mut r = Reader::new(bytes.len() as f64);
        let mut buf = [0; 64];
        for part in [&bytes[..at], &bytes[at..]] {
            assert!(r.admit(part.len()));
            let end = r.used + part.len();
            buf[r.used..end].copy_from_slice(part);
            r.consume(&mut buf[..end], false);
        }
        r.consume(&mut buf[..r.used], true);
        assert_eq!(&buf[..r.last], "  字🙂".as_bytes());
        assert!(!r.admit(1));
        assert!(!r.admit(0));
    }
}
#[test]
fn malformed_and_spaces() {
    assert_eq!(trim_end(&[0xe2, 0x82, 32]), &[0xe2, 0x82]);
    assert_eq!(
        trim_end("\u{85}\u{1680}\u{202f}\u{3000}".as_bytes()),
        "\u{85}".as_bytes()
    );
}
