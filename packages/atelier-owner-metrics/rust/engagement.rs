//! Per-report numeric state. The host retains local calendar semantics and
//! never passes message content, response bodies or task identifiers to Wasm.
use super::{HOUR, SLICE};
use std::cell::RefCell;
#[derive(Default)]
struct Day {
    previous: Option<f64>,
    actions: Vec<f64>,
    responses: Vec<f64>,
    cursor: usize,
    timeline: Option<Vec<f64>>,
    attention: f64,
    gap: f64,
    end: f64,
    sessions: u32,
    mood_total: f64,
    mood_count: u32,
    pending: u32,
    stale: u32,
    used: [f64; 4],
    total: f64,
}

impl Day {
    // Action sources are unordered. Retain only timestamps, then drain them
    // alongside the ordered presence cursor. Only the timeline API asks for
    // a copy of the merged times.
    fn start(&mut self, gap: f64, end: f64, collect: bool) {
        self.gap = gap;
        self.end = end;
        self.timeline = collect.then(Vec::new);
        self.actions.sort_unstable_by(f64::total_cmp);
    }

    fn visit(&mut self, at: f64) {
        if let Some(prev) = self.previous {
            self.attention += ((prev + SLICE).min(at).min(self.end) - prev).max(0.);
        }
        if self.previous.is_none_or(|prev| at - prev >= self.gap) {
            self.sessions += 1;
        }
        if let Some(times) = &mut self.timeline {
            times.push(at);
        }
        self.previous = Some(at);
    }

    fn drain_to(&mut self, until: f64) {
        while let Some(&at) = self.actions.get(self.cursor) {
            if at > until {
                break;
            }
            self.visit(at);
            self.cursor += 1;
        }
    }

    fn presence(&mut self, at: f64) {
        self.drain_to(at);
        self.visit(at);
    }

    fn finish(&mut self) -> f64 {
        self.drain_to(f64::INFINITY);
        self.actions = Vec::new();
        if let Some(at) = self.previous {
            self.attention += ((at + SLICE).min(self.end) - at).max(0.);
        }
        self.attention
    }

    fn mood(&mut self, tag: usize, eligible: bool) {
        if tag == PENDING {
            self.pending += u32::from(eligible);
            return;
        }
        if tag == EXCLUDED {
            return;
        }
        // Preserve NaN from invalid historical classifications without
        // treating them as unclassified or displaying a penalty.
        self.mood_total += MOODS.get(tag).map_or(f64::NAN, |rule| rule.0);
        self.mood_count += 1;
    }

    fn mean(&self) -> f64 {
        if self.mood_count == 0 {
            return -1.;
        }
        ((self.mood_total / f64::from(self.mood_count)) * 100.).round() / 100.
    }

    fn deduct(&mut self, bucket: usize, points: f64, limit: f64) -> f64 {
        let charged = points
            .min(limit - self.used[bucket])
            .min(100. - self.total)
            .max(0.);
        self.used[bucket] += charged;
        self.total += charged;
        charged
    }
}

thread_local! {static DAY:RefCell<Day>=RefCell::new(Day::default());}
#[no_mangle]
pub extern "C" fn day_action(at: f64) {
    DAY.with_borrow_mut(|day| day.actions.push(at));
}
#[no_mangle]
pub extern "C" fn day_start(gap: f64, end: f64, collect: bool) {
    DAY.with_borrow_mut(|day| day.start(gap, end, collect));
}
#[no_mangle]
pub extern "C" fn day_presence(at: f64) {
    DAY.with_borrow_mut(|day| day.presence(at));
}
#[no_mangle]
pub extern "C" fn day_finish() -> f64 {
    DAY.with_borrow_mut(Day::finish)
}
#[no_mangle]
pub extern "C" fn day_times() -> *const f64 {
    DAY.with_borrow(|day| day.timeline.as_ref().unwrap().as_ptr())
}
// Shared by itemized reports and scalar samples. A scalar has no labels
// or per-item allocation to preserve. Capping the sum is order independent.
const GOALS: [(f64, f64); 2] = [(3., 10.), (10., 2.)];
const SLOW: f64 = 4. * HOUR;
const VERY_SLOW: f64 = 15. * HOUR;
const STALE: f64 = 15. * HOUR;
const STALE_LIMIT: u32 = 5;
const STALE_POINTS: f64 = 5.;
const WAIT_POINTS: [f64; 3] = [0., 3., 6.];
const WAIT_CAP: f64 = 30.;
const MOOD_CAP: f64 = 30.;

