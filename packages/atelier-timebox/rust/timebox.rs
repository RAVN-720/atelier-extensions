//! Minute-based calendar math. Host retains the calendar, clock, ids and labels.
mod calendar;
mod schema;
mod procedures;
mod edit;
mod guess;
mod repeat;
mod replan;
mod report;
mod triage;
use std::cell::RefCell;

#[derive(Debug, Clone, Copy)]
struct Interval {
    start: f64,
    end: f64,
    work: bool,
    rest: bool,
}
impl Interval {
    fn new(start: f64, end: f64, work: bool) -> Self {
        Self {
            start,
            end,
            work,
            rest: false,
        }
    }
    fn decode(row: &[f64]) -> Self {
        Self {
            start: row[0],
            end: row[1],
            work: row[2] != 0.,
            rest: row[3] != 0.,
        }
    }
    fn next(&self, work: bool, buffer: f64) -> f64 {
        self.end + if work && !self.rest { buffer } else { 0. }
    }
    fn prior(&self, buffer: f64) -> f64 {
        self.start - if self.work { buffer } else { 0. }
    }
}

fn fits(
    slots: &[Interval],
    work: bool,
    start: f64,
    end: f64,
    buffer: f64,
    lo: f64,
    hi: f64,
) -> bool {
    start >= lo
        && end <= hi
        && end > start
        && slots
            .iter()
            .all(|slot| slot.next(work, buffer) <= start || slot.prior(buffer) >= end)
}

// Order by the start of the protected interval. A later focus block's
// leading buffer can begin before a meeting that precedes it.
fn order(slots: &mut [Interval], buffer: f64) {
    slots.sort_unstable_by(|a, b| a.prior(buffer).total_cmp(&b.prior(buffer)));
}
fn insert(slots: &mut Vec<Interval>, slot: Interval, buffer: f64) {
    let at = slots.partition_point(|s| s.prior(buffer) <= slot.prior(buffer));
    slots.insert(at, slot)
}
fn earliest(
    slots: &[Interval],
    work: bool,
    minutes: f64,
    buffer: f64,
    lo: f64,
    hi: f64,
) -> Option<f64> {
    if minutes <= 0. {
        return None;
    }
    let mut at = lo;
    for slot in slots {
        if at + minutes <= slot.prior(buffer) {
            break;
        }
        at = at.max(slot.next(work, buffer));
    }
    (at + minutes <= hi).then_some(at)
}
fn free_minutes(slots: &[Interval], buffer: f64, from: f64, end: f64) -> f64 {
    let mut out = 0.;
    let mut last = f64::NEG_INFINITY;
    for s in slots {
        let start = from.max(last + buffer);
        let stop = s.start.min(end);
        if s.end > from && stop > start {
            out = out + stop - start;
        }
        last = last.max(s.end)
    }
    let start = from.max(last + buffer);
    if end > start {
        out = out + end - start;
    }
    out
}

fn split(minutes: f64, limit: f64) -> Option<Vec<f64>> {
    if !minutes.is_finite() || limit < 5. {
        return None;
    }
    let total = (minutes / 5.).round().max(1.);
    let count = (total * 5. / limit).ceil().max(1.) as usize;
    if count > 100_000 {
        return None;
    }
    let base = (total / count as f64).floor();
    let remainder = (total - base * count as f64) as usize;
    Some(
        (0..count)
            .map(|i| 5. * (base + (i >= count - remainder) as u8 as f64))
            .collect(),
    )
}

// A fragment row is [estimate, waiting since, due]. Stable order is the
// original ledger order except morning carryovers precede ties after lunch.
fn pack<'a>(
    pending: &'a [usize],
    items: &[[f64; 3]],
    slots: &mut Vec<Interval>,
    out: &mut Vec<f64>,
    buffer: f64,
    lo: f64,
    hi: f64,
) -> &'a [usize] {
    let mut pos = 0;
    while pos < pending.len() {
        let first = items[pending[pos]];
        let Some(start) = earliest(slots, true, first[0], buffer, lo, hi) else {
            break;
        };
        let stop = slots
            .iter()
            .filter(|s| s.start > start)
            .map(|s| s.prior(buffer))
            .fold(hi, f64::min);
        let mut end = start;
        let begin = pos;
        while pos < pending.len() && end + items[pending[pos]][0] <= stop {
            end += items[pending[pos]][0];
            pos += 1;
        }
        if pos == begin {
            break;
        }
        insert(slots, Interval::new(start, end, true), buffer);
        out.extend([2., start, end, first[1], (pos - begin) as f64]);
        out.extend(pending[begin..pos].iter().map(|&i| i as f64))
    }
    &pending[pos..]
}

