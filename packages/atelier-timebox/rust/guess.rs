//! Composer policy. The host tokenizer supplies ECMAScript match offsets in
//! priority order. Capture pairs, title bounds and all spans use UTF-16.
use super::report::{duration, normalized, number};
type Text<'a> = &'a [u16];
const WIDTH: usize = 15; // pattern, full span, six captures
const PRIORITY: usize = 10;
#[derive(Clone, Copy)]
struct Span {
    start: usize,
    end: usize,
    kind: usize,
}

fn one(c: u16, chars: &str) -> bool {
    chars.encode_utf16().any(|v| v == c)
}
fn pair(t: Text, i: usize) -> bool {
    (0xd800..=0xdbff).contains(&t[i]) && matches!(t.get(i + 1), Some(0xdc00..=0xdfff))
}
// The original masks enumerate code points but look up UTF-16 offsets.
// Keep this distinction even for a non-BMP symbol before a clock.
fn estimate(t: Text, spans: &[Option<Span>]) -> f64 {
    let mut masked = Vec::with_capacity(t.len());
    let mut i = 0;
    let mut j = 0;
    while i < t.len() {
        let end = i + 1 + pair(t, i) as usize;
        if spans[j].is_some() {
            masked.push(32)
        } else {
            masked.extend_from_slice(&t[i..end])
        }
        i = end;
        j += 1;
    }
    let n = duration(&normalized(&masked));
    if (5.0..=600.0).contains(&n) {
        n
    } else {
        0.
    }
}
fn title(t: Text, spans: &[Option<Span>]) -> (usize, usize) {
    let edge = |i: usize| one(t[i], " :：、。!！?？~～-—");
    let mut start = 0;
    for end in 0..=t.len() {
        if end < t.len() && !one(t[end], "，,;；。!！?？\n") {
            continue;
        }
        let (mut i, mut j) = (start, start);
        while i < end && (spans[j].is_some() || edge(i)) {
            i += 1 + pair(t, i) as usize;
            j += 1;
        }
        if i < end {
            let (mut a, mut b) = (start, end);
            while a < b {
                let before = (a, b);
                while a < b && edge(a) {
                    a += 1
                }
                while a < b && edge(b - 1) {
                    b -= 1
                }
                if let Some(s) = spans.get(a).copied().flatten() {
                    if s.kind < PRIORITY && s.end <= b {
                        a = s.end
                    }
                }
                if b > 0 {
                    if let Some(s) = spans[b - 1] {
                        if s.kind < PRIORITY && s.start >= a {
                            b = s.start
                        }
                    }
                }
                if before == (a, b) {
                    break;
                }
            }
            if a >= b {
                (a, b) = (start, end)
            }
            while a < b && t[a] == 32 {
                a += 1
            }
            while a < b && t[b - 1] == 32 {
                b -= 1
            }
            if a < b {
                return (a, b.min(a + 120));
            }
        }
        start = end + 1;
    }
    (0, 0)
}
fn clock(t: Text, start: usize, groups: &[Text; 6]) -> Option<f64> {
    let [period, hour, colon, half, minutes, short] = *groups;
    if period.is_empty() && !matches!(hour.first(), Some(48..=57)) && start > 0 {
        let prev = t[start - 1];
        if (0x4e00..=0x9fff).contains(&prev) && !one(prev, "在於從到約") {
            return None;
        }
    }
    let mut h = number(hour)?;
    let m = if !half.is_empty() {
        30.
    } else if let Some(raw) = [colon, minutes, short].into_iter().find(|s| !s.is_empty()) {
        number(raw)?
    } else {
        0.
    };
    if h > 23. || m > 59. {
        return None;
    }
    let pm = |p: &str| period.iter().copied().eq(p.encode_utf16());
    if ((pm("下午") || pm("晚上") || pm("傍晚")) && h < 12.)
        || (pm("中午") && h < 6.)
        || (period.is_empty() && (1.0..=7.).contains(&h))
    {
        h += 12.
    }
    Some(h * 60. + m)
}

