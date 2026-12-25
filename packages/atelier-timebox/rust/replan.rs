//! Replan on a single copy of the occupied intervals. Times are local
//! minutes. The host supplies the current block and keeps all user text.
use super::{earliest, fits, insert, order, Interval};

#[derive(Clone, Copy, PartialEq)]
#[repr(u8)]
enum Action {
    Keep,
    Extend,
    Delay,
    Later,
    Defer,
    Close,
    LaterPart,
    Add,
    DeferFocus,
    DropBreak,
    Shift,
    ShiftFragment,
    DeferFragment,
    DeferAdd,
}
use Action::*;

#[derive(Clone, Copy)]
struct Block {
    slot: Interval,
    kind: u8,
    settled: bool,
    group: usize,
    part: f64,
    action: Action,
    gap: (f64, f64),
    defer: f64,
    rank: usize,
}
impl Block {
    fn read(row: &[f64]) -> Self {
        let kind = row[0] as u8;
        Self {
            slot: Interval {
                start: row[1],
                end: row[2],
                work: matches!(kind, 1 | 2),
                rest: row[6] != 0.,
            },
            kind,
            settled: row[3] != 0.,
            group: row[4] as usize,
            part: row[5],
            action: Keep,
            gap: (-1., -1.),
            defer: 0.,
            rank: 0,
        }
    }
    fn frozen(self, i: usize, now: f64, current: usize, active_start: f64) -> bool {
        self.settled
            || self.kind == 0
            || (self.slot.start < now && i != current && self.slot.start < active_start)
    }
    fn minutes(self) -> f64 {
        self.slot.end - self.slot.start
    }
}

pub(super) fn gap(slots: &[Interval], start: f64, end: f64) -> (f64, f64) {
    let from = slots
        .iter()
        .filter(|s| s.start <= start)
        .fold(-1_f64, |a, s| a.max(s.end));
    let to = slots
        .iter()
        .filter(|s| s.start >= from)
        .fold(end, |a, s| a.min(s.start));
    (from, to)
}