fn intervals(v: &[f64]) -> Option<Vec<Interval>> {
    if v.len() % 4 != 0 {
        return None;
    }
    Some(v.chunks_exact(4).map(Interval::decode).collect())
}
fn plan(input: &[f64]) -> Option<Vec<f64>> {
    let (h, data) = input.split_at_checked(9)?;
    let [lo, hi, buffer, lunch, lunch_end, morning, limit, kept, n] = *h.first_chunk::<9>()?;
    let (initial, data) = data.split_at_checked((kept as usize).checked_mul(4)?)?;
    let (raw, focus) = data.split_at_checked((n as usize).checked_mul(3)?)?;
    let mut slots = intervals(initial)?;
    order(&mut slots, buffer);
    let mut out = vec![0.];
    if let Some(start) = earliest(&slots, false, lunch_end - lunch, buffer, lunch, hi) {
        let end = start + (lunch_end - lunch);
        slots.push(Interval::new(start, end, false));
        out.extend([1., start, end]);
    }
    slots.sort_by(|a, b| a.start.total_cmp(&b.start));
    out[0] = free_minutes(&slots, buffer, lo, hi);
    order(&mut slots, buffer);
    let items: Vec<[f64; 3]> = raw.chunks_exact(3).map(|r| [r[0], r[1], r[2]]).collect();
    let mut am: Vec<_> = (0..items.len()).filter(|&i| items[i][2] == 1.).collect();
    am.sort_by(|&a, &b| items[a][1].total_cmp(&items[b][1]));
    let mut pm = pack(
        &am,
        &items,
        &mut slots,
        &mut out,
        buffer,
        lo,
        morning.min(hi),
    )
    .to_vec();
    pm.extend((0..items.len()).filter(|&i| items[i][2] == 2.));
    pm.sort_by(|&a, &b| items[a][1].total_cmp(&items[b][1]));
    let rest = pack(
        &pm,
        &items,
        &mut slots,
        &mut out,
        buffer,
        lo.max(lunch_end),
        hi,
    );
    for &i in pack(rest, &items, &mut slots, &mut out, buffer, lo, hi) {
        out.extend([3., i as f64]);
    }
    for (i, &estimate) in focus.iter().enumerate() {
        let parts = split(estimate, limit)?;
        let mut from = lo;
        for (j, &duration) in parts.iter().enumerate() {
            let key = [i as f64, (j + 1) as f64, parts.len() as f64];
            if let Some(start) = earliest(&slots, true, duration, buffer, from, hi) {
                from = start + duration;
                insert(&mut slots, Interval::new(start, from, true), buffer);
                out.push(4.);
                out.extend(key);
                out.extend([start, from]);
            } else {
                out.push(5.);
                out.extend(key);
                out.extend([duration, parts[j..].iter().sum()]);
                break;
            }
        }
    }
    Some(out)
}

// Each block is [start,end,kind,finished instant,closed,started,early].
// Active selection needs only the most recent started/finished block start.
fn now(input: &[f64]) -> Option<Vec<f64>> {
    let (h, data) = input.split_at_checked(3)?;
    if data.len() % 7 != 0 {
        return None;
    }
    let [at, finished_minute, work_end] = *h.first_chunk::<3>()?;
    let rows = || data.chunks_exact(7).enumerate();
    let open = |r: &[f64]| r[3].is_nan() && r[4] == 0.;
    let mut latest = f64::NEG_INFINITY;
    let mut finished = -1.;
    let mut progressed = f64::NEG_INFINITY;
    for (i, r) in rows() {
        if r[3] > latest {
            latest = r[3];
            finished = if r[2] == 1. && r[6] != 0. {
                i as f64
            } else {
                -1.
            }
        }
        if r[3].is_finite() || r[5] != 0. {
            progressed = progressed.max(r[0])
        }
    }
    let mut active = -1.;
    let mut start = f64::INFINITY;
    let mut overrun = f64::NEG_INFINITY;
    let mut until = f64::INFINITY;
    for (i, r) in rows().filter(|(_, r)| open(r)) {
        if r[2] == 1. && r[1] <= at && r[1] > progressed && r[1] > overrun {
            active = i as f64;
            overrun = r[1]
        } else if overrun.is_infinite() && r[0] <= at && at < r[1] && r[0] < start {
            active = i as f64;
            start = r[0]
        }
        if r[0] >= finished_minute {
            until = until.min(r[0])
        }
    }
    if until.is_infinite() {
        until = work_end
    }
    let next = rows()
        .filter(|(i, r)| open(r) && *i as f64 != active && r[0] >= at)
        .min_by(|a, b| a.1[0].total_cmp(&b.1[0]))
        .map_or(-1., |(i, _)| i as f64);
    let mut result = vec![
        active,
        next,
        finished,
        if at >= finished_minute && at < until {
            until
        } else {
            f64::NAN
        },
        0.,
        f64::NAN,
        f64::NAN,
    ];
    if active >= 0. {
        let r = &data[active as usize * 7..];
        let left = r[1] - at;
        result[5] = left.max(0.);
        if r[2] == 1. {
            result[4] = if left > 5. {
                1.
            } else if left > 0. {
                2.
            } else if left > -2. {
                3.
            } else {
                4.
            };
            if left <= 0. {
                result[6] = -left + 0.;
            }
        } else if r[2] == 2. {
            result[4] = 5.;
        }
    } else if finished >= 0. && result[3].is_finite() {
        result[4] = 6.;
    }
    Some(result)
}
fn run(method: u32, v: &[f64]) -> Option<Vec<f64>> {
    if method == 10 {
        return guess::guess(v);
    }
    if method == 9 {
        return edit::edit(v);
    }
    if method == 7 {
        return replan::replan(v);
    }
    if method == 6 {
        return triage::learned(v);
    }
    if method == 0 {
        return plan(v);
    }
    if method == 1 {
        return now(v);
    }
    if method == 2 {
        return split(*v.first()?, *v.get(1)?);
    }
    None
}

