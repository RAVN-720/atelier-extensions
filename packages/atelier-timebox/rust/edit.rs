//! Add/resize placement. All passes work with dense slot numbers; the host
//! keeps opaque IDs and localized text and only creates IDs for emitted slots.
use super::{fits, Interval};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
const MEETING: u8 = 0;
const FOCUS: u8 = 1;
const FRAGMENT: u8 = 2;
const BREAK: u8 = 3;
const FREE: u8 = 4;
const INF: f64 = f64::INFINITY;
const ABSENT: usize = usize::MAX;
const STEP: f64 = 5.;

#[derive(Clone, Copy)]
struct Block {
    kind: u8,
    start: f64,
    end: f64,
    fixed: bool,
    finished: bool,
    closed: bool,
    own: bool,
    rest: bool,
    group: usize,
    part: usize,
    priority: f64,
    due: f64,
    soft: f64,
    high: bool,
    waiting: f64,
    event: i32,
}
impl Block {
    fn read(r: &[f64]) -> Self {
        Self {
            kind: r[0] as u8,
            start: r[1],
            end: r[2],
            fixed: r[3] != 0.,
            finished: r[4] != 0.,
            closed: r[5] != 0.,
            own: r[6] != 0.,
            rest: r[7] != 0.,
            group: r[8] as usize,
            part: r[9] as usize,
            priority: r[10],
            due: r[11],
            soft: r[12],
            high: r[13] != 0.,
            waiting: r[14],
            event: r[15] as i32,
        }
    }
    fn extra(kind: u8, start: f64, end: f64) -> Self {
        let mut row = Self::read(&[0.; 16]);
        row.kind = kind;
        row.start = start;
        row.end = end;
        row.priority = 1.;
        row.due = INF;
        row
    }
    fn settled(&self) -> bool {
        self.closed || self.finished
    }
    fn work(&self) -> bool {
        matches!(self.kind, FOCUS | FRAGMENT)
    }
    fn gap(&self, buffer: f64) -> f64 {
        if self.work() {
            buffer
        } else {
            0.
        }
    }
}

