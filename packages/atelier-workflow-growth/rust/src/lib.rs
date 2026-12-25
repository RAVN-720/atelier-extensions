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
struct Baseline {
    task: Id,
    end: f64,
    duration: f64,
}

#[derive(Default)]
struct History {
    stages: BTreeMap<Id, Option<f64>>,
    records: Vec<Record>,
    answers: BTreeMap<(Id, Id), Vec<f64>>,
    since: Option<f64>,
    known: BTreeSet<Id>,
    history: BTreeMap<Id, Vec<Baseline>>,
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

fn candidate(r: &Record, stages: &BTreeMap<Id, Option<f64>>, known: &BTreeSet<Id>) -> bool {
    matches!(r.status, 1 | 2)
        && r.end.is_some_and(|end| end != 0.)
        && stages.contains_key(&r.node)
        && !known.contains(&r.id)
}

// Only candidates can emit a title. Preserve the original record index
// even when old records only contribute visit and intervention evidence.
#[unsafe(no_mangle)]
pub extern "C" fn needs_title(index: usize) -> bool {
    INPUT.with_borrow(|h| candidate(&h.records[index], &h.stages, &h.known))
}

// Own only the numeric input and running history while a page is being sent.
// Host inserts may perform another measurement, so each pass has its own guest.
fn plan(h: History) -> impl Iterator<Item = Snapshot> {
    let History {
        stages,
        mut answers,
        known,
        mut history,
        ..
    } = h;
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    let mut targets = Vec::new();
    for (index, r) in h.records.iter().enumerate() {
        if candidate(r, &stages, &known) {
            groups.entry((r.task, r.node)).or_default();
            targets.push(index);
        }
    }
    drop(known);
    for (index, r) in h.records.iter().enumerate() {
        if r.end.is_some()
            && let Some(group) = groups.get_mut(&(r.task, r.node))
        {
            group.push(index);
        }
    }
    answers.retain(|key, times| {
        if !groups.contains_key(key) {
            return false;
        }
        times.sort_unstable_by(f64::total_cmp);
        true
    });
    targets.into_iter().filter_map(move |index| {
        let r = &h.records[index];
        let end = r.end.filter(|v| *v != 0.)?;
        let budget = stages.get(&r.node)?.unwrap_or(1.);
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
            .filter(|e| e.task != r.task && e.end < end && seen.insert(e.task))
            .map(|e| e.duration)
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
        if let (true, Some(duration)) = (success, duration_ms) {
            node.push(Baseline {
                task: r.task,
                end,
                duration,
            });
        }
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

// Ingest rows directly. A historical backfill must never have both a complete
// serialized input and a decoded copy in linear memory. Every invocation owns
// its own instance, including while the insert callback re-enters this module.
thread_local! {
    static INPUT:std::cell::RefCell<History> = std::cell::RefCell::new(History::default());
}
fn optional(value: f64) -> Option<f64> {
    value.is_finite().then_some(value)
}
fn key(id: Id) -> Option<Id> {
    (id != 0).then_some(id)
}

#[unsafe(no_mangle)]
pub extern "C" fn begin(since: f64, records: usize) {
    PENDING.with_borrow_mut(|p| *p = None);
    INPUT.with_borrow_mut(|h| {
        *h = History {
            since: optional(since),
            records: Vec::with_capacity(records),
            ..History::default()
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn stage(id: Id, budget: f64) {
    INPUT.with_borrow_mut(|h| {
        h.stages.insert(id, optional(budget));
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn record(
    id: Id,
    task: Id,
    node: Id,
    done: bool,
    failed: bool,
    start: f64,
    end: f64,
    visit: Id,
    attempt: f64,
    human: bool,
) {
    INPUT.with_borrow_mut(|h| {
        h.records.push(Record {
            id,
            task,
            node,
            status: if done {
                1
            } else if failed {
                2
            } else {
                0
            },
            start,
            end: optional(end),
            visit: key(visit),
            attempt: attempt as usize,
            human,
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn answer(task: Id, node: Id, time: f64) {
    if let (Some(t), Some(n), Some(at)) = (key(task), key(node), optional(time)) {
        INPUT.with_borrow_mut(|h| h.answers.entry((t, n)).or_default().push(at))
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn prior(id: Id, task: Id, node: Id, end: f64, success: bool, duration: f64) {
    INPUT.with_borrow_mut(|h| {
        // Every earlier snapshot suppresses a duplicate insert, but failures
        // and missing durations can never contribute to another task's grade.
        h.known.insert(id);
        if let (true, Some(duration)) = (success, optional(duration)) {
            h.history.entry(node).or_default().push(Baseline {
                task,
                end,
                duration,
            });
        }
    })
}

// Only labels and layout cross this boundary. Text substitutions, including
// lone UTF-16 surrogates, remain in the JS host along with snapshot data.
const PROPOSAL: &str = r#"{
        "name":["優化：","source"],
        "title":["優化 ",["task","node","source"]],
        "notes":["來源 workflow: ","workflowId","\n來源 step: ",["nodeId","all"],"\n來源 task: ",["taskId","all"],"\n改善目標：","goal","\n評分規則 v1；注意力為介入次數，耗時為周轉時間。\n評分快照：\n","evidence"],
        "all":"全部",
        "stage":{
            "name":"分析與改善方案","role":"流程優化工程師",
            "goal":"Read the source task/workflow and the evidence in task notes. Diagnose execution efficiency, human intervention and retry/rework friction. Produce a concrete optimization proposal, verification plan and measurable before/after acceptance criteria. Save long reports under outputs/. Do not mutate the source workflow or production state. Any application of the proposal requires explicit user approval through the durable ask-user helper after presenting a reviewable proposal. Do not create another optimization task. Report the proposal path and evidence honestly.",
            "outputSchema":{"type":"object","additionalProperties":false,"required":["summary","proposalPath"],
            "properties":{"summary":{"type":"string"},"proposalPath":{"type":"string"}}}
        }
    }"#;
fn run(method: u32, data: &[u8]) -> Option<Vec<u8>> {
    match method {
        0 => {
            PENDING.with_borrow_mut(|pending| *pending = None);
            let rows = plan(INPUT.take());
            PENDING.with_borrow_mut(|pending| *pending = Some(Box::new(rows)));
            page()
        }
        3 => page(),
        4 => Some(PROPOSAL.as_bytes().to_vec()),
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
        let empty = [];
        assert_eq!(run(0, &empty).unwrap(), b"[]");
        assert!(!more());
        assert!(run(3, &[]).is_none());
    }
    #[test]
    fn streaming_input_resets_and_handles_missing_timings() {
        begin(0., 1);
        stage(1, f64::NAN);
        record(2, 3, 1, true, false, 0., 1., 0, 1., false);
        begin(0., 2);
        stage(1, f64::NAN);
        record(2, 3, 1, true, false, 0., f64::NAN, 0, 1., false);
        record(3, 3, 1, false, true, 0., 1., 0, 1., false);
        prior(4, 3, 1, 0., true, f64::NAN);
        answer(3, 1, 0.);
        let rows: serde_json::Value = serde_json::from_slice(&run(0, &[]).unwrap()).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["index"], 1);
        assert_eq!(rows[0]["interventions"], 1);
        assert_eq!(rows[0]["success"], false);
        assert_eq!(run(0, &[]).unwrap(), b"[]");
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

#[test]
fn target_identity_requires_a_new_completed_stage() {
    begin(0., 5);
    stage(3, 2.);
    for i in 0..5 {
        record(
            i + 1,
            1,
            if i == 4 { 9 } else { 3 },
            i != 3,
            false,
            1.,
            if i == 2 { 0. } else { 8. },
            1,
            1.,
            false,
        );
    }
    prior(1, 1, 3, 3., true, 2.);
    assert_eq!(
        (0..5).map(|i| needs_title(i)).collect::<Vec<_>>(),
        [false, true, false, false, false]
    );
}