#[no_mangle]
pub extern "C" fn score_rule(field: usize) -> f64 {
    [
        GOALS[0].0, GOALS[0].1, GOALS[1].0, GOALS[1].1,
        SLOW, WAIT_POINTS[1], VERY_SLOW, WAIT_POINTS[2],
        STALE, STALE_POINTS, STALE_LIMIT as f64, WAIT_CAP, MOOD_CAP,
    ].get(field).copied().unwrap_or(f64::NAN)
}

#[no_mangle]
pub extern "C" fn missing_points(bucket: usize, count: f64) -> f64 {
    GOALS.get(bucket).map_or(0., |(target, cost)| (target - count).max(0.) * cost)
}

fn response_level(elapsed: f64, slow: f64, very_slow: f64) -> u32 {
    if elapsed > very_slow {
        2
    } else {
        u32::from(elapsed > slow)
    }
}

#[no_mangle]
pub extern "C" fn sample_wait(stale: bool, elapsed: f64) {
    DAY.with_borrow_mut(|day| {
        let points = if stale {
            if day.stale >= STALE_LIMIT || elapsed < STALE {
                return;
            }
            day.stale += 1;
            STALE_POINTS
        } else {
            WAIT_POINTS[response_level(elapsed, SLOW, VERY_SLOW) as usize]
        };
        day.deduct(2, points, WAIT_CAP);
    });
}

#[no_mangle]
pub extern "C" fn sample_loss(tag: usize) {
    if let Some(&(_, points)) = MOODS.get(tag) {
        DAY.with_borrow_mut(|day| day.deduct(3, points, MOOD_CAP));
    }
}

#[no_mangle]
pub extern "C" fn sample_score(actions: f64) -> f64 {
    DAY.with_borrow(|day| {
        let missing = missing_points(0, day.sessions as f64) + missing_points(1, actions);
        (100. - day.total - missing).max(0.)
    })
}

#[test]
fn scalar_scores_keep_thresholds_caps_and_session_gaps() {
    assert_eq!(sample_score(0.), 50.);
    sample_wait(false, SLOW);
    sample_wait(true, STALE - 1.);
    assert_eq!(sample_score(0.), 50.);
    for _ in 0..7 {
        sample_wait(true, STALE);
    }
    assert_eq!(sample_score(0.), 25.);
    sample_wait(false, VERY_SLOW);
    assert_eq!(sample_score(0.), 22.);
    sample_wait(false, VERY_SLOW + 1.);
    for _ in 0..9 {
        sample_loss(2);
    }
    assert_eq!(sample_score(0.), 0.);
    assert_eq!(sample_score(10.), 10.);
    assert_eq!(sample_score(11.), 10.);
    assert!(response_median().is_nan());
}

// Reports need every elapsed duration for the median, but only slow
// responses need a sorted, labeled row. Future completions count for neither.
#[no_mangle]
pub extern "C" fn day_response(end: f64, now: f64, elapsed: f64, slow: f64, very_slow: f64) -> u32 {
    if end <= now {
        DAY.with_borrow_mut(|day| day.responses.push(elapsed / HOUR));
        return response_level(elapsed, slow, very_slow);
    }
    0
}

#[no_mangle]
pub extern "C" fn response_median() -> f64 {
    DAY.with_borrow_mut(|day| super::median(&mut day.responses))
}

#[no_mangle]
pub extern "C" fn quiet_hour(hour: f64, sleep: f64, wake: f64) -> bool {
    hour >= sleep || hour < wake
}