struct Plan {
    now: f64,
    lower: f64,
    upper: f64,
    buffer: f64,
    pause: f64,
    after: f64,
    rest: f64,
    current: usize,
    overrun: Option<f64>,
    touched: usize,
    anchored: bool,
    originals: Vec<Block>,
    rows: Vec<Block>,
    base: Vec<usize>,
    queued: Vec<usize>,
    adjacent: BTreeSet<(usize, usize)>,
    arrival: usize,
    rests: Vec<usize>,
}
fn pair(i: usize, j: usize) -> (usize, usize) {
    (i.min(j), i.max(j))
}
fn compare(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}
impl Plan {
    fn frozen(&self, i: usize, b: &Block) -> bool {
        (self.anchored && i == self.touched)
            || b.settled()
            || b.kind == MEETING
            || b.fixed
            || i == self.current
            || (b.start < self.now && self.overrun.is_none_or(|start| b.start < start))
    }
    fn rank(&self, i: usize) -> [f64; 5] {
        let b = self.rows[i];
        [
            b.due,
            b.priority,
            b.soft,
            if i == self.touched {
                INF
            } else if b.kind == FRAGMENT {
                if b.waiting.is_nan() {
                    0.
                } else {
                    b.waiting
                }
            } else {
                0.
            },
            self.originals.get(i).map_or(INF, |r| r.start),
        ]
    }
    fn run(&self) -> Pass<'_> {
        let mut pass = Pass {
            plan: self,
            rows: self.rows.clone(),
            occupied: vec![],
            open: vec![false; self.rows.len()],
            slots: vec![],
            dropped: BTreeSet::new(),
            removed: vec![],
            late: false,
            overlaps: vec![],
        };
        let mut breaks = vec![];
        let mut movable = vec![];
        for &i in &self.base {
            let b = &self.rows[i];
            if self.frozen(i, b) {
                pass.commit(i)
            } else {
                pass.open[i] = true;
                if b.kind == BREAK {
                    breaks.push(i)
                } else {
                    movable.push(i)
                }
            }
        }
        for &i in &self.rests {
            pass.commit(i)
        }
        if self.anchored {
            let t = &self.rows[self.touched];
            pass.late = t.end > self.now && t.end > t.due;
            for &i in &self.base {
                let b = &self.rows[i];
                if i != self.touched
                    && self.frozen(i, b)
                    && b.kind != BREAK
                    && !b.settled()
                    && t.end.min(b.end) > self.now.max(t.start).max(b.start)
                {
                    pass.overlaps.push(i)
                }
            }
        }
        breaks.sort_by(|&a, &b| compare(self.rows[a].start, self.rows[b].start));
        movable.extend(&self.queued);
        movable.sort_by(|&a, &b| {
            self.rank(a)
                .partial_cmp(&self.rank(b))
                .unwrap_or(Ordering::Equal)
        });
        for i in breaks.into_iter().chain(movable) {
            pass.place(i, self.queued.contains(&i))
        }
        pass.occupied.sort_by(|&a, &b| {
            let (a, b) = (pass.rows[a], pass.rows[b]);
            compare(a.start, b.start).then(compare(a.end, b.end))
        });
        pass
    }
}
struct Pass<'a> {
    plan: &'a Plan,
    rows: Vec<Block>,
    occupied: Vec<usize>,
    open: Vec<bool>,
    slots: Vec<Interval>,
    dropped: BTreeSet<usize>,
    removed: Vec<usize>,
    late: bool,
    overlaps: Vec<usize>,
}
impl Pass<'_> {
    fn commit(&mut self, i: usize) {
        let b = self.rows[i];
        self.open[i] = false;
        self.occupied.push(i);
        self.slots.push(Interval {
            start: b.start,
            end: if i == self.plan.current {
                b.end.max(self.plan.lower)
            } else {
                b.end
            },
            work: b.work(),
            rest: b.rest,
        });
    }
    fn adjacent_ok(&self, i: usize, start: f64, end: f64) -> bool {
        let (p, b) = (self.plan, self.rows[i]);
        if !b.high {
            return true;
        }
        let (mut prev, mut next) = (None, None);
        for &j in self
            .occupied
            .iter()
            .chain(p.base.iter().filter(|&&j| self.open[j]))
        {
            if j == i {
                continue;
            }
            let other = self.rows[j];
            if other.end <= start && prev.is_none_or(|k: usize| self.rows[k].end < other.end) {
                prev = Some(j)
            }
            if other.start >= end && next.is_none_or(|k: usize| self.rows[k].start > other.start) {
                next = Some(j)
            }
        }
        let clash = |j: usize, slack: f64| {
            let other = self.rows[j];
            other.kind != BREAK
                && slack < p.pause
                && other.high
                && !(b.group > 0 && b.group == other.group)
                && !p.adjacent.contains(&pair(i, j))
        };
        !prev.is_some_and(|j| clash(j, start - self.rows[j].end - b.gap(p.buffer)))
            && !next
                .is_some_and(|j| clash(j, self.rows[j].start - end - self.rows[j].gap(p.buffer)))
    }
    fn find(&self, i: usize, from: f64, to: f64) -> Option<f64> {
        let (p, b) = (self.plan, self.rows[i]);
        let duration = b.end - b.start;
        let mut choices = Vec::with_capacity(1 + 2 * self.slots.len());
        choices.push(from);
        for slot in &self.slots {
            let at = slot.next(b.work(), p.buffer);
            choices.extend([at, at + p.pause]);
        }
        choices.sort_unstable_by(|a, b| compare(*a, *b));
        choices.dedup();
        let mut fallback = None;
        for at in choices {
            if at < from {
                continue;
            }
            if at + duration > to {
                break;
            }
            if fits(&self.slots, b.work(), at, at + duration, p.buffer, from, to) {
                if self.adjacent_ok(i, at, at + duration) {
                    return Some(at);
                }
                fallback.get_or_insert(at);
            }
        }
        fallback
    }
    fn place(&mut self, i: usize, new: bool) {
        let (p, b) = (self.plan, self.rows[i]);
        let focus = b.kind == FOCUS && b.group != 0;
        let at = if new {
            let mut at = None;
            if b.due != INF {
                at = self.find(i, p.lower, p.upper.min(b.due));
                if at.is_none() && i == p.touched {
                    self.late = true
                }
            }
            at.or_else(|| self.find(i, p.lower, p.upper))
        } else if focus && self.dropped.contains(&b.group) {
            None
        } else {
            let mut lo = p.lower;
            if focus {
                for &j in &self.occupied {
                    let other = self.rows[j];
                    if other.kind == FOCUS && other.group == b.group && other.part < b.part {
                        lo = lo.max(other.end)
                    }
                }
            }
            let hi = p.upper.max(p.originals.get(i).map_or(b.end, |v| v.end));
            if fits(&self.slots, b.work(), b.start, b.end, p.buffer, lo, hi) {
                return self.commit(i);
            }
            self.find(
                i,
                if b.kind == FRAGMENT {
                    lo
                } else {
                    lo.max(b.start)
                },
                p.upper,
            )
        };
        if let Some(at) = at {
            self.rows[i].start = at;
            self.rows[i].end = at + (b.end - b.start);
            self.commit(i)
        } else {
            self.open[i] = false;
            self.removed.push(i);
            if focus {
                self.dropped.insert(b.group);
            }
        }
    }
    fn next_rest(&self) -> Option<(f64, f64)> {
        let p = self.plan;
        let changed = |i: usize| {
            let b = self.rows[i];
            i == p.touched
                || i == p.arrival
                || b.rest
                || p.originals
                    .get(i)
                    .is_none_or(|old| old.start != b.start || old.end != b.end)
        };
        let (mut end, mut minutes, mut touched) = (-INF, 0., false);
        for (pos, &i) in self.occupied.iter().enumerate() {
            let b = self.rows[i];
            if matches!(b.kind, BREAK | FREE) || b.start - end - b.gap(p.buffer) >= p.pause {
                end = -INF;
                minutes = 0.;
                touched = false;
                if matches!(b.kind, BREAK | FREE) {
                    continue;
                }
            }
            minutes += (b.end - end.max(b.start)).max(0.);
            end = end.max(b.end);
            touched |= changed(i);
            if minutes <= p.after {
                continue;
            }
            let &j = self.occupied.get(pos + 1)?;
            let next = self.rows[j];
            if matches!(next.kind, BREAK | FREE)
                || next.start - end - next.gap(p.buffer) >= p.pause
                || (!touched && !changed(j))
                || end < p.lower
                || end + p.rest > p.upper
            {
                continue;
            }
            if !self.occupied.iter().any(|&k| {
                let a = &self.rows[k];
                (p.frozen(k, a) || a.rest) && a.start < end + p.rest && end < a.end
            }) {
                return Some((end, minutes));
            }
        }
        None
    }
}

