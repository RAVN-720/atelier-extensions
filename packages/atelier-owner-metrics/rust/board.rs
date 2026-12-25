//! One short-lived numeric ledger per scoreboard or bet side. Windows borrow
//! the same daily credits. No task IDs, project names or timestamps are stored.
use super::{median, project_weight, HEADER, HOUR, VALUES};
use std::{cell::RefCell, collections::BTreeMap};

// [points, size, lead hours, user initiated, project slot, priority rank]
type Credit = [f64; 6];
#[derive(Default)]
struct Day {
    attention: f64,
    credits: Vec<Credit>,
}

// Fixed headline values and three median/count pairs, then sorted project
// rows [slot, points, weight, weighted]. Missing values use NaN.
pub(super) fn summary<'a>(
    priorities: usize,
    attention: f64,
    count: usize,
    credits: impl Iterator<Item = &'a Credit>,
) -> Vec<f64> {
    let mut leads = Vec::with_capacity(count);
    let mut buckets: [Vec<f64>; 3] = Default::default();
    let mut projects: Vec<[f64; 4]> = vec![];
    let mut points = 0.;
    let mut own = 0.;
    let mut slots = BTreeMap::new();
    for c in credits {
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
        let local = *slots.entry(id).or_insert_with(|| {
            projects.push([c[4], 0., project_weight(priorities, c[5] as i32), 0.]);
            projects.len() - 1
        });
        projects[local][1] += c[0];
    }
    for p in &mut projects {
        p[3] = p[1] * p[2]
    }
    // Stable ties follow first appearance in this date range, not global project order.
    projects.sort_by(|a, b| b[3].total_cmp(&a[3]).then(b[1].total_cmp(&a[1])));
    let hours = attention / HOUR;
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
    output
}

fn range(days: &[Day], priorities: usize) -> Vec<f64> {
    summary(
        priorities,
        days.iter().fold(0., |sum, d| sum + d.attention),
        days.iter().map(|d| d.credits.len()).sum(),
        days.iter().flat_map(|d| d.credits.iter()),
    )
}
fn samples(days: &[Day], priorities: usize, metric: u32) -> Vec<f64> {
    let mut result = vec![];
    for d in days {
        match metric {
            // JS Math.log is applied on the host to retain the original rounding.
            0 => result.extend(d.credits.iter().map(|c| c[2].max(0.1))),
            1 if d.attention > 0. => {
                result.push(d.credits.iter().fold(0., |sum, c| sum + c[0]) / (d.attention / HOUR))
            }
            1 => (),
            2 => {
                let points = d.credits.iter().fold(0., |sum, c| sum + c[0]);
                if points != 0. {
                    result.push(
                        d.credits
                            .iter()
                            .filter(|c| c[3] == 0.)
                            .fold(0., |sum, c| sum + c[0])
                            / points,
                    );
                }
            }
            _ => result.push(d.credits.iter().fold(0., |sum, c| {
                sum + c[0] * project_weight(priorities, c[5] as i32)
            })),
        }
    }
    result
}

thread_local! {static DAYS:RefCell<Vec<Day>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn begin_days(n: usize) {
    DAYS.with_borrow_mut(|days| {
        days.clear();
        days.resize_with(n, Day::default)
    });
}
#[no_mangle]
pub extern "C" fn day_attention(day: usize, ms: f64) {
    DAYS.with_borrow_mut(|days| days[day].attention = ms)
}
#[no_mangle]
pub extern "C" fn day_credit(
    day: usize,
    points: f64,
    size: f64,
    elapsed: f64,
    user: bool,
    project: usize,
    rank: i32,
) {
    DAYS.with_borrow_mut(|days| {
        days[day].credits.push([
            points,
            size,
            elapsed.max(0.) / HOUR,
            user as u8 as f64,
            project as f64,
            rank as f64,
        ])
    })
}
fn output(data: Vec<f64>) -> usize {
    let n = data.len();
    VALUES.with_borrow_mut(|out| *out = data);
    n
}
#[no_mangle]
pub extern "C" fn day_window(start: usize, end: usize, priorities: usize) -> usize {
    DAYS.with_borrow(|days| output(range(&days[start..end], priorities)))
}
#[no_mangle]
pub extern "C" fn day_samples(metric: u32, priorities: usize) -> usize {
    DAYS.with_borrow(|days| output(samples(days, priorities, metric)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tie_order_uses_each_window_and_does_not_mutate_input() {
        let days = [
            Day {
                attention: 0.,
                credits: vec![[1., 1., 1., 1., 0., -1.]],
            },
            Day {
                attention: HOUR,
                credits: vec![[1., 1., 4., 1., 7., -1.], [1., 1., 2., 0., 0., -1.]],
            },
        ];
        let all = range(&days, 0);
        let last = range(&days[1..], 0);
        assert_eq!((all[14], all[18]), (0., 7.));
        assert_eq!((last[14], last[18]), (7., 0.));
        assert_eq!(range(&days, 0)[2], 2.);
        assert_eq!(last[2], 3.);
    }
    #[test]
    fn samples_keep_zero_days_only_for_progress() {
        let days = [
            Day::default(),
            Day {
                attention: 2. * HOUR,
                credits: vec![[2., 1., 0., 0., 0., 1.], [3., 5., 12., 1., 1., 0.]],
            },
        ];
        assert_eq!(samples(&days, 2, 0), [0.1, 12.]);
        assert_eq!(samples(&days, 2, 1), [2.5]);
        assert_eq!(samples(&days, 2, 2), [0.4]);
        assert_eq!(samples(&days, 2, 3), [0., 4.]);
    }
}
