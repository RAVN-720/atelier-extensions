//! Numeric workflow evidence. Names, titles, model strings, inserts and IDs
//! never cross this boundary. The host interns each ID into a local integer.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const LIMIT: usize = 20;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Input {
    duration_ms: Option<f64>,
    baselines: Vec<f64>,
    interventions: Option<usize>,
    budget: f64,
    retries: usize,
    reworks: usize,
    success: bool,
    visits_known: bool,
}
#[derive(Serialize, Debug)]
struct Grade {
    efficiency: Option<f64>,
    attention: Option<f64>,
    smoothness: Option<f64>,
    score: Option<f64>,
    coverage: f64,
    missing: Vec<&'static str>,
}
fn grade(mut input: Input) -> Grade {
    let b = &mut input.baselines;
    b.retain(|n| *n > 0.);
    b.sort_unstable_by(f64::total_cmp);
    let efficiency = input
        .duration_ms
        .filter(|d| *d > 0. && b.len() >= 3)
        .map(|d| {
            let m = b.len() / 2;
            let median = if b.len() % 2 == 0 {
                (b[m - 1] + b[m]) / 2.
            } else {
                b[m]
            };
            (100. * (median / d).min(1.)).round()
        });
    let attention = input
        .interventions
        .map(|n| (100. * (input.budget / n.max(1) as f64).min(1.)).round());
    let smoothness = if !input.success {
        Some(0.)
    } else {
        input
            .visits_known
            .then(|| (100. / (1 + input.retries + input.reworks) as f64).round())
    };
    let mut total = 0.;
    let mut weight = 0.;
    let mut missing = vec![];
    for (value, w, message) in [
        (
            efficiency,
            0.4,
            "效率：需至少 3 筆較早成功樣本與有效周轉時間",
        ),
        (attention, 0.3, "注意力：歷史介入紀錄不完整"),
        (smoothness, 0.3, "順暢度：缺少 visit 紀錄"),
    ] {
        if let Some(v) = value {
            total += v * w;
            weight += w;
        } else {
            missing.push(message);
        }
    }
    Grade {
        efficiency,
        attention,
        smoothness,
        score: (weight > 0.).then(|| (total / weight).round()),
        coverage: (100. * weight).round(),
        missing,
    }
}
type Id = u32;
struct Record {
    id: Id,
    task: Id,
    node: Id,
    status: u8,
    start: f64,
    end: Option<f64>,
    visit: Option<Id>,
    attempt: usize,
    human: bool,
}
struct Evidence {
    id: Id,
    task: Id,
    node: Id,
    end: f64,
    success: bool,
    duration: Option<f64>,
}
struct History {
    stages: Vec<(Id, Option<f64>)>,
    records: Vec<Record>,
    answers: Vec<(Option<Id>, Option<Id>, Option<f64>)>,
    since: Option<f64>,
    existing: Vec<Evidence>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    index: usize,
    success: bool,
    duration_ms: Option<f64>,
    interventions: Option<usize>,
    budget: f64,
    retries: usize,
    reworks: usize,
    #[serde(flatten)]
    grade: Grade,
    rule_version: u8,
}

