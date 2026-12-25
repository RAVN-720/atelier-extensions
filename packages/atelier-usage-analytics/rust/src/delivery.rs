//! The host groups the request ledger by delivered task, lane and model.
//! Work units have a unique task_id. Consume each task's adjacent parts once
//! per dimension so distinct task counts need no per-bucket set of IDs.
#[cfg(test)]
use super::numbers;
use serde::Serialize;

type Counts = [f64; 7];
const HEADLINE: usize = 6;
fn add(total: &mut Counts, values: Counts) {
    for (a, b) in total.iter_mut().zip(values) {
        *a += b;
    }
}
#[derive(Default)]
struct Bucket {
    tasks: usize,
    points: f64,
    tokens: Counts,
    latest: usize,
}
#[derive(Default)]
struct Delivery {
    tasks: usize,
    totals: Counts,
    points: f64,
    buckets: Vec<Bucket>,
    order: [Vec<usize>; 4],
    // Model totals are independent of credit. Even a cache-only row
    // belongs to the recorded model, while its credit goes to unknown.
    models: std::collections::BTreeMap<usize, Counts>,
}
type DisplayGroup<'a> = (usize, usize, f64, &'a Counts, f64, Option<f64>, bool);
#[derive(Serialize)]
struct Summary<'a> {
    tasks: usize,
    totals: Counts,
    points: f64,
    models: &'a std::collections::BTreeMap<usize, Counts>,
    groups: Vec<DisplayGroup<'a>>,
}

impl Delivery {
    fn summary(&self) -> Summary<'_> {
        let mut groups: Vec<_> = self
            .order
            .iter()
            .flatten()
            .map(|&id| {
                let bucket = &self.buckets[id];
                let headline = bucket.tokens[HEADLINE];
                let rate = (headline > 0.).then(|| bucket.points / (headline / 1e6));
                (
                    id,
                    bucket.tasks,
                    bucket.points,
                    &bucket.tokens,
                    headline / bucket.tasks as f64,
                    rate,
                    bucket.tasks < super::THIN,
                )
            })
            .collect();
        // Stable ties preserve dimension order and then first appearance,
        // including cache-only groups with no points-per-token denominator.
        groups.sort_by(|a, b| {
            a.6.cmp(&b.6).then_with(|| {
                b.5.unwrap_or(-1.)
                    .partial_cmp(&a.5.unwrap_or(-1.))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
        });
        Summary {
            tasks: self.tasks,
            totals: self.totals,
            points: self.points,
            models: &self.models,
            groups,
        }
    }
}

impl Delivery {
    fn credit(&mut self, dimension: usize, id: usize, task: usize, points: f64, counts: Counts) {
        if id >= self.buckets.len() {
            self.buckets.resize_with(id + 1, Bucket::default);
        }
        let bucket = &mut self.buckets[id];
        if bucket.tasks == 0 {
            self.order[dimension].push(id);
        }
        if bucket.latest != task {
            bucket.latest = task;
            bucket.tasks += 1;
        }
        bucket.points += points;
        add(&mut bucket.tokens, counts);
    }
}

#[derive(Clone, Copy)]
struct Part {
    lane: usize,
    model: usize,
    counts: Counts,
}

#[derive(Default)]
struct Report {
    parts: Vec<Vec<Part>>,
    output: Delivery,
    rows: usize,
}

impl Report {
    // The SQL group order for requests can differ from the credit order.
    // Consume the first in insertion order for model totals, then iterate
    // each task's own parts in the same order when awarding credit.
    fn push(&mut self, id: usize, part: Part) -> Option<()> {
        if id == self.parts.len() {
            self.parts.push(Vec::new());
        }
        self.parts.get_mut(id)?.push(part);
        add(
            self.output.models.entry(part.model).or_default(),
            part.counts,
        );
        self.rows += 1;
        Some(())
    }

