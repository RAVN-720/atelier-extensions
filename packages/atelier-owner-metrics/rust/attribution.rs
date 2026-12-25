//! Numeric indices only. A fresh Wasm instance owns each settlement so its
//! high-water mark cannot pin a lifetime of deliveries in a long-lived host.
use std::{cell::RefCell, cmp::Reverse, collections::BTreeMap};
const NONE: usize = usize::MAX;
#[derive(Default)]
struct Row {
    active: bool,
    previous: f64,
    original: usize,
    own: usize,
    code: bool,
    kept: bool,
    points: Option<f64>,
    time: f64,
    key: usize,
    priority: usize,
    commits: Vec<usize>,
    primary: Option<usize>,
    net: f64,
    parent: Option<usize>,
    children: Vec<usize>,
}
#[derive(Default)]
struct Ledger {
    rows: Vec<Row>,
}
impl Ledger {
    fn ensure(&mut self, index: usize) {
        if self.rows.len() <= index {
            self.rows.resize_with(index + 1, Row::default)
        }
    }
    fn link(&mut self, child: usize, parent: usize) {
        self.ensure(child.max(parent));
        self.rows[child].parent = Some(parent);
        self.rows[parent].children.push(child)
    }
    fn settle(&mut self) {
        let rows = &mut self.rows;
        let len = rows.len();
        let mut roots: Vec<_> = (0..len).collect();
        let mut heads = BTreeMap::new();
        let mut sets = BTreeMap::new();
        let mut depth = vec![0; len];
        let mut visited = vec![NONE; len];
        for (i, row) in rows.iter_mut().enumerate() {
            if !row.active {
                continue;
            }
            row.commits.sort_unstable();
            if row.code {
                for other in [
                    heads.insert(row.key, i),
                    if row.commits.is_empty() {
                        None
                    } else {
                        sets.insert(row.commits.clone(), i)
                    },
                ]
                .into_iter()
                .flatten()
                {
                    let left = find(&mut roots, i);
                    let right = find(&mut roots, other);
                    roots[left] = right;
                }
            }
            row.commits.dedup();
        }
        drop(heads);
        drop(sets);
        // Ancestors can include inactive tasks. Stop at the first repeated node.
        let mut primary = vec![NONE; len];
        let mut group_depth = vec![0; len];
        for (i, row) in rows.iter().enumerate() {
            if !row.active {
                continue;
            }
            visited[i] = i;
            let mut next = row.parent;
            while let Some(j) = next {
                if visited[j] == i {
                    break;
                }
                visited[j] = i;
                depth[i] += 1;
                next = rows[j].parent
            }
            let root = find(&mut roots, i);
            group_depth[root] = group_depth[root].max(depth[i]);
            let old = primary[root];
            let preference = |j: usize| {
                (
                    !rows[j].kept,
                    Reverse(depth[j]),
                    rows[j].time,
                    rows[j].priority,
                    j,
                )
            };
            if old == NONE || preference(i) < preference(old) {
                primary[root] = i;
            }
        }
        let mut rank = Vec::new();
        for (i, row) in rows.iter_mut().enumerate() {
            if !row.active {
                continue;
            }
            let root = find(&mut roots, i);
            row.primary = Some(primary[root]);
            if primary[root] == i {
                depth[i] = group_depth[root];
                rank.push(i);
            }
        }
        rank.sort_unstable_by(|&i, &j| {
            let key = |k: usize| {
                (
                    Reverse(depth[k]),
                    rows[k].commits.len(),
                    rows[k].time,
                    rows[k].key,
                    rows[k].priority,
                    k,
                )
            };
            key(i).partial_cmp(&key(j)).unwrap()
        });
        // Use the exact historical summation order. Only a descendant or an
        // overlapping commit can change a deduction. Never copy a full rank prefix.
        let mut position = vec![NONE; len];
        let mut owners: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        let mut stack = Vec::new();
        visited.fill(NONE);
        for (place, &i) in rank.iter().enumerate() {
            let Some(points) = rows[i].points else {
                continue;
            };
            let mut deductions: BTreeMap<usize, usize> = BTreeMap::new();
            for sha in &rows[i].commits {
                if let Some(prior) = owners.get(sha) {
                    for &at in prior {
                        *deductions.entry(at).or_default() += 1;
                    }
                }
            }
            visited[i] = i;
            stack.extend_from_slice(&rows[i].children);
            while let Some(j) = stack.pop() {
                if visited[j] == i {
                    continue;
                }
                visited[j] = i;
                if let Some(delivery) = rows[j].primary {
                    let at = position[delivery];
                    if at != NONE {
                        deductions.insert(at, NONE);
                    }
                }
                stack.extend_from_slice(&rows[j].children);
            }
            let mut taken = 0.;
            for (at, shared) in deductions {
                let previous = &rows[rank[at]];
                taken += if shared == NONE || shared == previous.commits.len() {
                    previous.net
                } else {
                    previous.net * shared as f64 / previous.commits.len() as f64
                };
            }
            rows[i].net = if points > taken {
                (points - taken).round()
            } else {
                0.
            };
            if rows[i].net > 0. {
                position[i] = place;
                for &sha in &rows[i].commits {
                    owners.entry(sha).or_default().push(place);
                }
            }
        }
    }
}
fn find(roots: &mut [usize], mut i: usize) -> usize {
    while roots[i] != i {
        roots[i] = roots[roots[i]];
        i = roots[i];
    }
    i
}
thread_local! {static DATA:RefCell<Ledger>=RefCell::new(Ledger::default());}
// State codes match LIVE_STATES. A covered row can regain its credit only
// if its judgment still matches the current evidence. Preserve a previous
// winner only if it was the credited root of this same judgment.
const PENDING: usize = 0;
const CREDITED: usize = 2;
const COVERED: usize = 3;
fn eligibility(state: usize, judged: bool, root: bool) -> (usize, bool) {
    let own = match state {
        COVERED if judged => CREDITED,
        COVERED => PENDING,
        other => other,
    };
    (own, state == CREDITED && root && judged)
}

