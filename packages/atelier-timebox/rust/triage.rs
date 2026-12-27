//! Classification, deadlines and estimate learning for the compatible host.
const DAY: f64 = 86_400_000.;

#[no_mangle]
pub extern "C" fn triage_limit(key: u32) -> f64 {
    [5., 2., 7. * DAY, DAY, 3., 10., 0.85]
        .get(key as usize)
        .copied()
        .unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn blocking(
    stage: bool,
    visit: bool,
    running: bool,
    awaiting: bool,
    same: bool,
) -> bool {
    if stage {
        visit && running
    } else {
        awaiting && same
    }
}
#[no_mangle]
pub extern "C" fn morning(blocking: bool, elapsed: f64) -> bool {
    blocking || elapsed >= triage_limit(3)
}
// Each row needs only a display code. A negative code asks the host for
// additional data. Its magnitude is the result when that data is unavailable.
const FRAGMENT: i32 = 0;
const MANUAL: i32 = 1;
const STEERING: i32 = 2;
const KIND: i32 = 3;
const NEW_WORKFLOW: i32 = 4;
const NO_WORKFLOW: i32 = 5;
const JEV: i32 = 6;
const UNDECIDED: i32 = 7;

#[no_mangle]
pub extern "C" fn cached_focus(
    same: bool,
    answer: u32,
    at: f64,
    decided: f64,
    pending: u32,
) -> i32 {
    if same {
        match answer {
            1 => return JEV,
            2 => return FRAGMENT,
            _ if at - decided < 30. * 60_000. => return UNDECIDED,
            _ => {}
        }
    }
    if pending < 10 {
        -UNDECIDED
    } else {
        UNDECIDED
    }
}

#[no_mangle]
pub extern "C" fn classify(
    manual: u32,
    steering: f64,
    focus: f64,
    fragment: f64,
    workflow: bool,
    automated: bool,
    chat: bool,
) -> i32 {
    if manual == 1 {
        return MANUAL;
    }
    if manual == 2 {
        return FRAGMENT;
    }
    if steering >= triage_limit(0) {
        return STEERING;
    }
    if focus >= triage_limit(1) && fragment == 0. {
        return KIND;
    }
    if fragment >= triage_limit(1) && focus == 0. {
        return FRAGMENT;
    }
    if workflow {
        return if automated { FRAGMENT } else { NEW_WORKFLOW };
    }
    if chat {
        -UNDECIDED
    } else {
        NO_WORKFLOW
    }
}

pub fn stage_kind(name: &[u16]) -> u32 {
    let has = |term: &str| {
        let word: Vec<u16> = term.encode_utf16().collect();
        name.windows(word.len()).any(|part| {
            part.iter().zip(&word).all(|(&a, &b)| {
                let folded = if (65..=90).contains(&a) { a + 32 } else { a };
                folded == b
            })
        })
    };
    if ["uat", "驗收", "驗證", "試用", "verify"]
        .iter()
        .any(|s| has(s))
    {
        1
    } else if ["review", "審查", "審核", "檢查", "看過"]
        .iter()
        .any(|s| has(s))
    {
        2
    } else {
        0
    }
}

pub fn learned(raw: &[f64]) -> Option<Vec<f64>> {
    let (&estimate, records) = raw.split_first()?;
    let ratio = median(records)?;
    if ratio < 0. {
        return Some(vec![estimate, -1.]);
    }
    let rounded = ((estimate * ratio / 5.).round() * 5.).max(5.);
    if rounded >= estimate {
        return Some(vec![estimate, -1.]);
    }
    Some(vec![rounded, ((1. - ratio) * 100.).round()])
}

fn median(raw: &[f64]) -> Option<f64> {
    if raw.len() % 2 != 0 {
        return None;
    }
    let mut values = [0.; 10];
    let mut n = 0;
    for pair in raw.chunks_exact(2).take(values.len()) {
        if pair[0] > 0. && pair[1] >= 0. {
            values[n] = pair[1] / pair[0];
            n += 1;
        }
    }
    if n < triage_limit(4) as usize {
        return Some(-1.);
    }
    values[..n].sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = n / 2;
    let ratio = if n % 2 == 1 {
        values[mid]
    } else {
        (values[mid - 1] + values[mid]) / 2.
    };
    Some(if ratio > triage_limit(6) { -1. } else { ratio })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn honors_manual_and_mixed_overrides() {
        assert_eq!(classify(2, 20., 10., 0., false, false, false), FRAGMENT);
        assert_eq!(classify(0, 5., 0., 10., true, true, false), STEERING);
        assert_eq!(classify(0, 0., 2., 1., false, false, true), -UNDECIDED);
        assert_eq!(classify(0, 0., 2., 0., true, true, false), KIND);
        assert_eq!(classify(0, 0., 0., 2., true, false, false), FRAGMENT);
    }
    #[test]
    fn only_matching_replies_or_recent_failures_suppress_a_request() {
        assert_eq!(cached_focus(true, 1, 0., 0., 10), JEV);
        assert_eq!(cached_focus(true, 2, 0., 0., 10), FRAGMENT);
        for answer in 0..=2 {
            assert_eq!(cached_focus(false, answer, 0., 0., 9), -UNDECIDED);
        }
        assert_eq!(cached_focus(false, 0, 0., f64::NAN, 10), UNDECIDED);
        assert_eq!(cached_focus(true, 0, 1_800_000., 0., 9), -UNDECIDED);
        assert_eq!(cached_focus(true, 0, 1_799_999., 0., 1), UNDECIDED);
    }
    #[test]
    fn stage_priority_and_due_boundaries() {
        for (name, want) in [
            ("ReView — VeRiFy", 1),
            ("試用", 1),
            ("檢查", 2),
            ("approve", 0),
        ] {
            assert_eq!(stage_kind(&name.encode_utf16().collect::<Vec<_>>()), want);
        }
        assert!(blocking(false, false, false, true, true));
        assert!(!blocking(true, true, false, true, true));
        assert!(morning(true, -1.));
        assert!(morning(false, DAY));
        assert!(!morning(false, DAY - 1.));
    }
    #[test]
    fn ignores_invalid_and_old_durations() {
        assert_eq!(median(&[0., 2., 10., 4., 10., 6.]), Some(-1.));
        assert_eq!(median(&[10., 9., 10., 7., 10., 8., 10., 8.]), Some(0.8));
        assert_eq!(median(&[1., 1.].repeat(12)), Some(-1.));
    }
}

// A fresh guest per planning pass keeps all held tasks but only the best
// forty offered ones. Numeric ranks preserve the host's UTF-16 date order.
const FOCUS_LIMIT: usize = 40;
type Rank = [f64; 7];
#[derive(Default)]
struct Focus {
    offered: Vec<Rank>,
    held: Vec<Rank>,
}
impl Focus {
    fn consider(&mut self, rank: Rank, held: bool) {
        if held {
            self.held.push(rank);
            return;
        }
        let at = self.offered.partition_point(|r| *r < rank);
        if at < FOCUS_LIMIT {
            if self.offered.len() == FOCUS_LIMIT {
                self.offered.pop();
            }
            self.offered.insert(at, rank);
        }
    }

    fn finish(&mut self) -> usize {
        self.held
            .sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        self.held.len() + self.offered.len()
    }
    fn slot(&self, i: usize) -> usize {
        self.offered
            .get(i)
            .or_else(|| self.held.get(i - self.offered.len()))
            .map_or(usize::MAX, |row| row[6] as usize)
    }
}

thread_local! {static FOCUS: std::cell::RefCell<Focus> = std::cell::RefCell::new(Focus::default());}
#[no_mangle]
pub extern "C" fn offer_focus(
    slot: u32,
    saved: bool,
    position: f64,
    carried: bool,
    due: u32,
    priority: f64,
    updated: f64,
    held: bool,
) {
    let rank = [
        (!saved) as u8 as f64,
        position,
        (!carried) as u8 as f64,
        due as f64,
        priority,
        -updated,
        slot as f64,
    ];
    FOCUS.with_borrow_mut(|queue| queue.consider(rank, held))
}
#[no_mangle]
pub extern "C" fn finish_focus() -> usize {
    FOCUS.with_borrow_mut(Focus::finish)
}
#[no_mangle]
pub extern "C" fn focus_slot(i: usize) -> usize {
    FOCUS.with_borrow(|queue| queue.slot(i))
}
#[test]
fn focus_is_bounded_and_ordered_across_equal_ranks() {
    let mut queue = Focus::default();
    for i in 0..5000 {
        queue.consider([1., 0., 1., 0., 0., 0., i as f64], i % 100 == 0);
    }
    queue.consider([0., 1., 1., 0., 0., 0., 5000.], false);
    assert_eq!(queue.finish(), 90);
    assert_eq!(queue.slot(0), 5000);
    assert_eq!(queue.slot(1), 1);
    assert_eq!(queue.slot(39), 39);
    assert_eq!(queue.slot(40), 0);
    assert_eq!(queue.slot(89), 4900);
    assert_eq!(queue.slot(90), usize::MAX);
}