pub fn replan(input: &[f64]) -> Option<Vec<f64>> {
    // Index arguments are one based, with zero for no active/selected block.
    let (header, data) = input.split_at_checked(7)?;
    let [event, now, buffer, end, minutes, active, target] = *header.first_chunk::<7>()?;
    if data.len() % 7 != 0 {
        return None;
    }
    let mut rows: Vec<_> = data.chunks_exact(7).map(Block::read).collect();
    let current = (active as usize).wrapping_sub(1);
    let active = rows.get(current).copied();
    let active_start = active.map_or(f64::INFINITY, |b| b.slot.start);
    let end = end.max(now);
    let mut anchor = usize::MAX;
    let mut deferred = 0;
    match event as u8 {
        1 | 3 => {
            let i = (target as usize).wrapping_sub(1);
            let Some(t) = rows.get(i).copied().filter(|b| b.slot.work && !b.settled) else {
                return Some(vec![1.]);
            };
            if event == 1. {
                rows[i].slot.end = (if t.slot.start < now {
                    now.max(t.slot.end)
                } else {
                    t.slot.end
                }) + minutes;
                rows[i].action = Extend;
                anchor = i;
            } else {
                let mut later = 0.;
                if t.group != 0 {
                    for b in &mut rows {
                        if b.group == t.group && b.part > t.part && !b.settled {
                            b.action = LaterPart;
                            later = later + b.slot.end - b.slot.start;
                        }
                    }
                }
                if t.slot.start >= now {
                    rows[i].action = Defer;
                } else {
                    rows[i].slot.end = now;
                    rows[i].action = Close;
                    anchor = i;
                }
                if t.kind == 1 {
                    deferred += 1;
                    rows[i].rank = deferred;
                    rows[i].defer =
                        (((t.slot.end - now.max(t.slot.start) + later) / 5.).round() * 5.).max(5.);
                }
            }
        }
        2 if active.is_some() => {
            let b = &mut rows[current];
            b.slot.end = (if b.slot.start < now {
                now.max(b.slot.end)
            } else {
                b.slot.end
            }) + minutes;
            b.action = Delay;
            anchor = current;
        }
        2 => {
            let next = rows
                .iter()
                .enumerate()
                .filter(|(i, b)| b.slot.work && !b.frozen(*i, now, current, active_start))
                .min_by(|(_, a), (_, b)| a.slot.start.total_cmp(&b.slot.start));
            let Some((i, _)) = next else {
                return Some(vec![2.]);
            };
            rows[i].slot.start += minutes;
            rows[i].slot.end += minutes;
            rows[i].action = Later;
            anchor = i;
        }
        4 => {
            let mut slots: Vec<_> = rows
                .iter()
                .enumerate()
                .filter(|(i, b)| {
                    b.frozen(*i, now, current, active_start) || *i == current || b.kind == 3
                })
                .map(|(_, b)| b.slot)
                .collect();
            order(&mut slots, buffer);
            let lower = active.map_or(now, |b| now.max(b.slot.end));
            let start = earliest(&slots, true, minutes, buffer, lower, end);
            let at = start.unwrap_or(lower);
            let mut b = Block::read(&[1., at, at + minutes, 0., 0., f64::NAN, 0.]);
            if start.is_some() {
                anchor = rows.len();
                b.action = Add;
            } else {
                deferred += 1;
                b.rank = deferred;
                b.defer = minutes;
                b.action = DeferAdd;
            }
            rows.push(b);
        }
        _ => return None,
    }
    let mut slots = Vec::new();
    let mut movable = Vec::new();
    for (i, b) in rows.iter().enumerate() {
        if matches!(b.action, Defer | LaterPart | DeferAdd) {
            continue;
        }
        if b.frozen(i, now, current, active_start) || i == anchor || i == current {
            slots.push(b.slot);
        } else {
            movable.push(i);
        }
    }
    order(&mut slots, buffer);
    // Stable start order within each pass. Fragments yield to focus work.
    movable.sort_by(|&i, &j| {
        let (a, b) = (&rows[i], &rows[j]);
        (a.kind == 2)
            .cmp(&(b.kind == 2))
            .then_with(|| a.slot.start.total_cmp(&b.slot.start))
    });
    let mut ends = vec![now; rows.len() + 1];
    if let Some(b) = rows.get(anchor).filter(|b| b.group != 0) {
        *ends.get_mut(b.group)? = b.slot.end;
    }
    for i in movable {
        let b = &mut rows[i];
        let s = b.slot;
        let minutes = b.minutes();
        let fragment = b.kind == 2;
        let lo = if fragment {
            now
        } else {
            now.max(*ends.get(b.group)?)
        };
        if !fits(&slots, s.work, s.start, s.end, buffer, lo, end) {
            if fragment {
                b.gap = gap(&slots, s.start, end);
            }
            let lower = if fragment { now } else { lo.max(s.start) };
            let Some(start) = earliest(&slots, s.work, minutes, buffer, lower, end) else {
                b.action = match b.kind {
                    1 => DeferFocus,
                    2 => DeferFragment,
                    _ => DropBreak,
                };
                if s.work {
                    deferred += 1;
                    b.rank = deferred;
                    b.defer = minutes;
                }
                continue;
            };
            b.slot.start = start;
            b.slot.end = start + minutes;
            if start != s.start {
                b.action = if fragment { ShiftFragment } else { Shift };
            }
        }
        if !fragment && b.group != 0 {
            *ends.get_mut(b.group)? = b.slot.end;
        }
        insert(&mut slots, b.slot, buffer);
    }
    let mut out = Vec::with_capacity(2 + rows.len() * 7);
    out.extend([
        0.,
        if anchor == usize::MAX {
            -1.
        } else {
            anchor as f64
        },
    ]);
    for b in rows {
        out.extend([
            b.slot.start,
            b.slot.end,
            b.action as u8 as f64,
            b.gap.0,
            b.gap.1,
            b.rank as f64,
            b.defer,
        ]);
    }
    Some(out)
}

#[test]
fn delay_and_fixed_meeting() {
    let input = [
        2.,
        0.,
        5.,
        200.,
        10.,
        0.,
        0.,
        1.,
        5.,
        20.,
        0.,
        1.,
        1.,
        0.,
        0.,
        30.,
        50.,
        0.,
        0.,
        f64::NAN,
        0.,
        1.,
        22.,
        42.,
        0.,
        1.,
        2.,
        0.,
    ];
    let out = replan(&input).unwrap();
    assert_eq!(&out[..5], &[0., 0., 15., 30., Later as u8 as f64]);
    assert_eq!(&out[9..11], &[30., 50.]);
    assert_eq!(&out[16..18], &[55., 75.]);
}

#[test]
fn stop_combines_unfinished_parts() {
    let input = [
        3., 12., 5., 90., 0., 1., 1., 1., 5., 20., 0., 1., 1., 0., 1., 25., 45., 0., 1., 2., 0.,
    ];
    let out = replan(&input).unwrap();
    assert_eq!(out[3], 12.);
    assert_eq!(out[8], 30.);
    assert_eq!(out[11], LaterPart as u8 as f64);
}
