//! Summarize each attempt once. Only dense numeric identifiers and counters
//! enter the guest, never task IDs, assessments, prompts or model labels.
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
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StepOutput {
    #[serde(flatten)]
    totals: Totals,
    attempts: usize,
    retained: bool,
    subagent_share: f64,
    rework_share: Option<f64>,
    unclassified_token_share: f64,
    models: Vec<(usize, Counts)>,
}
#[derive(Serialize)]
struct CellOutput {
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
fn summarize(mut data: &[u8]) -> Option<Summary> {
    let limit = data.len() / 8;
    let index = |x: f64| (x >= 0. && x.fract() == 0. && x < limit as f64).then_some(x as usize);
    let mut steps = Vec::<Step>::new();
    let mut cells = Vec::<Cell>::new();
    while !data.is_empty() {
        let (header, tail) = data.split_at_checked(64)?;
        let [step, cell, visit, task, redo, retained, known, n] = numbers(header);
        let (step, cell, visit, task) = (index(step)?, index(cell)?, index(visit)?, index(task)?);
        let (parts, rest) = tail.split_at_checked(index(n)?.checked_mul(80)?)?;
        data = rest;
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
        for row in parts.chunks_exact(80) {
            let [model, subagent, retry] = numbers(row);
            let part: Counts = numbers(&row[24..]);
            s.stats.update(part, retry, redo == 1.);
            c.stats.update(part, retry, redo == 1.);
            s.subagent += subagent;
            if redo < 0. {
                s.unclassified += part[HEAD]
            }
            // A model's display order is its first use within this step.
            let model = index(model)?;
            let pos = *s.model_ids.entry(model).or_insert_with(|| {
                s.models.push((model, [0.; 7]));
                s.models.len() - 1
            });
            add(&mut s.models[pos].1, part);
        }
    }
    let steps = steps
        .into_iter()
        .map(|s| {
            let total = s.stats.tokens[HEAD];
            StepOutput {
                totals: s.stats.output(),
                attempts: s.attempts,
                retained: s.retained,
                subagent_share: ratio(s.subagent, total),
                unclassified_token_share: ratio(s.unclassified, total),
                rework_share: (!s.unknown)
                    .then(|| s.redone.len() as f64 / s.stats.visits.len() as f64),
                models: s.models,
            }
        })
        .collect();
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
                totals,
                tasks: c.tasks.len(),
            }
        })
        .collect();
    coverage.visit_share =
        (coverage.visits > 0).then(|| coverage.known_visits as f64 / coverage.visits as f64);
    coverage.token_share = (coverage.tokens > 0.).then(|| coverage.known_tokens / coverage.tokens);
    Some(Summary {
        steps,
        cells,
        coverage,
    })
}
pub fn run(data: &[u8]) -> Option<Vec<u8>> {
    serde_json::to_vec(&summarize(data)?).ok()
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
        assert!(run(&packet(&[0.; 7])).is_none());
        assert!(run(&packet(&[0., 1., 0., 0., 0., 0., 0., 0.])).is_none());
        assert!(run(&packet(&[0., 0., 0., 0., 0., 0., 0., 1.])).is_none());
    }
}