pub fn guess(data: &[f64]) -> Option<Vec<f64>> {
    let n = *data.first()? as usize;
    let t: Vec<_> = data.get(3..3 + n)?.iter().map(|&c| c as u16).collect();
    let mut spans = vec![None; n];
    let mut freq = 0;
    let mut every = 1.;
    let mut day = 0.;
    let mut weekdays = 0i32;
    let mut due = 0;
    let mut deadline = 0.;
    let mut fixed = -1.;
    let mut minutes = None;
    let mut priority = 0;
    let rows = data.get(3 + n..)?;
    if rows.len() % WIDTH != 0 {
        return None;
    }
    for row in rows.chunks_exact(WIDTH) {
        let kind = row[0] as usize;
        let start = row[1] as usize;
        let end = row[2] as usize;
        if kind >= 9 && minutes.is_none() {
            minutes = Some(estimate(&t, &spans))
        }
        if start >= end || spans.get(start..end)?.iter().any(Option::is_some) {
            continue;
        }
        let mut g: [Text; 6] = [&[]; 6];
        for (dest, range) in g.iter_mut().zip(row[3..].chunks_exact(2)) {
            *dest = t.get(range[0] as usize..range[1] as usize)?;
        }
        match kind {
            0..=3 => {
                if freq != 0 {
                    continue;
                }
                let interval = if g[0].is_empty() {
                    1.
                } else {
                    number(g[0]).unwrap_or_default()
                };
                if !(1.0..=99.).contains(&interval) {
                    continue;
                }
                freq = match kind {
                    0 => {
                        let d = if g[1].is_empty() {
                            data[1]
                        } else {
                            number(g[1]).unwrap_or_default()
                        };
                        if !(1.0..=31.).contains(&d) {
                            continue;
                        }
                        day = d;
                        1
                    }
                    1 => {
                        for &ch in g[1] {
                            if let Some(i) = "日一二三四五六天".encode_utf16().position(|v| v == ch)
                            {
                                weekdays |= 1 << (i % 7)
                            }
                        }
                        if weekdays == 0 {
                            if data[2] == 0. {
                                continue;
                            }
                            weekdays = -1;
                        }
                        2
                    }
                    2 => {
                        weekdays = 62;
                        2
                    }
                    _ => 3,
                };
                every = interval;
            }
            4 => {
                if due == 0 {
                    due = 1;
                    deadline = 720.
                }
            }
            5 | 8 => {
                if kind == 8 && fixed >= 0. {
                    continue;
                }
                let Some(minute) = clock(&t, start, &g) else {
                    continue;
                };
                if kind == 8 {
                    fixed = minute
                } else if due == 0 {
                    due = 1;
                    deadline = minute
                }
            }
            6 | 7 => {
                if due == 0 {
                    due = kind - 4
                }
            }
            9 => {
                if minutes == Some(0.) {
                    continue;
                }
            }
            10 | 11 => {
                if priority == 0 {
                    priority = kind - 9
                }
            }
            _ => return None,
        }
        spans[start..end].fill(Some(Span { start, end, kind }))
    }
    let minutes = minutes.unwrap_or_else(|| estimate(&t, &spans));
    let (a, b) = title(&t, &spans);
    Some(vec![
        a as f64,
        b as f64,
        minutes,
        priority as f64,
        due as f64,
        deadline,
        fixed,
        freq as f64,
        every,
        day,
        weekdays as f64,
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    fn minute(s: &str, start: usize, p: &str, h: &str) -> Option<f64> {
        clock(
            &s.encode_utf16().collect::<Vec<_>>(),
            start,
            &[
                &p.encode_utf16().collect::<Vec<_>>(),
                &h.encode_utf16().collect::<Vec<_>>(),
                &[],
                &[],
                &[],
                &[],
            ],
        )
    }
    #[test]
    fn unmarked_hours_and_context() {
        assert_eq!(minute("快一點", 1, "", "一"), None);
        assert_eq!(minute("從三點", 1, "", "三"), Some(900.));
        assert_eq!(minute("八點", 0, "", "八"), Some(480.));
        assert_eq!(minute("下午九點", 0, "下午", "九"), Some(1260.));
        assert_eq!(minute("上午九點", 0, "上午", "九"), Some(540.));
    }
    #[test]
    fn trims_duration_but_keeps_priority() {
        let t: Vec<_> = "急件寫作 30 分".encode_utf16().collect();
        let mut spans = vec![None; t.len()];
        spans[0..2].fill(Some(Span {
            start: 0,
            end: 2,
            kind: 11,
        }));
        assert_eq!(estimate(&t, &spans), 30.);
        spans[5..].fill(Some(Span {
            start: 5,
            end: t.len(),
            kind: 9,
        }));
        assert_eq!(title(&t, &spans), (0, 4));
    }
}