#[no_mangle]
pub extern "C" fn delivery(
    i: usize,
    time: f64,
    points: f64,
    code: bool,
    state: usize,
    judged: bool,
    root: bool,
    previous: f64,
) {
    let (own, kept) = eligibility(state, judged, root);
    DATA.with_borrow_mut(|data| {
        data.ensure(i);
        let row = &mut data.rows[i];
        row.active = true;
        row.original = state;
        row.own = own;
        row.previous = previous;
        row.time = time;
        row.points = (own == CREDITED && !points.is_nan()).then_some(points);
        row.code = code;
        row.kept = kept;
    });
}

// Bit 0 requests a write. Bit 1 marks an actual credit change. A SQL
// NULL (NaN on input) still needs writing even when its value was zero.
fn update(previous: f64, current: f64, metadata_changed: bool) -> u32 {
    let changed = if previous.is_nan() {
        current != 0.0
    } else {
        previous != current
    };
    u32::from(metadata_changed || previous != current) | (u32::from(changed) << 1)
}

#[no_mangle]
pub extern "C" fn inactive_update(previous: f64, covered: bool) -> u32 {
    update(previous, 0.0, covered)
}

#[no_mangle]
pub extern "C" fn delivery_update(i: usize, same_cover: bool) -> u32 {
    DATA.with_borrow(|ledger| {
        let row = &ledger.rows[i];
        let state = if row.primary == Some(i) {
            row.own
        } else {
            COVERED
        };
        update(row.previous, row.net, !same_cover || state != row.original) | ((state as u32) << 2)
    })
}