#[test]
fn response_thresholds_and_report_clock() {
    assert!(response_median().is_nan());
    assert_eq!(day_response(11., 10., 99. * HOUR, 4. * HOUR, 15. * HOUR), 0);
    assert!(response_median().is_nan());
    for (hours, expected) in [(4., 0), (4.01, 1), (15., 1), (16., 2)] {
        assert_eq!(
            day_response(10., 10., hours * HOUR, 4. * HOUR, 15. * HOUR),
            expected
        );
    }
    assert_eq!(response_median(), (4.01 + 15.) / 2.);
    for (hour, quiet) in [
        (0., true),
        (7., true),
        (8., false),
        (22., false),
        (23., true),
    ] {
        assert_eq!(quiet_hour(hour, 23., 8.), quiet)
    }
}

// Positive, neutral, annoyed and upset. Only the latter two require a preview.
const MOODS: [(f64, f64); 4] = [(100., 0.), (70., 0.), (30., 5.), (0., 10.)];
#[no_mangle]
pub extern "C" fn mood_rule(index: usize, penalty: bool) -> f64 {
    let (score, amount) = MOODS[index];
    if penalty {
        amount
    } else {
        score
    }
}
const EXCLUDED: usize = 4;
const PENDING: usize = 5;
#[no_mangle]
pub extern "C" fn mood_entry(tag: usize, attempts: f64) -> i32 {
    match tag {
        PENDING if !super::mood::mood_pending(false, attempts) => EXCLUDED as i32,
        _ if MOODS.get(tag).is_some_and(|rule| rule.1 > 0.) => -1, // keep the label
        _ => tag as i32,
    }
}
#[no_mangle]
pub extern "C" fn day_mood(index: usize, eligible: bool) {
    DAY.with_borrow_mut(|day| day.mood(index, eligible))
}
#[no_mangle]
pub extern "C" fn day_pending() -> u32 {
    DAY.with_borrow(|day| day.pending)
}
#[no_mangle]
pub extern "C" fn mood_mean() -> f64 {
    DAY.with_borrow(Day::mean)
}