#[no_mangle]
pub extern "C" fn block_status(done: bool, current: bool, closed: bool, end: f64, now: f64) -> u32 {
    if done {
        0
    } else if current {
        1
    } else if closed || end <= now {
        2
    } else {
        3
    }
}

thread_local! {static BUFFER:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut f64 {
    BUFFER.with_borrow_mut(|v| {
        v.resize(n, 0.);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn evaluate(method: u32) -> usize {
    BUFFER.with_borrow_mut(|v| {
        *v = run(method, v).unwrap_or_default();
        v.len()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn midday_placement() {
        let mut slots = [
            Interval::new(840., 900., false),
            Interval::new(770., 820., false),
        ];
        assert!(!fits(&slots, true, 820., 840., 10., 0., 1440.));
        assert!(fits(&slots, true, 830., 840., 10., 0., 1440.));
        assert!(fits(&slots, false, 740., 770., 10., 0., 1440.));
        order(&mut slots, 10.);
        assert_eq!(earliest(&slots, true, 30., 10., 780., 1110.), Some(910.));
        assert_eq!(replan::gap(&slots, 790., 1110.), (820., 840.));
        assert_eq!(free_minutes(&slots, 10., 780., 930.), 30.);
    }
    #[test]
    fn finished_precedes_active_and_closed() {
        assert_eq!(block_status(true, true, true, 50., 50.), 0);
        assert_eq!(block_status(false, true, true, 50., 50.), 1);
        assert_eq!(block_status(false, false, true, 51., 50.), 2);
        assert_eq!(block_status(false, false, false, 50., 50.), 2);
        assert_eq!(block_status(false, false, false, 51., 50.), 3);
    }
    #[test]
    fn equal_splits() {
        assert_eq!(split(200., 90.).unwrap(), [65., 65., 70.]);
    }
    #[test]
    fn protected_leading_gap() {
        let mut slots = [
            Interval::new(30., 35., false),
            Interval::new(35., 40., true),
        ];
        order(&mut slots, 10.);
        assert_eq!(earliest(&slots, true, 30., 10., 0., 90.), Some(50.));
        assert!(!fits(&slots, true, 0., 30., 10., 0., 90.))
    }
    #[test]
    fn badge_waits_for_confirmation() {
        let mut rows = [
            50.,
            f64::NAN,
            100.,
            0.,
            40.,
            1.,
            f64::NAN,
            0.,
            0.,
            0.,
            40.,
            80.,
            1.,
            f64::NAN,
            0.,
            0.,
            0.,
        ];
        assert_eq!(now(&rows).unwrap()[4], 4.);
        rows[15] = 1.;
        assert_eq!(now(&rows).unwrap()[0], 1.);
    }
    #[test]
    fn lunch_moves_and_fragment_keeps_order() {
        let p = plan(&[
            0., 150., 0., 40., 60., 80., 90., 1., 2., 30., 55., 0., 0., 10., 20., 1., 10., 10., 1.,
        ])
        .unwrap();
        assert_eq!(p, [105., 1., 55., 75., 2., 0., 20., 10., 2., 1., 0.]);
    }
}