fn resize(b: &Block, current: bool, start: f64, end: f64, now: f64) -> u8 {
    if b.kind == MEETING {
        return 2;
    }
    if !matches!(b.kind, FOCUS | FRAGMENT | BREAK) {
        return 3;
    }
    if b.finished || (b.closed && !b.own) {
        return 4;
    }
    if !current && b.end <= now && !b.own {
        return 5;
    }
    if ![start, end]
        .iter()
        .all(|x| (0.0..=1440.).contains(x) && x % STEP == 0.)
    {
        return 6;
    }
    if end - start < 10. {
        return 7;
    }
    if current {
        if start != b.start {
            return 8;
        }
        if end < now + 5. {
            return 9;
        }
    } else if start < now && !b.own {
        return 10;
    }
    0
}

// A compact list of operations in host-effect order. Localized labels and
// generated IDs never cross the Wasm boundary. Each five-word instruction
// carries a tag, a slot and up to three numbers. See rust/edit.mjs for decoding.
// 0 validation error, 1-3 calendar add/update/cancel, 4-5 resize/add,
// 6-8 fragment arrival/join/create, 9 rest, 10-11 deadline/overlap,
// 12 defer, 13 final slot, 14-16 unchanged/changed/added preview entries.
#[derive(Default)]
struct Output(Vec<f64>);
impl Output {
    fn emit(&mut self, op: u8, i: usize, a: f64, b: f64, c: f64) {
        self.0.extend([op as f64, i as f64, a, b, c]);
    }
    fn error(mut self, code: u8) -> Option<Vec<f64>> {
        self.emit(0, code as usize, 0., 0., 0.);
        Some(self.0)
    }
}