#[test]
fn distinguishes_metadata_repairs_from_credit_changes() {
    assert_eq!(inactive_update(f64::NAN, false), 1);
    assert_eq!(inactive_update(0.0, false), 0);
    assert_eq!(inactive_update(-0.0, true), 1);
    assert_eq!(inactive_update(3.0, true), 3);
    assert_eq!(update(7., 7., false), 0);
    assert_eq!(update(f64::NAN, 7., false), 3);
    assert_eq!(update(7., 7., true), 1);
}

// IDs arrive in SQLite order. Preserve JS UTF-16 tie breaks separately,
// without retaining JSON commit lists until all IDs and keys are sorted.
#[no_mangle]
pub extern "C" fn delivery_order(i: usize, priority: usize, key: usize) {
    DATA.with_borrow_mut(|data| {
        data.rows[i].priority = priority;
        data.rows[i].key = key;
    });
}
#[no_mangle]
pub extern "C" fn parent(i: usize, j: usize) {
    DATA.with(|x| x.borrow_mut().link(i, j))
}
#[no_mangle]
pub extern "C" fn commit(i: usize, sha: usize) {
    DATA.with(|x| x.borrow_mut().rows[i].commits.push(sha))
}
#[no_mangle]
pub extern "C" fn settle() {
    DATA.with(|x| x.borrow_mut().settle())
}
#[no_mangle]
pub extern "C" fn primary(i: usize) -> usize {
    DATA.with(|x| x.borrow().rows[i].primary.unwrap())
}
#[no_mangle]
pub extern "C" fn credit(i: usize) -> f64 {
    DATA.with(|x| x.borrow().rows[i].net)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn row(key: usize, shas: &[usize], points: f64) -> Row {
        Row {
            active: true,
            code: true,
            key,
            commits: shas.to_vec(),
            points: Some(points),
            ..Row::default()
        }
    }
    #[test]
    fn restore_only_current_judgments() {
        assert_eq!(eligibility(COVERED, false, true), (PENDING, false));
        assert_eq!(eligibility(COVERED, true, true), (CREDITED, false));
        assert_eq!(eligibility(CREDITED, false, true), (CREDITED, false));
        assert_eq!(eligibility(CREDITED, true, false), (CREDITED, false));
        assert_eq!(eligibility(CREDITED, true, true), (CREDITED, true));
        assert_eq!(eligibility(1, true, true), (1, false));
    }
    #[test]
    fn priority_is_independent_of_arrival() {
        let mut x = Ledger {
            rows: vec![row(1, &[1], 2.), row(1, &[1], 5.)],
        };
        x.rows[0].priority = 1;
        x.settle();
        assert_eq!(x.rows[0].primary, Some(1));
        assert_eq!(x.rows[1].net, 5.);
    }
    #[test]
    fn transitive() {
        let mut x = Ledger {
            rows: vec![row(1, &[2, 1], 4.), row(2, &[1, 2], 5.), row(2, &[3], 6.)],
        };
        x.rows[2].kept = true;
        x.settle();
        assert!(x.rows.iter().all(|r| r.primary == Some(2)));
        assert_eq!(x.rows[2].net, 6.);
    }
    #[test]
    fn overlap() {
        let mut x = Ledger {
            rows: vec![
                row(1, &[1, 2], 5.),
                row(2, &[2, 3], 8.),
                row(3, &[2, 4], 13.),
            ],
        };
        x.link(0, 4);
        x.link(4, 2);
        x.settle();
        assert_eq!(x.rows[0].net, 5.);
        assert_eq!(x.rows[1].net, 6.);
        assert_eq!(x.rows[2].net, 5.);
    }
    #[test]
    fn cycles() {
        let mut x = Ledger {
            rows: vec![row(1, &[], 2.), row(2, &[], 5.)],
        };
        x.link(0, 1);
        x.link(1, 0);
        x.settle();
        assert_eq!(x.rows[0].net, 2.);
        assert_eq!(x.rows[1].net, 3.);
    }
}
