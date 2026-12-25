//! UTF-16 edit coordinates share the reader's sentence and whitespace rules.
//! Point edits use the host's string directly. Whole-document matching scans
//! the two texts without materializing either collection of sentences.
use super::{ws, Reader, Text};

fn sentences(t: Text, mut visit: impl FnMut(usize, usize)) {
    Reader {
        t,
        mode: 0,
        open: None,
        emit: |_, a, b, _| visit(a, b),
    }
    .scan();
}

fn rebase(before: Text, after: Text, start: usize, end: usize) -> Option<(usize, usize)> {
    let words = before.get(start..end)?;
    let mut ordinal = 0;
    sentences(before, |a, b| {
        if a < start && &before[a..b] == words {
            ordinal += 1
        }
    });
    let mut result = None;
    sentences(after, |a, b| {
        if result.is_none() && &after[a..b] == words {
            if ordinal == 0 {
                result = Some((a, b))
            } else {
                ordinal -= 1
            }
        }
    });
    result
}

fn bullet(unit: &impl Fn(usize) -> u16, mut i: usize) -> bool {
    match unit(i) {
        45 | 42 | 43 => {}
        48..=57 => {
            while matches!(unit(i), 48..=57) {
                i += 1;
            }
            if !matches!(unit(i), 46 | 41) {
                return false;
            }
        }
        _ => return false,
    }
    let next = unit(i + 1);
    ws(next) && next != 10
}

fn horizontal(u: u16) -> bool {
    u != 10 && ws(u)
}

fn removal(
    unit: impl Fn(usize) -> u16,
    len: usize,
    mut start: usize,
    mut end: usize,
    line: usize,
    prose: bool,
) -> (usize, usize) {
    if !prose {
        while end < len && unit(end) != 10 {
            end += 1;
        }
        return if end < len {
            (line, end + 1)
        } else {
            (line.saturating_sub(1), len)
        };
    }
    while end < len && horizontal(unit(end)) {
        end += 1;
    }
    if end + 1 < len
        && unit(end) == 10
        && !ws(unit(end + 1))
        && (start == 0 || unit(start - 1) == 10)
        && !bullet(&unit, end + 1)
    {
        return (start, end + 1);
    }
    if end < len && unit(end) != 10 {
        return (start, end);
    }
    while start > 0 && horizontal(unit(start - 1)) {
        start -= 1;
    }
    if start == 0 || unit(start - 1) == 10 {
        if end < len && unit(end) == 10 {
            return (start, end + 1);
        }
        return (start.saturating_sub(1), end);
    }
    (start, end)
}

fn stripped(unit: impl Fn(usize) -> u16, start: usize, mut end: usize) -> usize {
    while end > start + 1
        && matches!(
            unit(end - 1),
            0x3002 | 0xff0e | 46 | 33 | 63 | 0xff01 | 0xff1f | 0xff1b | 59 | 0xff1a | 58 | 0x2026
        )
    {
        end -= 1;
    }
    end
}

#[cfg(target_arch = "wasm32")]
mod bridge {
    use super::*;
    use crate::{emit, INPUT};
    extern "C" {
        fn code_unit(i: usize) -> u16;
        fn edit_start(i: usize) -> usize;
        fn edit_end(i: usize) -> usize;
        fn deletion(i: usize) -> bool;
        fn adjust(i: usize, start: usize);
    }
    fn unit(i: usize) -> u16 {
        unsafe { code_unit(i) }
    }

    #[no_mangle]
    pub extern "C" fn point(len: usize, start: usize, end: usize, line: usize, mode: usize) {
        let (a, b) = if mode == 2 {
            (start, stripped(unit, start, end))
        } else {
            removal(unit, len, start, end, line, mode == 0)
        };
        unsafe {
            emit(0, a, b, 0);
        }
    }

    #[no_mangle]
    pub extern "C" fn match_sentence(split: usize, start: usize, end: usize) {
        INPUT.with(|cell| {
            let t = cell.borrow();
            let (before, after) = t.split_at(split);
            if let Some((a, b)) = rebase(before, after, start, end) {
                unsafe {
                    emit(0, a, b, 0);
                }
            }
        });
    }
    #[no_mangle]
    pub extern "C" fn first_sentence() {
        INPUT.with(|cell| {
            let mut first = true;
            sentences(&cell.borrow(), |a, b| {
                if first {
                    first = false;
                    unsafe {
                        emit(0, a, b, 0);
                    }
                }
            });
        });
    }

    // Host sorting is stable and preserves arbitrary metadata on each edit.
    // Only edits whose coordinates change need a new object.
    #[no_mangle]
    pub extern "C" fn order(count: usize) {
        let (mut at, mut head) = (0, 0);
        unsafe {
            for i in 0..count {
                let start = edit_start(i);
                let end = edit_end(i);
                let remove = deletion(i);
                if !remove || start > at {
                    head = i;
                }
                if remove && start < at {
                    adjust(i, end.min(at));
                    if head < i {
                        let mut left = edit_start(head);
                        let floor = if head > 0 { edit_end(head - 1) } else { 0 };
                        while left > floor && horizontal(unit(left - 1)) {
                            left -= 1;
                        }
                        adjust(head, left);
                    }
                }
                at = at.max(end);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn units(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    #[test]
    fn occurrence_identity() {
        let a = units("Go. Go. Stop.");
        assert_eq!(rebase(&a, &units("Go. Stop. Go."), 4, 7), Some((10, 13)));
        assert_eq!(rebase(&a, &units("Go. Stop."), 4, 7), None);
    }
    #[test]
    fn point_edits() {
        let t = units("One. Two.  \n- Three");
        let unit = |i| t.get(i).copied().unwrap_or(0);
        assert_eq!(removal(unit, t.len(), 5, 9, 0, true), (4, 11));
        assert_eq!(
            removal(unit, t.len(), 14, t.len(), 12, false),
            (11, t.len())
        );
        assert_eq!(stripped(unit, 5, 9), 8);
        let t = units(" A.\n2) Next.");
        assert_eq!(
            removal(|i| t.get(i).copied().unwrap_or(0), t.len(), 1, 3, 0, true),
            (0, 4)
        );
    }
}
