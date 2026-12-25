//! Numeric host ABI. No user identifiers, report details or text enter Wasm.
mod attribution;
mod engagement;
mod counters;
mod ledger;
mod points;
mod mood;
use std::cell::RefCell;
const HOUR: f64 = 3_600_000.;
const SLICE: f64 = 300_000.;
const HEADER: usize = 14;

#[no_mangle]
pub extern "C" fn slice_ms() -> f64 {
    SLICE
}
#[no_mangle]
pub extern "C" fn project_weight(n: usize, rank: i32) -> f64 {
    if n == 0 {
        1.
    } else if rank < 0 {
        1. / (n as f64 + 1.)
    } else {
        (n as f64 - rank as f64) / n as f64
    }
}
#[no_mangle]
pub extern "C" fn rework(tasks: f64, unclassified: f64, share: f64) -> f64 {
    if tasks > 0. && unclassified == 0. {
        share
    } else {
        f64::NAN
    }
}
#[no_mangle]
pub extern "C" fn rate(key: usize, lead: f64, productivity: f64, share: f64, progress: f64) -> f64 {
    [lead, productivity, share, progress]
        .get(key)
        .copied()
        .unwrap_or(f64::NAN)
}

fn median(values: &mut [f64]) -> f64 {
    let n = values.len();
    if n == 0 {
        return f64::NAN;
    }
    let (left, m, _) = values.select_nth_unstable_by(n / 2, f64::total_cmp);
    if n % 2 == 1 {
        *m
    } else {
        (*m + left.iter().copied().reduce(f64::max).unwrap()) / 2.
    }
}
fn attention(times: &[f64], end: f64) -> f64 {
    let mut total = 0.;
    for (i, &at) in times.iter().enumerate() {
        let next = times.get(i + 1).copied().unwrap_or(end);
        total += ((at + SLICE).min(next).min(end) - at).max(0.);
    }
    total
}

fn moments(values: &[f64]) -> (f64, f64) {
    let n = values.len() as f64;
    let mean = values.iter().sum::<f64>() / n;
    let variance = values.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / (n - 1.);
    (mean, variance / n)
}
fn verdict(data: &[f64]) -> Option<i32> {
    let (h, rows) = data.split_at_checked(6)?;
    let (a, b) = rows.split_at_checked(h[5] as usize)?;
    if a.len() < 2 || b.len() < 2 {
        return Some(0);
    }
    let (x, vx) = moments(a);
    let (y, vy) = moments(b);
    if x == y || (x - y).abs() < h[4] * (vx + vy).sqrt() {
        return Some(0);
    }
    // Lead time improves downward, all other rates upward.
    let gain = if h[0] == 0. { h[1] - h[2] } else { h[2] - h[1] };
    let relative = if gain == 0. { 0. } else { gain / h[1].abs() };
    Some(if relative <= -h[3] {
        -1
    } else if relative >= h[3] {
        1
    } else {
        0
    })
}

// Input: [priority count, day count, daily attention..., credits...]
// Each credit is [points,size,lead,user initiated,project slot,priority rank].
// Output: fixed headline values and three median/count pairs, then sorted
// project rows [slot,points,weight,weighted]. Missing values use NaN.
fn window(input: &[f64]) -> Option<Vec<f64>> {
    let (h, data) = input.split_at_checked(2)?;
    let (days, credits) = data.split_at_checked(h[1] as usize)?;
    if credits.len() % 6 != 0 {
        return None;
    }
    let mut leads = Vec::with_capacity(credits.len() / 6);
    let mut buckets: [Vec<f64>; 3] = Default::default();
    let mut projects: Vec<[f64; 4]> = vec![];
    let mut points = 0.;
    let mut own = 0.;
    for c in credits.chunks_exact(6) {
        points += c[0];
        if c[3] == 0. {
            own += c[0]
        }
        leads.push(c[2]);
        let size = c[1];
        if size <= 3. {
            buckets[0].push(c[2])
        } else if (5.0..=8.).contains(&size) {
            buckets[1].push(c[2])
        } else if size >= 13. {
            buckets[2].push(c[2])
        }
        let id = c[4] as usize;
        if id == projects.len() {
            projects.push([c[4], 0., project_weight(h[0] as usize, c[5] as i32), 0.])
        }
        projects.get_mut(id)?[1] += c[0];
    }
    for p in &mut projects {
        p[3] = p[1] * p[2]
    }
    projects.sort_unstable_by(|a, b| {
        b[3].total_cmp(&a[3])
            .then(b[1].total_cmp(&a[1]))
            .then(a[0].total_cmp(&b[0]))
    });
    let hours = days.iter().fold(0., |sum, n| sum + n) / HOUR;
    let mut output = Vec::with_capacity(HEADER + projects.len() * 4);
    output.extend([
        points,
        leads.len() as f64,
        median(&mut leads),
        hours,
        if hours > 0. { points / hours } else { f64::NAN },
        own,
        if points != 0. { own / points } else { f64::NAN },
        projects.iter().fold(0., |sum, p| sum + p[3]),
    ]);
    for list in &mut buckets {
        output.extend([median(list), list.len() as f64])
    }
    for p in projects {
        output.extend(p)
    }
    Some(output)
}

thread_local! {static VALUES:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut f64 {
    VALUES.with_borrow_mut(|v| {
        v.resize(n, 0.);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn evaluate(method: u32, end: f64) -> usize {
    VALUES.with_borrow_mut(|v| {
        let result = match method {
            0 => attention(v, end),
            1 => median(v),
            2 => match verdict(v) {
                Some(value) => value as f64,
                None => return 0,
            },
            3 => {
                *v = window(v).unwrap_or_default();
                return v.len();
            }
            _ => return 0,
        };
        v.clear();
        v.push(result);
        1
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlapping_intervals() {
        assert_eq!(attention(&[0., 100., 1e6], 1e6 + 10.), SLICE + 110.);
        assert_eq!(attention(&[], 10.), 0.);
    }
    #[test]
    fn windows() {
        let v = window(&[
            2., 1., HOUR, 5., 5., 6., 0., 0., 1., 1., 2., 2., 1., 1., 0., 3., 13., 4., 1., 0., 1.,
        ])
        .unwrap();
        assert_eq!(v[..6], [9., 3., 4., 1., 9., 5.]);
        assert_eq!(
            v[7..],
            [5., 2., 1., 6., 1., 4., 1., 0., 8., 0.5, 4., 1., 1., 1., 1.]
        );
        let v = window(&[0., 0.]).unwrap();
        assert!(v[3].is_sign_positive() && v[7].is_sign_positive());
        assert!(v[2].is_nan() && v[4].is_nan() && v[6].is_nan());
        assert!(window(&[0., 0., 1.]).is_none());
    }
    #[test]
    fn significance() {
        assert_eq!(verdict(&[0., 2., 1., 0.3, 2., 2., 2., 2., 1., 1.]), Some(1));
        assert_eq!(
            verdict(&[1., 2., 1., 0.3, 2., 2., 2., 2., 1., 1.]),
            Some(-1)
        );
        assert_eq!(verdict(&[1., 2., 1., 0.3, 2., 2., 2., 2., 1.]), Some(0));
    }
    #[test]
    fn denominator_gates() {
        assert!(rework(0., 0., 0.2).is_nan());
        assert!(rework(1., 0.1, 0.2).is_nan());
        assert_eq!(rework(1., 0., 0.2), 0.2);
    }
}
