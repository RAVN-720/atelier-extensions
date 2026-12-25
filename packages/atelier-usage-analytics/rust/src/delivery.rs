//! The host groups the request ledger by delivered task, lane and model.
//! Work units have a unique task_id. Consume each task's adjacent parts once
//! per dimension so distinct task counts need no per-bucket set of IDs.
use super::numbers;
use serde::Serialize;

type Counts = [f64; 7];
const HEADLINE: usize = 6;
fn add(total: &mut Counts, values: Counts) {
    for (a, b) in total.iter_mut().zip(values) {
        *a += b;
    }
}
#[derive(Default, Serialize)]
struct Bucket {
    tasks: usize,
    points: f64,
    tokens: Counts,
    #[serde(skip)]
    latest: usize,
}
#[derive(Default, Serialize)]
struct Delivery {
    totals: Counts,
    points: f64,
    buckets: Vec<Bucket>,
    order: [Vec<usize>; 4],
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

fn summarize(mut data: &[u8]) -> Option<Delivery> {
    let limit = data.len() / 8 + 2;
    let index = |x: f64| (x >= 0. && x.fract() == 0. && x < limit as f64).then_some(x as usize);
    let mut output = Delivery::default();
    let mut task = 0;
    while !data.is_empty() {
        let (head, tail) = data.split_at_checked(4 * 8)?;
        let [points, tier, project, length] = numbers(head);
        let (rows, rest) = tail.split_at_checked(index(length)?.checked_mul(9 * 8)?)?;
        data = rest;
        task += 1;
        let mut whole = Counts::default();
        for row in rows.chunks_exact(9 * 8) {
            add(&mut whole, numbers(&row[16..]));
        }
        output.points += points;
        add(&mut output.totals, whole);
        output.credit(0, index(tier)?, task, points, whole);
        output.credit(1, index(project)?, task, points, whole);
        // A cache-only task contributes its cached input and full credit
        // to the unknown lane and model, without dividing by zero.
        if whole[HEADLINE] == 0. {
            output.credit(2, 0, task, points, whole);
            output.credit(3, 1, task, points, whole);
            continue;
        }
        for row in rows.chunks_exact(9 * 8) {
            let [lane, model] = numbers(&row[..16]);
            let counts: Counts = numbers(&row[16..]);
            let share = points * counts[HEADLINE] / whole[HEADLINE];
            output.credit(2, index(lane)?, task, share, counts);
            output.credit(3, index(model)?, task, share, counts);
        }
    }
    Some(output)
}
pub fn run(data: &[u8]) -> Option<Vec<u8>> {
    serde_json::to_vec(&summarize(data)?).ok()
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
}
