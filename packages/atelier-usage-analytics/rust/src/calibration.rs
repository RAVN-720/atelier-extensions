use super::numbers;
use serde::Serialize;
const DAY: f64 = 86_400_000.;
const K: usize = 8;

struct Sample {
    // The host assigns numeric ids in locale order.
    id: usize,
    project: f64,
    workflow: f64,
    points: f64,
    created: f64,
    assessed: f64,
    credited: f64,
    last: f64,
    actual: f64,
    dimensions: [f64; 4],
}
impl Sample {
    fn decode(row: &[u8]) -> Self {
        let [
            id,
            project,
            workflow,
            points,
            created,
            assessed,
            credited,
            last,
            actual,
            a,
            b,
            c,
            d,
        ] = numbers(row);
        Self {
            id: id as usize,
            project,
            workflow,
            points,
            created,
            assessed,
            credited,
            last,
            actual,
            dimensions: [a, b, c, d],
        }
    }
    fn valid(&self) -> bool {
        self.created > 0.
            && self.assessed >= self.created
            && (self.credited.is_nan() || self.assessed < self.credited)
            && self
                .dimensions
                .iter()
                .all(|&x| (0.0..=2.).contains(&x) && x.fract() == 0.)
            && self.points == 1. + self.dimensions.iter().sum::<f64>()
    }
    fn distance(&self, s: &Self) -> u8 {
        (self.points - s.points).abs() as u8
            + 2 * u8::from(self.project != s.project)
            + 2 * u8::from(self.workflow != s.workflow)
            + self
                .dimensions
                .iter()
                .zip(s.dimensions)
                .map(|(a, b)| (a - b).abs() as u8)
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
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
            .partition_point(|r| r.credited < t.created - 30. * DAY);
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
        if s.created < to - 60. * DAY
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
            (&mut r.active, &mut r.active_overruns, 10)
        } else {
            r.evaluated += 1;
            r.actual += s.actual;
            r.expected += p.expected;
            error += (s.actual - p.expected).abs();
            baseline += (s.actual - p.baseline).abs();
            (&mut r.rows, &mut r.overruns, 20)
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
fn trend(data: &[u8], days: usize, to: f64) -> Option<Vec<Day>> {
    if days > 366 || data.len() % 24 != 0 {
        return None;
    }
    let first = to - (days as f64 - 1.) * DAY;
    let mut windows: Vec<_> = (0..days)
        .map(|i| Day {
            at: first + i as f64 * DAY,
            ..Default::default()
        })
        .collect();
    for row in data.chunks_exact(24) {
        let [at, points, tokens] = numbers(row);
        let begin = windows.partition_point(|d| d.at < at);
        for d in windows[begin..]
            .iter_mut()
            .take_while(|d| at > d.at - 7. * DAY)
        {
            d.tokens += tokens;
            d.points += points;
            d.tasks += usize::from(points > 0.);
        }
    }
    for d in &mut windows {
        d.per_point = (d.tasks >= 5 && d.points > 0. && d.tokens > 0.).then(|| d.tokens / d.points);
    }
    Some(windows)
}

pub(super) fn run(method: u32, data: &[u8]) -> Option<Vec<u8>> {
    let (header, data) = data.split_at_checked(16)?;
    let [from, to] = numbers(header);
    if method == 5 {
        return serde_json::to_vec(&trend(data, from as usize, to)?).ok();
    }
    if data.len() % 104 != 0 {
        return None;
    }
    let rows: Vec<_> = data.chunks_exact(104).map(Sample::decode).collect();
    if method == 3 {
        let (task, history) = rows.split_first()?;
        serde_json::to_vec(&History::new(history).forecast(task)).ok()
    } else {
        serde_json::to_vec(&calibrate(&rows, from, to)).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn middle_rates() {
        assert_eq!(median(&mut [4., 1., 3., 2.]), 2.5);
        assert_eq!(median(&mut [4., 1., 3.]), 3.);
    }
    #[test]
    fn history_requires_ten_completed_before_creation() {
        let sample = |id| Sample {
            id,
            project: 1.,
            workflow: 1.,
            points: 1.,
            created: 1.,
            assessed: 2.,
            credited: 3.,
            last: 2.,
            actual: id as f64,
            dimensions: [0.; 4],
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
}
