//! Summarize each attempt once. Only dense numeric identifiers and counters
//! enter the guest, never task IDs, assessments, prompts or model labels.
#[cfg(test)]
use super::numbers;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

type Counts = [f64; 7];
const HEAD: usize = 6;
fn add(total: &mut Counts, part: Counts) {
    for (n, p) in total.iter_mut().zip(part) {
        *n += p
    }
}
fn ratio(n: f64, d: f64) -> f64 {
    if d > 0. { n / d } else { 0. }
}

#[derive(Default)]
struct Stats {
    visits: BTreeSet<usize>,
    tokens: Counts,
    retry: f64,
    rework: f64,
}
impl Stats {
    fn update(&mut self, part: Counts, retry: f64, redo: bool) {
        add(&mut self.tokens, part);
        self.retry += retry;
        if redo {
            self.rework += part[HEAD]
        }
    }
    fn output(&self) -> Totals {
        let visits = self.visits.len();
        let total = self.tokens[HEAD];
        Totals {
            visits,
            per_visit: self
                .tokens
                .map(|n| (n / (visits as f64)).round_ties_positive()),
            rework_token_share: ratio(self.rework, total),
            retry_token_share: ratio(self.retry, total),
        }
    }
}
// Math.round on the host rounds negative ties toward positive infinity.
trait HostRound {
    fn round_ties_positive(self) -> Self;
}
impl HostRound for f64 {
    fn round_ties_positive(self) -> Self {
        if self.fract() == -0.5 {
            self.ceil()
        } else {
            self.round()
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    visits: usize,
    per_visit: Counts,
    rework_token_share: f64,
    retry_token_share: f64,
}
#[derive(Default)]
struct Step {
    stats: Stats,
    redone: BTreeSet<usize>,
    unknown: bool,
    retained: bool,
    rejections: Option<f64>,
    attempts: usize,
    subagent: f64,
    unclassified: f64,
    model_ids: BTreeMap<usize, usize>,
    models: Vec<(usize, Counts)>,
}
#[derive(Default)]
struct Cell {
    stats: Stats,
    tasks: BTreeSet<usize>,
    known: bool,
    dimensions: [Option<f64>; 2],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StepOutput {
    slot: usize,
    thin: bool,
    #[serde(flatten)]
    totals: Totals,
    attempts: usize,
    rejection_rate: Option<f64>,
    subagent_share: f64,
    rework_share: Option<f64>,
    unclassified_token_share: f64,
    models: Vec<(usize, Counts)>,
}
#[derive(Serialize)]
struct CellOutput {
    complexity: Option<f64>,
    workload: Option<f64>,
    thin: bool,
    #[serde(flatten)]
    totals: Totals,
    tasks: usize,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Coverage {
    visits: usize,
    known_visits: usize,
    tokens: f64,
    known_tokens: f64,
    visit_share: Option<f64>,
    token_share: Option<f64>,
}
#[derive(Serialize)]
struct Summary {
    steps: Vec<StepOutput>,
    cells: Vec<CellOutput>,
    coverage: Coverage,
}
// Retain only the compact token counters linking a record to its attempts.
// A retained record can be referenced by several visits. Linked indices keep
// source order even when two models on the same record are not adjacent.
struct Usage {
    model: usize,
    subagent: f64,
    retry: f64,
    counts: Counts,
    next: usize,
}
#[derive(Default)]
struct Report {
    routes: crate::routes::Routes,
    steps: Vec<Step>,
    cells: Vec<Cell>,
    records: Vec<(usize, usize)>,
    usage: Vec<Usage>,
}
impl Report {
    fn push(&mut self, id: usize, part: Usage) -> Option<()> {
        let index = self.usage.len();
        if id == self.records.len() {
            self.records.push((index, index));
        } else {
            let (_, tail) = self.records.get_mut(id)?;
            self.usage[*tail].next = index;
            *tail = index;
        }
        self.usage.push(part);
        Some(())
    }

    fn attempt(
        &mut self,
        record: Option<usize>,
        [step, cell, visit, task]: [usize; 4],
        redo: f64,
        retained: f64,
        known: f64,
    ) -> Option<()> {
        let Self {
            steps,
            cells,
            records,
            usage,
            ..
        } = self;
        // IDs are assigned in insertion order, so a missing ID is malformed.
        if step == steps.len() {
            steps.push(Step::default())
        }
        if cell == cells.len() {
            cells.push(Cell::default())
        }
        let s = steps.get_mut(step)?;
        let c = cells.get_mut(cell)?;
        s.stats.visits.insert(visit);
        c.stats.visits.insert(visit);
        c.tasks.insert(task);
        c.known = known != 0.;
        s.attempts += 1;
        s.retained |= retained != 0.;
        s.unknown |= redo < 0.;
        if redo == 1. {
            s.redone.insert(visit);
        }
        let mut next = match record {
            Some(id) => records.get(id)?.0,
            None => usize::MAX,
        };
        while next != usize::MAX {
            let Usage {
                model,
                subagent,
                retry,
                counts: part,
                next: link,
            } = usage[next];
            next = link;
            s.stats.update(part, retry, redo == 1.);
            c.stats.update(part, retry, redo == 1.);
            s.subagent += subagent;
            if redo < 0. {
                s.unclassified += part[HEAD]
            }
            // A model's display order is its first use within this step.
            let pos = *s.model_ids.entry(model).or_insert_with(|| {
                s.models.push((model, [0.; 7]));
                s.models.len() - 1
            });
            add(&mut s.models[pos].1, part);
        }
        Some(())
    }

    fn finish(self) -> Option<Summary> {
        let Self { steps, cells, .. } = self;
        let mut steps: Vec<_> = steps
            .into_iter()
            .enumerate()
            .map(|(slot, s)| {
                let total = s.stats.tokens[HEAD];
                StepOutput {
                    slot,
                    thin: s.stats.visits.len() < super::THIN,
                    totals: s.stats.output(),
                    attempts: s.attempts,
                    rejection_rate: s
                        .rejections
                        .filter(|_| !s.retained)
                        .map(|n| n / s.stats.visits.len() as f64),
                    subagent_share: ratio(s.subagent, total),
                    unclassified_token_share: ratio(s.unclassified, total),
                    rework_share: (!s.unknown)
                        .then(|| s.redone.len() as f64 / s.stats.visits.len() as f64),
                    models: s.models,
                }
            })
            .collect();
        // Stable discovery order breaks ties, matching the browser report.
        steps.sort_by(|a, b| {
            b.totals
                .rework_token_share
                .partial_cmp(&a.totals.rework_token_share)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut coverage = Coverage::default();
        let cells = cells
            .into_iter()
            .map(|c| {
                let totals = c.stats.output();
                coverage.visits += totals.visits;
                coverage.tokens += c.stats.tokens[HEAD];
                if c.known {
                    coverage.known_visits += totals.visits;
                    coverage.known_tokens += c.stats.tokens[HEAD];
                }
                CellOutput {
                    complexity: c.dimensions[0],
                    workload: c.dimensions[1],
                    totals,
                    thin: c.tasks.len() < super::THIN,
                    tasks: c.tasks.len(),
                }
            })
            .collect();
        coverage.visit_share =
            (coverage.visits > 0).then(|| coverage.known_visits as f64 / coverage.visits as f64);
        coverage.token_share =
            (coverage.tokens > 0.).then(|| coverage.known_tokens / coverage.tokens);
        Some(Summary {
            steps,
            cells,
            coverage,
        })
    }
}

thread_local! {
    static REPORT: std::cell::RefCell<Report> = std::cell::RefCell::new(Report::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn step_usage(
    record: usize,
    model: usize,
    subagent: f64,
    retry: f64,
    requests: f64,
    input: f64,
    write: f64,
    cached: f64,
    output: f64,
    reasoning: f64,
    headline: f64,
) -> bool {
    REPORT.with_borrow_mut(|report| {
        report
            .push(
                record,
                Usage {
                    model,
                    subagent,
                    retry,
                    counts: [requests, input, write, cached, output, reasoning, headline],
                    next: usize::MAX,
                },
            )
            .is_some()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn assignment(task: u32, node: u32, record: u32, visit: u32, vector: u32) {
    REPORT.with_borrow_mut(|r| r.routes.assign(task, node, record, visit, vector));
}

#[unsafe(no_mangle)]
pub extern "C" fn profile(task: u32, node: u32, vector: u32) {
    REPORT.with_borrow_mut(|r| r.routes.profile(task, node, vector));
}

#[unsafe(no_mangle)]
pub extern "C" fn saved_vector(task: u32, node: u32, record: u32, visit: u32) -> f64 {
    REPORT.with_borrow(|r| r.routes.lookup(task, node, record, visit))
}

#[unsafe(no_mangle)]
pub extern "C" fn remember_vector(
    task: u32,
    saved: u32,
    complexity: f64,
    workload: f64,
    present: u32,
) -> u32 {
    REPORT.with_borrow_mut(|r| {
        r.routes
            .remember(task, saved, complexity, workload, present)
    })
}

// One synchronous result: success plus which display labels the host should keep.
#[unsafe(no_mangle)]
pub extern "C" fn step_attempt(
    record: usize,
    workflow: u32,
    node: u32,
    visit: u32,
    task: u32,
    slot: u32,
    redo: f64,
    retained: f64,
    rejections: f64,
) -> u32 {
    REPORT.with_borrow_mut(|report| {
        let Some(dimensions) = report.routes.dimensions(slot) else {
            return 0;
        };
        // Preserve the original Wasm i32 grouping of legacy host values.
        // Labels retain the first raw pair for each group.
        let [complexity, workload] =
            dimensions.map(|x| x.unwrap_or_default().trunc().rem_euclid(4_294_967_296.) as u32);
        let (step, cell) = report.routes.group(workflow, node, complexity, workload);
        let step_label = step == report.steps.len();
        let cell_label = cell == report.cells.len();
        let known = if complexity != 0 && workload != 0 {
            1.
        } else {
            0.
        };
        if report
            .attempt(
                record.checked_sub(1),
                [step, cell, visit as usize, task as usize],
                redo,
                retained,
                known,
            )
            .is_none()
        {
            return 0;
        }
        if step_label && rejections.is_finite() {
            report.steps[step].rejections = Some(rejections);
        }
        if cell_label {
            report.cells[cell].dimensions = dimensions;
        }
        1 | (u32::from(step_label) << 1) | (u32::from(cell_label) << 2)
    })
}
#[cfg(test)]
fn summarize(mut data: &[u8]) -> Option<Summary> {
    let limit = data.len() / 8;
    let index = |x: f64| (x >= 0. && x.fract() == 0. && x < limit as f64).then_some(x as usize);
    let mut report = Report::default();
    while !data.is_empty() {
        let (header, tail) = data.split_at_checked(64)?;
        let [step, cell, visit, task, redo, retained, known, n] = numbers(header);
        let (step, cell, visit, task) = (index(step)?, index(cell)?, index(visit)?, index(task)?);
        let (parts, rest) = tail.split_at_checked(index(n)?.checked_mul(80)?)?;
        data = rest;
        let record = report.records.len();
        for row in parts.chunks_exact(80) {
            let [model, subagent, retry] = numbers(row);
            report.push(
                record,
                Usage {
                    model: index(model)?,
                    subagent,
                    retry,
                    counts: numbers(&row[24..]),
                    next: usize::MAX,
                },
            )?;
        }
        report.attempt(
            (!parts.is_empty()).then_some(record),
            [step, cell, visit, task],
            redo,
            retained,
            known,
        )?;
    }
    report.finish()
}
pub fn run(data: &[u8]) -> Option<Vec<u8>> {
    if !data.is_empty() {
        return None;
    }
    let summary = REPORT.with_borrow_mut(|report| std::mem::take(report).finish())?;
    serde_json::to_vec(&summary).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn packet(data: &[f64]) -> Vec<u8> {
        data.iter().flat_map(|v| v.to_le_bytes()).collect()
    }
    #[test]
    fn retries_share_visits_and_keep_first_model_order() {
        let mut input = Vec::new();
        for (visit, redo, model, headline) in
            [(0., 1., 1., 4.), (0., 1., 0., 6.), (1., -1., 1., 5.)]
        {
            input.extend([
                0., 0., visit, 0., redo, 0., 1., 1., model, 0., 0., 1., 0., 0., 0., 0., 0.,
                headline,
            ])
        }
        let summary = summarize(&packet(&input)).unwrap();
        let s = &summary.steps[0];
        assert_eq!(s.attempts, 3);
        assert_eq!(s.totals.visits, 2);
        assert_eq!(s.totals.per_visit[HEAD], 8.);
        assert_eq!(s.models[0].0, 1);
        assert_eq!(s.models[0].1[HEAD], 9.);
        assert_eq!(s.rework_share, None);
        assert_eq!(s.totals.rework_token_share, 10. / 15.);
        assert_eq!(summary.cells[0].tasks, 1);
        assert_eq!(summary.coverage.known_visits, 2);
    }
    #[test]
    fn no_cost_and_malformed_inputs() {
        let x = summarize(&packet(&[0.; 8])).unwrap();
        assert_eq!(x.coverage.token_share, None);
        assert_eq!(x.coverage.visit_share, Some(0.));
        assert!(summarize(&packet(&[0.; 7])).is_none());
        assert!(run(&packet(&[0.; 8])).is_none());
        assert!(summarize(&packet(&[0., 1., 0., 0., 0., 0., 0., 0.])).is_none());
        assert!(summarize(&packet(&[0., 0., 0., 0., 0., 0., 0., 1.])).is_none());
    }

    #[test]
    fn rates_use_distinct_visits_and_any_retained_attempt_hides_the_rate() {
        let slot = remember_vector(1, 0, 2., 1., 3);
        assert_eq!(step_attempt(0, 1, 1, 1, 1, 0, 0., 0., 1.), 0);
        for (node, visit, retained) in [(1, 1, 0.), (1, 1, 0.), (1, 2, 0.), (2, 3, 0.), (2, 4, 1.)]
        {
            assert_ne!(
                step_attempt(0, 1, node, visit, 1, slot, 0., retained, 1.),
                0
            );
        }
        let report = REPORT.with_borrow_mut(std::mem::take).finish().unwrap();
        assert_eq!(report.steps[0].rejection_rate, Some(0.5));
        assert_eq!(report.steps[1].rejection_rate, None);
    }

    #[test]
    fn streaming_parts_support_nonadjacent_and_repeated_records() {
        assert!(!step_usage(2, 0, 0., 0., 0., 0., 0., 0., 0., 0., 0.));
        for (record, model, count) in [(0, 1, 4.), (1, 2, 3.), (0, 0, 6.)] {
            assert!(step_usage(
                record, model, 0., 0., 1., 0., 0., 0., 0., 0., count
            ));
        }
        let slot = remember_vector(3, 0, 1., 1., 3);
        for (visit, record) in [(0, 1), (1, 1), (2, 0), (3, 2)] {
            assert_eq!(
                step_attempt(record, 1, 2, visit, 3, slot, 0., 0., f64::NAN),
                if visit == 0 { 7 } else { 1 }
            );
        }
        let mut packet_data = vec![];
        for visit in [0., 1.] {
            packet_data.extend([
                0., 0., visit, 0., 0., 0., 1., 2., 1., 0., 0., 1., 0., 0., 0., 0., 0., 4., 0., 0.,
                0., 1., 0., 0., 0., 0., 0., 6.,
            ]);
        }
        packet_data.extend([
            0., 0., 2., 0., 0., 0., 1., 0., 0., 0., 3., 0., 0., 0., 1., 1., 2., 0., 0., 1., 0., 0.,
            0., 0., 0., 3.,
        ]);
        let mut expected = summarize(&packet(&packet_data)).unwrap();
        expected.cells[0].complexity = Some(1.);
        expected.cells[0].workload = Some(1.);
        assert_eq!(run(&[]).unwrap(), serde_json::to_vec(&expected).unwrap());
        assert_eq!(
            run(&[]).unwrap(),
            serde_json::to_vec(&Report::default().finish().unwrap()).unwrap()
        );
    }
}