pub(super) fn edit(input: &[f64]) -> Option<Vec<f64>> {
    let (
        &[now, start, end, buffer, after, rest, morning, current, target, a, b, count, meetings, fragments],
        data,
    ) = input.split_first_chunk::<14>()?;
    let n = count as usize;
    let adding = target == 0.;
    let (input, data) = data.split_at_checked(n.checked_add(adding as usize)?.checked_mul(16)?)?;
    let (events, data) = data.split_at_checked((meetings as usize).checked_mul(3)?)?;
    if data.len() != (fragments as usize).checked_mul(4)? {
        return None;
    }
    let rows: Vec<Block> = input.chunks_exact(16).map(Block::read).collect();
    let lower = start.max((now / STEP).ceil() * STEP);
    let current = (current as usize).wrapping_sub(1);
    let touched = if adding {
        n
    } else {
        (target as usize).wrapping_sub(1)
    };
    let mut p = Plan {
        now,
        lower,
        upper: lower.max(end),
        buffer,
        pause: 5f64.max(buffer),
        after,
        rest,
        current,
        overrun: rows.get(current).filter(|b| b.end <= now).map(|b| b.start),
        touched,
        anchored: !adding || rows[n].fixed,
        originals: rows[..n].to_vec(),
        rows,
        base: (0..n).collect(),
        queued: vec![],
        adjacent: BTreeSet::new(),
        arrival: ABSENT,
        rests: vec![],
    };
    let mut out = Output::default();
    let mut noted = BTreeSet::new();
    if meetings >= 0. {
        let mut seen = BTreeSet::new();
        let mut by_event = BTreeMap::new();
        for (i, b) in p.originals.iter().enumerate() {
            if b.kind == MEETING && b.event > 0 {
                by_event.insert(b.event, i);
            }
        }
        for (j, e) in events.chunks_exact(3).enumerate() {
            let (event, x, y) = (e[0] as i32, e[1], e[2]);
            if !(y > start && x < end && y > now) {
                continue;
            }
            seen.insert(event);
            if let Some(&i) = by_event.get(&event) {
                let row = &mut p.rows[i];
                let changed = row.start >= now && (row.start != x || row.end != y);
                if changed {
                    row.start = x;
                    row.end = y;
                    noted.insert(i);
                }
                out.emit(2, i, j as f64, changed as u8 as f64, 0.);
            } else {
                let mut row = Block::extra(MEETING, x, y);
                row.fixed = true;
                row.event = event;
                out.emit(1, p.rows.len(), j as f64, 0., 0.);
                p.base.push(p.rows.len());
                p.rows.push(row);
            }
        }
        p.base.retain(|&i| {
            let b = p.rows[i];
            let gone =
                b.kind == MEETING && b.event >= 0 && !seen.contains(&b.event) && b.start >= now;
            if gone {
                out.emit(3, i, 0., 0., 0.);
            }
            !gone
        });
    }
    if adding {
        let row = &mut p.rows[touched];
        let duration = row.end - row.start;
        if !p.anchored {
            row.start = lower;
            row.end = lower + duration;
        }
        if row.end > 1440. {
            return out.error(11);
        }
        if p.anchored {
            p.base.push(touched)
        } else {
            p.queued.push(touched)
        }
        out.emit(5, touched, row.start, row.end, 0.);
    } else {
        if !p.base.contains(&touched) {
            return out.error(1);
        }
        let row = &mut p.rows[touched];
        let invalid = resize(row, touched == current, a, b, now);
        if invalid > 0 {
            return out.error(invalid);
        }
        row.start = a;
        row.end = b;
        if b > now {
            row.closed = false
        }
        noted.insert(touched);
        out.emit(4, touched, a, b, (touched == current) as u8 as f64);
    }
    let mut arrived: Vec<_> = data
        .chunks_exact(4)
        .enumerate()
        .filter(|(_, r)| r[0] == 0.)
        .collect();
    arrived.sort_by(|(_, a), (_, b)| compare(a[1], b[1]));
    if !arrived.is_empty() {
        let mut duration = 0.;
        let mut oldest = INF;
        let mut due = INF;
        for (j, f) in arrived {
            out.emit(6, j, 0., 0., 0.);
            duration += f[2];
            oldest = oldest.min(f[1]);
            if f[3] != 0. {
                due = morning
            }
        }
        let join = p
            .base
            .iter()
            .copied()
            .filter(|&i| p.rows[i].kind == FRAGMENT && !p.frozen(i, &p.rows[i]))
            .min_by(|&i, &j| compare(p.rows[i].start, p.rows[j].start));
        if let Some(i) = join {
            p.arrival = i;
            let row = &mut p.rows[i];
            row.waiting = row.waiting.min(oldest);
            row.end += duration;
            if row.due == INF {
                row.due = due
            }
            noted.insert(i);
            out.emit(7, i, duration, row.waiting, 0.);
        } else {
            let mut row = Block::extra(FRAGMENT, lower, lower + duration);
            row.waiting = oldest;
            row.due = due;
            p.arrival = p.rows.len();
            p.queued.push(p.arrival);
            p.rows.push(row);
            out.emit(8, p.arrival, lower, lower + duration, oldest);
        }
    }
    let mut originals: Vec<_> = (0..n).collect();
    originals.sort_by(|&i, &j| compare(p.originals[i].start, p.originals[j].start));
    for w in originals.windows(2) {
        let (a, b) = (p.originals[w[0]], p.originals[w[1]]);
        if a.kind != BREAK && b.kind != BREAK && b.start - a.end - b.gap(buffer) < p.pause {
            p.adjacent.insert(pair(w[0], w[1]));
        }
    }
    let pass = loop {
        let pass = p.run();
        if p.rests.len() == 6 {
            break pass;
        }
        let Some((at, minutes)) = pass.next_rest() else {
            break pass;
        };
        let mut row = Block::extra(BREAK, at, at + rest);
        row.rest = true;
        out.emit(9, p.rows.len(), at, at + rest, minutes);
        p.rests.push(p.rows.len());
        p.rows.push(row);
    };
    if pass.late {
        out.emit(10, touched, p.rows[touched].due, 0., 0.)
    }
    for &i in &pass.overlaps {
        out.emit(11, i, 0., 0., 0.)
    }
    for &i in &pass.removed {
        out.emit(12, i, 0., 0., 0.)
    }
    let mut present = vec![false; p.rows.len()];
    for &i in &pass.occupied {
        present[i] = true;
        let b = pass.rows[i];
        out.emit(13, i, b.start, b.end, 0.);
    }
    let mut changes = vec![];
    for i in originals {
        let old = p.originals[i];
        if i != current && i != touched && (old.settled() || (old.end <= now && p.frozen(i, &old)))
        {
            continue;
        }
        let b = pass.rows[i];
        if present[i] && old.start == b.start && old.end == b.end && !noted.contains(&i) {
            out.emit(14, i, 0., 0., 0.);
        } else {
            changes.push(i)
        }
    }
    changes.extend(
        p.queued
            .iter()
            .chain(p.base.iter().filter(|&&i| i >= n))
            .chain(p.rests.iter())
            .copied(),
    );
    changes.sort_by(|&a, &b| {
        let start = |i: usize| {
            if !present[i] && i < n {
                p.originals[i].start
            } else {
                pass.rows[i].start
            }
        };
        present[b]
            .cmp(&present[a])
            .then(compare(start(a), start(b)))
    });
    for i in changes {
        let mut prev = 0;
        let mut missed = INF;
        if i == touched && adding && !p.anchored && present[i] {
            let row = pass.rows[i];
            if pass.late && row.end > row.due {
                missed = row.due;
            }
            let mut best = now;
            for &j in &pass.occupied {
                let end = pass.rows[j].end;
                if i != j && end <= row.start && end > best {
                    best = end;
                    prev = j + 1
                }
            }
        }
        out.emit(
            if i < n { 15 } else { 16 },
            i,
            present[i] as u8 as f64,
            prev as f64,
            missed,
        );
    }
    Some(out.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn current_and_finished_resize_boundaries() {
        let mut b = Block::extra(FOCUS, 30., 80.);
        assert_eq!(resize(&b, true, 30., 60., 55.), 0);
        assert_eq!(resize(&b, true, 30., 60., 56.), 9);
        assert_eq!(resize(&b, true, 35., 80., 55.), 8);
        assert_eq!(resize(&b, false, 32., 80., 0.), 6);
        b.finished = true;
        assert_eq!(resize(&b, false, 30., 80., 0.), 4);
    }
    #[test]
    fn rejects_truncated_and_unbounded_headers() {
        assert!(edit(&[0.; 13]).is_none());
        let mut input = [0.; 14];
        input[11] = INF;
        assert!(edit(&input).is_none());
    }
}