#[no_mangle]
pub extern "C" fn sessions() -> u32 {
    DAY.with_borrow(|day| day.sessions)
}
#[no_mangle]
pub extern "C" fn deduct(bucket: usize, points: f64, limit: f64) -> f64 {
    DAY.with_borrow_mut(|day| day.deduct(bucket, points, limit))
}
#[no_mangle]
pub extern "C" fn score() -> f64 {
    DAY.with_borrow(|day| (100. - day.total).max(0.))
}
#[no_mangle]
pub extern "C" fn wait_ms(
    start: f64,
    end: f64,
    first: f64,
    last: f64,
    days: f64,
    wake: f64,
    sleep: f64,
) -> f64 {
    let overlap = |midnight: f64| {
        (end.min(midnight + sleep * HOUR) - start.max(midnight + wake * HOUR)).max(0.)
    };
    if days == 0. {
        return overlap(first);
    }
    overlap(first) + overlap(last) + (days - 1.).max(0.) * (sleep - wake) * HOUR
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moods_are_local_and_only_losses_need_labels() {
        let mut day = Day::default();
        day.mood(EXCLUDED, true);
        day.mood(PENDING, false);
        day.mood(PENDING, true);
        assert_eq!(day.pending, 1);
        assert_eq!(day.mean(), -1.);
        assert_eq!(mood_entry(PENDING, 3.), EXCLUDED as i32);
        assert_eq!(mood_entry(PENDING, 2.), PENDING as i32);
        for tag in 0..4 {
            assert_eq!(mood_entry(tag, 0.) < 0, tag >= 2);
        }
        day.mood(0, true);
        day.mood(1, true);
        day.mood(3, false);
        assert_eq!(day.mean(), 56.67);
        day.mood(2, true);
        assert_eq!(day.mean(), 50.);
        assert_eq!(mood_rule(3, true), 10.);
        assert_eq!(mood_rule(2, true), 5.);
        day.mood(6, false);
        assert!(day.mean().is_nan());
        assert_eq!(Day::default().mean(), -1.);
    }
    #[test]
    fn gaps_and_duplicate_times() {
        let mut day = Day::default();
        day.start(30., 100., false);
        for at in [0., 0., 29., 59., 90.] {
            day.visit(at);
        }
        assert_eq!(day.sessions, 3);
    }
    #[test]
    fn merge_and_clip_match_the_timeline() {
        for mask in 0..256 {
            let times = [0., 1., 1., 10., 11., SLICE + 20., SLICE + 200., 3. * SLICE];
            let end = 3. * SLICE + 1.;
            let mut day = Day::default();
            for (i, &at) in times.iter().enumerate().rev() {
                if (1 << i) & mask != 0 {
                    day.actions.push(at);
                }
            }
            day.start(10., end, true);
            for (i, &at) in times.iter().enumerate() {
                if (1 << i) & mask == 0 {
                    day.presence(at);
                }
            }
            assert_eq!(day.finish(), super::super::attention(&times, end));
            assert_eq!(day.sessions, 4);
            assert_eq!(day.timeline.unwrap(), times);
            assert_eq!(day.actions.capacity(), 0);
        }
    }
    #[test]
    fn empty_day_has_no_events() {
        let mut day = Day::default();
        day.start(10., 100., false);
        assert_eq!(day.finish(), 0.);
        assert!(day.timeline.is_none());
        assert_eq!(day.sessions, 0);
    }
    #[test]
    fn shared_limits_keep_zero_point_evidence() {
        let mut day = Day::default();
        for b in 0..3 {
            assert_eq!(day.deduct(b, 31., 30.), 30.);
        }
        assert_eq!(day.deduct(2, 5., 30.), 0.);
        assert_eq!(day.deduct(3, 25., 30.), 10.);
        assert_eq!(day.deduct(3, 2., 30.), 0.);
        assert_eq!(day.total, 100.);
    }
    #[test]
    fn calendar_boundaries() {
        assert_eq!(
            wait_ms(22. * HOUR, 57. * HOUR, 0., 48. * HOUR, 2., 8., 23.),
            17. * HOUR
        );
        assert_eq!(wait_ms(0., 7. * HOUR, 0., 0., 0., 8., 23.), 0.);
    }
}

// Missing end is NaN. Resolve on [from, until); cancellation at or after
// the boundary still counts for the past day.
// 0: skip, 1: resolved, 2: potentially stale, 3: open right now.
#[no_mangle]
pub extern "C" fn wait_action(
    live: bool,
    form: bool,
    status: i32,
    running: bool,
    end: f64,
    stopped: f64,
    from: f64,
    until: f64,
) -> u32 {
    const ACTIVE: i32 = 0;
    const PENDING: i32 = 1;
    const ANSWERED: i32 = 2;
    const CANCELLED: i32 = 3;
    if live {
        let open = if form {
            status == PENDING
        } else {
            status == ACTIVE && running
        };
        return if open && end.is_nan() { 3 } else { 0 };
    }
    if end < until {
        return u32::from(end >= from && (!form || status == ANSWERED));
    }
    let waiting = if form {
        status != CANCELLED
    } else {
        status == ACTIVE
    };
    if waiting || stopped >= until {
        2
    } else {
        0
    }
}