// Own only the numeric input and running history while a page is being sent.
// Host inserts may perform another measurement, so each pass has its own guest.
fn plan(h: History) -> impl Iterator<Item = Snapshot> {
    let stages: BTreeMap<_, _> = h.stages.into_iter().collect();
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    let mut answers = BTreeMap::<_, Vec<_>>::new();
    for (index, r) in h.records.iter().enumerate() {
        if r.end.is_some() && stages.contains_key(&r.node) {
            groups.entry((r.task, r.node)).or_default().push(index);
        }
    }
    for (t, n, time) in h.answers {
        if let (Some(t), Some(n), Some(time)) = (t, n, time) {
            answers.entry((t, n)).or_default().push(time);
        }
    }
    let mut known = BTreeSet::new();
    let mut history = BTreeMap::<_, Vec<_>>::new();
    for e in h.existing {
        known.insert(e.id);
        history.entry(e.node).or_default().push(e);
    }
    for times in answers.values_mut() {
        times.sort_unstable_by(f64::total_cmp);
    }
    (0..h.records.len()).filter_map(move |index| {
        let r = &h.records[index];
        let end = r.end.filter(|v| *v != 0.)?;
        let budget = stages.get(&r.node)?.unwrap_or(1.);
        if known.contains(&r.id) || !matches!(r.status, 1 | 2) {
            return None;
        }
        let key = (r.task, r.node);
        let mut visits = BTreeMap::<_, usize>::new();
        let mut visits_known = true;
        let mut start = r.start;
        let mut human = 0;
        for &position in &groups[&key] {
            let p = &h.records[position];
            if p.end.is_none_or(|t| t > end) {
                continue;
            }
            start = start.min(p.start);
            human += usize::from(p.human);
            if let Some(v) = p.visit {
                let count = visits.entry(v).or_default();
                *count = (*count).max(p.attempt.saturating_sub(1));
            } else {
                visits_known = false
            }
        }
        let retries = visits.values().sum();
        let reworks = visits.len().saturating_sub(1);
        let interventions = h.since.filter(|t| start >= *t).map(|_| {
            human
                + answers
                    .get(&key)
                    .map_or(0, |a| a.partition_point(|&t| t <= end))
        });
        let duration_ms = (end > r.start).then_some(end - r.start);
        let success = r.status == 1;
        let node = history.entry(r.node).or_default();
        let mut seen = BTreeSet::new();
        let baselines = node
            .iter()
            .rev()
            .filter(|e| {
                e.task != r.task
                    && e.success
                    && e.duration.is_some()
                    && e.end < end
                    && seen.insert(e.task)
            })
            .filter_map(|e| e.duration)
            .take(LIMIT)
            .collect();
        let grade = grade(Input {
            duration_ms,
            baselines,
            interventions,
            budget,
            retries,
            reworks,
            success,
            visits_known,
        });
        let snapshot = Snapshot {
            index,
            success,
            duration_ms,
            interventions,
            budget,
            retries,
            reworks,
            grade,
            rule_version: 1,
        };
        node.push(Evidence {
            id: r.id,
            task: r.task,
            node: r.node,
            end,
            success,
            duration: duration_ms,
        });
        Some(snapshot)
    })
}

const PAGE: usize = 64;
type Pending = Option<Box<dyn Iterator<Item = Snapshot>>>;
thread_local! { static PENDING:std::cell::RefCell<Pending> = const {std::cell::RefCell::new(None)}; }