    fn task(&mut self, id: Option<usize>, points: f64, tier: usize, project: usize) -> Option<()> {
        let rows = match id {
            Some(id) => self.parts.get(id)?.as_slice(),
            None => &[],
        };
        self.output.tasks += 1;
        let ordinal = self.output.tasks;
        // Metadata has two reserved buckets and at most two per task or row.
        let limit = 2 + 2 * (self.rows + ordinal);
        if tier >= limit || project >= limit {
            return None;
        }
        let mut whole = Counts::default();
        for row in rows {
            add(&mut whole, row.counts);
        }
        let output = &mut self.output;
        output.points += points;
        add(&mut output.totals, whole);
        output.credit(0, tier, ordinal, points, whole);
        output.credit(1, project, ordinal, points, whole);
        if whole[HEADLINE] == 0. {
            output.credit(2, 0, ordinal, points, whole);
            output.credit(3, 1, ordinal, points, whole);
        } else {
            for row in rows {
                if row.lane >= limit || row.model >= limit {
                    return None;
                }
                let share = points * row.counts[HEADLINE] / whole[HEADLINE];
                output.credit(2, row.lane, ordinal, share, row.counts);
                output.credit(3, row.model, ordinal, share, row.counts);
            }
        }
        Some(())
    }
}

thread_local! {
    static REPORT: std::cell::RefCell<Report> = std::cell::RefCell::new(Report::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn delivery_usage(
    task: usize,
    lane: usize,
    model: usize,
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
                task,
                Part {
                    lane,
                    model,
                    counts: [requests, input, write, cached, output, reasoning, headline],
                },
            )
            .is_some()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn delivery_task(task: usize, points: f64, tier: usize, project: usize) -> bool {
    REPORT.with_borrow_mut(|report| {
        report
            .task(task.checked_sub(1), points, tier, project)
            .is_some()
    })
}

#[cfg(test)]
fn summarize(mut data: &[u8]) -> Option<Delivery> {
    let limit = data.len() / 8 + 2;
    let index = |x: f64| (x >= 0. && x.fract() == 0. && x < limit as f64).then_some(x as usize);
    let mut report = Report::default();
    while !data.is_empty() {
        let (head, tail) = data.split_at_checked(32)?;
        let [points, tier, project, length] = numbers(head);
        let (rows, rest) = tail.split_at_checked(index(length)?.checked_mul(9 * 8)?)?;
        data = rest;
        let id = report.parts.len();
        for row in rows.chunks_exact(9 * 8) {
            let [lane, model] = numbers(&row[..16]);
            report.push(
                id,
                Part {
                    lane: index(lane)?,
                    model: index(model)?,
                    counts: numbers(&row[16..]),
                },
            )?;
        }
        report.task(
            (!rows.is_empty()).then_some(id),
            points,
            index(tier)?,
            index(project)?,
        )?;
    }
    Some(report.output)
}

pub fn run() -> Option<Vec<u8>> {
    let output = REPORT.with_borrow_mut(|report| std::mem::take(report).output);
    serde_json::to_vec(&output.summary()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bytes(v: &[f64]) -> Vec<u8> {
        v.iter().flat_map(|x| x.to_le_bytes()).collect()
    }
    #[test]
    fn repeated_lane_counts_once_and_splits_points() {
        let data = bytes(&[
            8., 2., 3., 2., 4., 5., 1., 10., 0., 1., 0., 0., 10., 4., 6., 1., 30., 0., 2., 0., 0.,
            30., 3., 2., 3., 0.,
        ]);
        let s = summarize(&data).unwrap();
        assert_eq!(s.points, 11.);
        assert_eq!(s.buckets[4].tasks, 1);
        assert_eq!(s.buckets[4].points, 8.);
        assert_eq!(s.buckets[5].points, 2.);
        assert_eq!(s.buckets[6].points, 6.);
        assert_eq!(s.order[2], [4, 0]);
        assert_eq!(s.order[3], [5, 6, 1]);
    }
    #[test]
    fn empty_and_cache_only() {
        assert!(summarize(&[]).unwrap().buckets.is_empty());
        let data = bytes(&[4., 2., 3., 1., 4., 5., 1., 0., 0., 12., 0., 0., 0.]);
        let s = summarize(&data).unwrap();
        assert_eq!(s.buckets[0].tokens[3], 12.);
        assert_eq!(s.buckets[1].points, 4.);
        assert!(summarize(&data[..data.len() - 1]).is_none());
    }
    #[test]
    fn model_totals_are_independent_of_credit_order() {
        let mut report = Report::default();
        let p = |n| Part {
            lane: 2,
            model: 3,
            counts: [1., n, 0., 4., 0., 0., n],
        };
        assert!(report.push(1, p(5.)).is_none());
        report.push(0, p(2.)).unwrap();
        report.push(1, p(0.)).unwrap();
        report.push(0, p(5.)).unwrap();
        report.task(Some(1), 1., 4, 5).unwrap();
        report.task(Some(0), 2., 4, 5).unwrap();
        report.task(None, 3., 4, 5).unwrap();
        let out = report.output;
        assert_eq!(out.order[2], [0, 2]);
        assert_eq!(out.buckets[3].tasks, 1);
        assert_eq!(out.buckets[1].points, 4.);
        assert_eq!(out.models[&3][3], 12.);
        assert_eq!(out.models[&3][HEADLINE], 7.);
    }
}

#[test]
fn display_groups_are_stable_and_use_distinct_task_counts() {
    let mut report = Report::default();
    for ordinal in 0..5 {
        report.task(None, ordinal as f64, 2, 3).unwrap();
    }
    report.task(None, 1., 4, 5).unwrap();
    let summary = report.output.summary();
    assert_eq!(summary.tasks, 6);
    assert_eq!(
        summary.groups.iter().map(|g| g.0).collect::<Vec<_>>(),
        [2, 3, 0, 1, 4, 5]
    );
    assert_eq!(summary.groups[0].4, 0.);
    assert_eq!(summary.groups[0].5, None);
    assert!(!summary.groups[0].6 && summary.groups[4].6);
}