#[test]
fn boundary_waits() {
    let pending = f64::NAN;
    let decide =
        |form, status, end, stopped| wait_action(false, form, status, true, end, stopped, 10., 20.);
    assert_eq!(decide(true, 2, 9., 9.), 0);
    assert_eq!(decide(true, 2, 10., 10.), 1);
    assert_eq!(decide(true, 2, 20., 20.), 2);
    assert_eq!(decide(true, 3, pending, 19.), 0);
    assert_eq!(decide(true, 3, pending, 20.), 2);
    assert_eq!(decide(false, -1, 12., 12.), 1);
    assert_eq!(decide(false, -1, pending, 19.), 0);
    assert_eq!(decide(false, 0, pending, 0.), 2);
    assert_eq!(wait_action(true, false, 0, false, pending, 0., 0., 0.), 0);
    assert_eq!(wait_action(true, false, 0, true, pending, 0., 0., 0.), 3);
    assert_eq!(wait_action(true, true, 1, false, pending, 0., 0., 0.), 3);
    assert_eq!(wait_action(true, true, 1, false, 1., 0., 0., 0.), 0);
}

// The live reminder path needs no closed titles or history. A null MIN
// matches the absence of a human record with non-null completion.
// member_admin is core's PRIMARY_ADMIN_MEMBER_ID, also used by actionStream.
const WAITS: &str = concat!(
    r#"SELECT 'form:'||a.id AS key,a.title,a.created_at AS start,a.answered_at AS end,a.status,a.updated_at AS stoppedAt,
    COALESCE(a.task_id,c.task_id) AS taskId,a.conversation_id AS conversationId,a.id AS interactionId
    FROM agent_interactions a LEFT JOIN conversations c ON c.id=a.conversation_id WHERE a.created_at<? AND (a.answered_at IS NULL OR a.answered_at>=?) AND NOT (a.status='answered' AND a.answered_by IS NOT NULL)"#,
    "\0",
    r#"SELECT * FROM (SELECT 'stage:'||v.id AS key, t.title, v.arrived_at AS start,
    (SELECT MIN(r.completed_at) FROM task_stage_records r WHERE r.visit_id=v.id AND r.decided_by='human') AS end,
    v.status, v.completed_at AS stoppedAt,v.task_id AS taskId,v.id AS visitId,t.status AS taskStatus
    FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id JOIN tasks t ON t.id=v.task_id
    WHERE n.assignee_type='human' AND v.arrived_at<?
      AND NOT EXISTS (SELECT 1 FROM task_stage_assignees a WHERE a.task_id=v.task_id AND a.node_id=v.node_id AND a.member_id!='member_admin')) AS w
      WHERE w.end IS NULL OR w.end>=?"#,
    "\0",
    r#"SELECT 'form:'||a.id AS key,a.title,a.created_at AS start,a.answered_at AS end,a.status,a.updated_at AS stoppedAt,
    COALESCE(a.task_id,c.task_id) AS taskId,a.conversation_id AS conversationId,a.id AS interactionId
    FROM agent_interactions a LEFT JOIN conversations c ON c.id=a.conversation_id WHERE a.created_at<? AND a.status='pending' AND a.answered_at IS NULL"#,
    "\0",
    r#"SELECT 'stage:'||v.id AS key, t.title, v.arrived_at AS start,
    NULL AS end,
    v.status, v.completed_at AS stoppedAt,v.task_id AS taskId,v.id AS visitId,t.status AS taskStatus
    FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id JOIN tasks t ON t.id=v.task_id
    WHERE n.assignee_type='human' AND v.arrived_at<?
      AND NOT EXISTS (SELECT 1 FROM task_stage_assignees a WHERE a.task_id=v.task_id AND a.node_id=v.node_id AND a.member_id!='member_admin')
      AND v.status='active' AND t.status='in_progress'
      AND NOT EXISTS (SELECT 1 FROM task_stage_records r WHERE r.visit_id=v.id AND r.decided_by='human' AND r.completed_at IS NOT NULL)"#,
    "\0",
);
#[no_mangle]
pub extern "C" fn waits_ptr() -> *const u8 {
    WAITS.as_ptr()
}
#[no_mangle]
pub extern "C" fn waits_len() -> usize {
    WAITS.len()
}
#[test]
fn day_and_live_bindings() {
    let params: Vec<_> = WAITS
        .split_terminator('\0')
        .map(|q| q.matches('?').count())
        .collect();
    assert_eq!(params, [2, 2, 1, 1]);
}