fn page() -> Option<Vec<u8>> {
    PENDING.with_borrow_mut(|pending| {
        let rows: Vec<_> = pending.as_mut()?.take(PAGE).collect();
        if rows.len() < PAGE {
            *pending = None;
        }
        serde_json::to_vec(&rows).ok()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn more() -> bool {
    PENDING.with_borrow(|pending| pending.is_some())
}

#[unsafe(no_mangle)]
pub extern "C" fn proposal_match(same_node: bool, same_task: bool, kept: usize) -> bool {
    same_node && same_task && kept < LIMIT
}

fn summary(scores: &[Option<f64>]) -> (Option<f64>, usize) {
    let rows = &scores[scores.len().saturating_sub(LIMIT)..];
    let count = rows.iter().flatten().count();
    (
        (count > 0).then(|| (rows.iter().flatten().sum::<f64>() / count as f64).round()),
        count,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn sample_limit() -> usize {
    LIMIT
}
#[unsafe(no_mangle)]
pub extern "C" fn valid_budget(n: f64) -> bool {
    (0.0..=100.).contains(&n) && n.trunc() == n
}

// All fields are little-endian f64 slots. Null readings are NaN, IDs
// are positive batch-local integers, and zero denotes a missing ID.
fn decode(data: &[u8]) -> Option<History> {
    let mut cells = data.chunks_exact(8);
    if !cells.remainder().is_empty() {
        return None;
    }
    let mut read = || {
        cells
            .next()
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
    };
    let optional = |n: f64| n.is_finite().then_some(n);
    let id = |n: f64| (n > 0.).then_some(n as Id);
    let since = optional(read()?);
    let ns = read()? as usize;
    let nr = read()? as usize;
    let na = read()? as usize;
    let ne = read()? as usize;
    let mut stages = Vec::new();
    let mut records = Vec::new();
    let mut answers = Vec::new();
    let mut existing = Vec::new();
    for _ in 0..ns {
        stages.push((read()? as Id, optional(read()?)));
    }
    for _ in 0..nr {
        records.push(Record {
            id: read()? as Id,
            task: read()? as Id,
            node: read()? as Id,
            status: read()? as u8,
            start: read()?,
            end: optional(read()?),
            visit: id(read()?),
            attempt: read()? as usize,
            human: read()? != 0.,
        });
    }
    for _ in 0..na {
        answers.push((id(read()?), id(read()?), optional(read()?)));
    }
    for _ in 0..ne {
        existing.push(Evidence {
            id: read()? as Id,
            task: read()? as Id,
            node: read()? as Id,
            end: read()?,
            success: read()? != 0.,
            duration: optional(read()?),
        });
    }
    if read().is_some() {
        return None;
    }
    Some(History {
        stages,
        records,
        answers,
        since,
        existing,
    })
}
fn run(method: u32, data: &[u8]) -> Option<Vec<u8>> {
    match method {
        0 => {
            PENDING.with_borrow_mut(|pending| *pending = None);
            let rows = plan(decode(data)?);
            PENDING.with_borrow_mut(|pending| *pending = Some(Box::new(rows)));
            page()
        }
        3 => page(),
        1 => serde_json::to_vec(&grade(serde_json::from_slice(data).ok()?)).ok(),
        2 => serde_json::to_vec(&summary(
            &serde_json::from_slice::<Vec<Option<f64>>>(data).ok()?,
        ))
        .ok(),
        _ => None,
    }
}
thread_local! { static BUFFER:std::cell::RefCell<Vec<u8>>=const{std::cell::RefCell::new(Vec::new())}; }
#[unsafe(no_mangle)]
pub extern "C" fn reserve(n: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|b| {
        b.resize(n, 0);
        b.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn evaluate(method: u32) -> usize {
    BUFFER.with_borrow_mut(|b| {
        *b = run(method, b).unwrap_or_default();
        b.len()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    BUFFER.with_borrow(|b| b.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proposal_and_page_boundaries() {
        assert!(proposal_match(true, true, LIMIT - 1));
        assert!(!proposal_match(true, true, LIMIT));
        assert!(!proposal_match(false, true, 0));
        assert!(page().is_none());
        let empty = [0u8; 40];
        assert_eq!(run(0, &empty).unwrap(), b"[]");
        assert!(!more());
        assert!(run(3, &[]).is_none());
    }
    #[test]
    fn malformed_rows_do_not_produce_writes() {
        assert!(decode(&[0; 39]).is_none());
        let mut header = vec![0; 40];
        assert!(decode(&header).is_some());
        header[16..24].copy_from_slice(&1f64.to_le_bytes());
        assert!(decode(&header).is_none());
    }
    #[test]
    fn coverage_and_missing_visits() {
        let g = grade(Input {
            success: true,
            ..Default::default()
        });
        assert_eq!(g.coverage, 0.);
        assert_eq!(g.score, None);
        assert_eq!(g.missing.len(), 3);
        assert_eq!(grade(Input::default()).score, Some(0.));
    }
    #[test]
    fn summary_takes_last_twenty_before_filtering() {
        let mut s = vec![Some(100.); 21];
        s[20] = None;
        s[1] = Some(5.);
        assert_eq!(summary(&s), (Some(95.), 19));
        assert_eq!(summary(&[None]), (None, 0));
        assert!(!valid_budget(1.2));
        assert!(valid_budget(100.));
    }
}
