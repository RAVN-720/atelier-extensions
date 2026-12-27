use super::horizons::{DAY, ELIGIBLE, PEERS, ROLLING};
use serde::Serialize;
use std::cell::RefCell;

const K: usize = 8;
const COMPLETED: usize = 20;
const ACTIVE: usize = 10;

// The host keeps labels and opaque task identifiers. Only the bounded
// list of displayed overruns needs numeric detail, regardless of the
// number of stage records in the source cursor.
thread_local! {
    static DETAIL: RefCell<[[f64;4]; COMPLETED + ACTIVE]> = const { RefCell::new([[0.;4]; COMPLETED + ACTIVE]) };
}

#[unsafe(no_mangle)]
pub extern "C" fn record_detail(
    slot: usize,
    rework: f64,
    retry: f64,
    unknown: f64,
    cost: f64,
) -> bool {
    DETAIL.with_borrow_mut(|rows| {
        let Some(row) = rows.get_mut(slot) else {
            return false;
        };
        row[0] += rework;
        row[1] += retry;
        row[2] += unknown;
        if cost > row[3] {
            row[3] = cost;
            true
        } else {
            false
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn details() -> *const f64 {
    DETAIL.with_borrow(|rows| rows.as_ptr().cast())
}

#[test]
fn separate_slots_and_keep_the_first_step_at_a_tie() {
    assert!(record_detail(0, 2., 3., 4., 5.));
    assert!(!record_detail(0, 1., 1., 2., 5.));
    assert!(!record_detail(0, 0., 1., 2., 0.));
    assert!(record_detail(COMPLETED + ACTIVE - 1, 7., 8., 9., 10.));
    assert!(!record_detail(COMPLETED + ACTIVE, 1., 1., 1., 1.));
    DETAIL.with_borrow(|rows| {
        assert_eq!(rows[0], [3., 5., 8., 5.]);
        assert_eq!(rows[COMPLETED + ACTIVE - 1], [7., 8., 9., 10.]);
    })
}

struct Sample {
    // Arrival order during ingestion, then remapped to stable host locale order.
    id: usize,
    project: usize,
    workflow: usize,
    points: f64,
    created: f64,
    assessed: f64,
    credited: f64,
    last: f64,
    actual: f64,
    dimensions: [u8; 4],
}
impl Sample {
    fn valid(&self) -> bool {
        self.created > 0.
            && self.assessed >= self.created
            && (self.credited.is_nan() || self.assessed < self.credited)
            && self.points == 1. + f64::from(self.dimensions.iter().sum::<u8>())
    }
    fn distance(&self, s: &Self) -> u8 {
        (self.points - s.points).abs() as u8
            + 2 * u8::from(self.project != s.project)
            + 2 * u8::from(self.workflow != s.workflow)
            + self
                .dimensions
                .iter()
                .zip(s.dimensions)
                .map(|(a, b)| a.abs_diff(b))
                .sum::<u8>()
    }
}

fn median(values: &mut [f64]) -> f64 {
    let mid = values.len() / 2;
    let even = values.len() % 2 == 0;
    let (left, v, _) = values.select_nth_unstable_by(mid, f64::total_cmp);
    if even {
        (*v + left.iter().copied().reduce(f64::max).unwrap()) / 2.
    } else {
        *v
    }
}

struct Prediction {
    baseline: f64,
    expected: f64,
    calibrated_points: f64,
    samples: usize,
}

struct History<'a> {
    rows: Vec<&'a Sample>,
    rates: Vec<f64>,
}
impl<'a> History<'a> {
    fn new(samples: &'a [Sample]) -> Self {
        let mut rows: Vec<_> = samples
            .iter()
            .filter(|s| s.credited.is_finite() && s.actual > 0. && s.valid())
            .collect();
        rows.sort_by(|a, b| a.credited.total_cmp(&b.credited));
        Self {
            rows,
            rates: vec![],
        }
    }
    fn forecast(&mut self, t: &Sample) -> Option<Prediction> {
        if !t.valid() {
            return None;
        }
        let lo = self
            .rows
            .partition_point(|r| r.credited < t.created - PEERS);
        let hi = self.rows.partition_point(|r| r.credited < t.created);
        self.rates.clear();
        let mut peers = Vec::with_capacity(K + 1);
        for &s in &self.rows[lo..hi] {
            if s.id == t.id || s.last >= t.created {
                continue;
            }
            self.rates.push(s.actual / s.points);
            let dist = t.distance(s);
            let pos = peers.partition_point(|(d, r): &(u8, &Sample)| {
                d.cmp(&dist)
                    .then(s.credited.total_cmp(&r.credited))
                    .then(r.id.cmp(&s.id))
                    .is_le()
            });
            if pos < K {
                peers.insert(pos, (dist, s));
                peers.truncate(K)
            }
        }
        if self.rates.len() < 10 {
            return None;
        }
        let global = median(&mut self.rates);
        let mut nearby: [f64; K] = std::array::from_fn(|i| peers[i].1.actual / peers[i].1.points);
        let rate = (median(&mut nearby) + global) / 2.;
        Some(Prediction {
            baseline: (t.points * global).round(),
            expected: (t.points * rate).round(),
            calibrated_points: t.points * rate / global,
            samples: K,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    task_id: usize,
    points: f64,
    calibrated_points: f64,
    samples: usize,
    expected: f64,
    actual: f64,
    excess: f64,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    evaluated: usize,
    active_evaluated: usize,
    actual: f64,
    expected: f64,
    wape: Option<f64>,
    baseline_wape: Option<f64>,
    overruns: usize,
    active_overruns: usize,
    rows: Vec<Row>,
    active: Vec<Row>,
}
fn calibrate(samples: &[Sample], from: f64, to: f64) -> Report {
    let mut r = Report::default();
    let mut history = History::new(samples);
    let (mut error, mut baseline) = (0., 0.);
    for s in samples {
        if s.created < to - ELIGIBLE
            || s.credited < from
            || s.credited > to
            || s.actual <= 0.
            || s.last > to
            || s.assessed > to
        {
            continue;
        }
        let Some(p) = history.forecast(s) else {
            continue;
        };
        let (list, count, limit) = if s.credited.is_nan() {
            r.active_evaluated += 1;
            (&mut r.active, &mut r.active_overruns, ACTIVE)
        } else {
            r.evaluated += 1;
            r.actual += s.actual;
            r.expected += p.expected;
            error += (s.actual - p.expected).abs();
            baseline += (s.actual - p.baseline).abs();
            (&mut r.rows, &mut r.overruns, COMPLETED)
        };
        let excess = s.actual - p.expected;
        if excess <= 0. {
            continue;
        }
        *count += 1;
        let pos = list.partition_point(|item| {
            item.excess > excess || (item.excess == excess && item.task_id <= s.id)
        });
        if pos < limit {
            list.insert(
                pos,
                Row {
                    task_id: s.id,
                    points: s.points,
                    calibrated_points: p.calibrated_points,
                    samples: p.samples,
                    expected: p.expected,
                    actual: s.actual,
                    excess,
                },
            );
            list.truncate(limit)
        }
    }
    if r.evaluated >= 5 {
        r.wape = Some(error / r.actual);
        r.baseline_wape = Some(baseline / r.actual)
    }
    r
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Day {
    at: f64,
    points: f64,
    tokens: f64,
    tasks: usize,
    per_point: Option<f64>,
}
// Each report owns one instance. Keep only valid numeric samples and
// the rolling day buckets. There is no second copy of the cursor rows.
thread_local! {
    static SAMPLES: RefCell<Vec<Sample>> = const { RefCell::new(Vec::new()) };
    static DAYS: RefCell<Option<Vec<Day>>> = const { RefCell::new(None) };
}

#[unsafe(no_mangle)]
pub extern "C" fn sample(
    id: usize,
    project: usize,
    workflow: usize,
    points: f64,
    created: f64,
    assessed: f64,
    credited: f64,
    last: f64,
    actual: f64,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
) -> bool {
    let dims = [a, b, c, d];
    if !dims
        .iter()
        .all(|&x| (0.0..=2.).contains(&x) && x.fract() == 0.)
    {
        return false;
    }
    let row = Sample {
        id,
        project,
        workflow,
        points,
        created,
        assessed,
        credited,
        last,
        actual,
        dimensions: dims.map(|x| x as u8),
    };
    if !row.valid() {
        return false;
    }
    SAMPLES.with_borrow_mut(|v| v.push(row));
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn begin_trend(days: f64, to: f64) -> bool {
    let days = days as usize;
    if days > 366 {
        return false;
    }
    let first = to - (days as f64 - 1.) * DAY;
    DAYS.set(Some(
        (0..days)
            .map(|i| Day {
                at: first + i as f64 * DAY,
                ..Default::default()
            })
            .collect(),
    ));
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn delivery_day(at: f64, points: f64, tokens: f64) {
    DAYS.with_borrow_mut(|state| {
        let Some(windows) = state else {
            return;
        };
        let begin = windows.partition_point(|d| d.at < at);
        for d in windows[begin..]
            .iter_mut()
            .take_while(|d| at > d.at - ROLLING)
        {
            d.tokens += tokens;
            d.points += points;
            d.tasks += usize::from(points > 0.);
        }
    })
}

pub(super) fn run(method: u32, data: &[u8]) -> Option<Vec<u8>> {
    if method == 5 && data.is_empty() {
        let mut windows = DAYS.take()?;
        for d in &mut windows {
            d.per_point =
                (d.tasks >= 5 && d.points > 0. && d.tokens > 0.).then(|| d.tokens / d.points);
        }
        return serde_json::to_vec(&windows).ok();
    }
    let mut rows = SAMPLES.take();
    let (header, ranks) = data.split_at_checked(16)?;
    let [from, to] = super::numbers(header);
    if ranks.len() % 4 != 0 {
        return None;
    }
    for row in &mut rows {
        let offset = row.id.checked_mul(4)?;
        let rank = u32::from_le_bytes(ranks.get(offset..)?.get(..4)?.try_into().ok()?) as usize;
        if rank >= ranks.len() / 4 {
            return None;
        }
        row.id = rank;
    }
    if method != 4 {
        return None;
    }
    serde_json::to_vec(&calibrate(&rows, from, to)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: f64 = DAY * 100.;
    fn target(id: usize, actual: f64) -> Sample {
        Sample {
            id,
            created: NOW - DAY,
            assessed: NOW - 500.,
            credited: NOW,
            last: NOW - 50.,
            project: 1,
            workflow: 1,
            points: 5.,
            dimensions: [1; 4],
            actual,
        }
    }
    fn prior(i: usize) -> Sample {
        Sample {
            project: if i < 8 { 1 } else { 2 },
            created: NOW - 8. * DAY,
            assessed: NOW - 7. * DAY,
            credited: NOW - 5. * DAY,
            last: NOW - 6. * DAY,
            ..target(i, if i < 8 { 500. } else { 100. })
        }
    }

    #[test]
    fn blends_eight_nearest_with_global_rate_independently_of_actual_usage() {
        let mut rows: Vec<_> = (0..20).map(prior).collect();
        let mut task = target(20, 1000.);
        let check = |prediction: Prediction| {
            assert_eq!(
                (
                    prediction.baseline,
                    prediction.expected,
                    prediction.calibrated_points,
                    prediction.samples
                ),
                (100., 300., 15., 8)
            );
        };
        check(History::new(&rows).forecast(&task).unwrap());
        task.actual = 0.;
        task.credited = f64::NAN;
        rows.push(target(20, 1000.));
        rows.reverse();
        check(History::new(&rows).forecast(&task).unwrap());
        let mut invalid = target(20, 1000.);
        invalid.dimensions[0] = 0;
        assert!(History::new(&rows).forecast(&invalid).is_none());
        invalid.dimensions[0] = 1;
        invalid.assessed = NOW;
        assert!(History::new(&rows).forecast(&invalid).is_none());
    }

    #[test]
    fn no_late_simultaneous_stale_backfilled_missing_or_self_training() {
        let task = target(20, 1000.);
        let mut rows: Vec<_> = (0..9).map(prior).collect();
        rows.extend([
            Sample {
                credited: task.created,
                ..prior(9)
            },
            Sample {
                last: task.created,
                ..prior(10)
            },
            Sample {
                credited: task.created - 31. * DAY,
                created: NOW - 40. * DAY,
                assessed: NOW - 39. * DAY,
                last: NOW - 38. * DAY,
                ..prior(11)
            },
            Sample {
                assessed: NOW - 1.,
                ..prior(12)
            },
            Sample {
                actual: 0.,
                ..prior(13)
            },
            prior(20),
        ]);
        assert!(History::new(&rows).forecast(&task).is_none());
        rows.push(prior(14));
        assert!(History::new(&rows).forecast(&task).is_some());
    }

    #[test]
    fn paired_errors_include_underruns_and_rank_by_absolute_extra_tokens() {
        let mut rows: Vec<_> = (0..20).map(prior).collect();
        rows.push(Sample {
            credited: f64::NAN,
            ..target(20, 9999.)
        });
        rows.extend(
            [500., 200., 300., 100., 900.]
                .into_iter()
                .enumerate()
                .map(|(i, cost)| target(21 + i, cost)),
        );
        let report = calibrate(&rows, NOW - 100., NOW);
        assert_eq!(
            (
                report.evaluated,
                report.active_evaluated,
                report.expected,
                report.actual
            ),
            (5, 1, 1500., 2000.)
        );
        assert_eq!((report.overruns, report.active_overruns), (2, 1));
        assert_eq!(report.wape, Some(1100. / 2000.));
        assert_eq!(report.baseline_wape, Some(1500. / 2000.));
        assert_eq!(
            report.rows.iter().map(|row| row.excess).collect::<Vec<_>>(),
            [600., 200.]
        );
        rows.remove(21);
        assert!(calibrate(&rows, NOW - 100., NOW).wape.is_none());
    }

    #[test]
    fn rolling_week_includes_covered_work_once_and_leaves_sparse_windows_blank() {
        assert!(begin_trend(2., NOW));
        for i in 0..5 {
            delivery_day(NOW - f64::from(i) * DAY, 2., 100.);
        }
        delivery_day(NOW, 0., 100.);
        delivery_day(NOW - 7. * DAY, 0., 700.);
        let out: serde_json::Value = serde_json::from_slice(&run(5, &[]).unwrap()).unwrap();
        assert_eq!(out[0]["tasks"], 4);
        assert!(out[0]["perPoint"].is_null());
        assert_eq!(out[1]["tasks"], 5);
        assert_eq!(out[1]["points"], 10.);
        assert_eq!(out[1]["tokens"], 600.);
        assert_eq!(out[1]["perPoint"], 60.);
    }

    #[test]
    fn middle_rates() {
        assert_eq!(median(&mut [4., 1., 3., 2.]), 2.5);
        assert_eq!(median(&mut [4., 1., 3.]), 3.);
    }
    #[test]
    fn history_requires_ten_completed_before_creation() {
        let sample = |id| Sample {
            id,
            project: 1,
            workflow: 1,
            points: 1.,
            created: 1.,
            assessed: 2.,
            credited: 3.,
            last: 2.,
            actual: id as f64,
            dimensions: [0; 4],
        };
        let tasks: Vec<_> = (1..=10).map(sample).collect();
        let mut t = Sample {
            created: 4.,
            assessed: 5.,
            credited: f64::NAN,
            ..sample(11)
        };
        assert!(History::new(&tasks[..9]).forecast(&t).is_none());
        let p = History::new(&tasks).forecast(&t).unwrap();
        assert_eq!((p.baseline, p.expected), (6., 5.));
        t.created = 3.;
        assert!(History::new(&tasks).forecast(&t).is_none());
    }

    #[test]
    fn rejects_invalid_rows_and_bad_ranks() {
        assert!(!sample(
            0,
            0,
            0,
            1.,
            1.,
            2.,
            3.,
            2.,
            5.,
            0.,
            0.,
            f64::NAN,
            0.
        ));
        assert!(!sample(0, 0, 0, 1., 1., 2., 3., 2., 5., 0., 0., 0.5, 0.));
        assert!(SAMPLES.take().is_empty());
        assert!(sample(1, 0, 0, 1., 1., 2., 3., 2., 5., 0., 0., 0., 0.));
        assert!(run(4, &[0; 20]).is_none());
        assert!(SAMPLES.take().is_empty());
    }

    #[test]
    fn trend_consumes_rows_once() {
        assert!(!begin_trend(367., 0.));
        assert!(begin_trend(1., 8. * DAY));
        for _ in 0..5 {
            delivery_day(8. * DAY, 2., 10.);
        }
        delivery_day(DAY, 2., 100.);
        let out: serde_json::Value = serde_json::from_slice(&run(5, &[]).unwrap()).unwrap();
        assert_eq!(out[0]["perPoint"], 5.);
        assert!(run(5, &[]).is_none());
    }
}
