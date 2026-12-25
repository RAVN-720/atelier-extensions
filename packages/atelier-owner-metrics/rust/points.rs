//! Fold one stage at a time. Only the caller sees the commit and repository names.
const HEAD: u32 = 1;
const DEV: u32 = 2;
const DEPLOYMENT: u32 = 4;
const VERIFIED: u32 = 8;
// Actions, transient for the current row.
const RESET: u32 = 16;
const SUCCESS: u32 = 32;

/// A first Dev commit supersedes any earlier reported commit, even the same SHA.
/// From that stage on, merge and push SHAs can never move the delivery boundary.
/// Deployment presence is global, but success belongs only to this delivery.
#[no_mangle]
pub extern "C" fn delivery_stage(
    previous: u32,
    commit: bool,
    dev: bool,
    changed: bool,
    deployment: bool,
    completed: bool,
    deployed: bool,
    merged: bool,
) -> u32 {
    let mut state = previous & (HEAD | DEV | DEPLOYMENT | VERIFIED);
    if deployment {
        state |= DEPLOYMENT;
    }
    if commit
        && (dev || state & DEV == 0)
        && (changed || state & HEAD == 0 || dev && state & DEV == 0)
    {
        state = (state & DEPLOYMENT) | HEAD | RESET;
        if dev {
            state |= DEV;
        }
    }
    if completed && state & HEAD != 0 && (if deployment { deployed } else { merged }) {
        state |= SUCCESS;
        if deployment {
            state |= VERIFIED;
        }
    }
    state
}

#[no_mangle]
pub extern "C" fn delivery_time(state: u32, latest: f64, mainline: bool, completion: f64) -> f64 {
    if state & HEAD == 0 {
        return completion;
    }
    if !latest.is_nan() && (state & DEPLOYMENT == 0 || state & VERIFIED != 0) {
        return latest;
    }
    if mainline {
        completion
    } else {
        f64::NAN
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn release_evidence_resets_at_first_dev_even_for_identical_sha() {
        let merged = delivery_stage(0, true, false, true, false, true, false, true);
        assert_eq!(delivery_time(merged, 10., false, 5.), 10.);
        let dev = delivery_stage(merged, true, true, false, false, true, false, false);
        assert_eq!(dev, HEAD | DEV | RESET);
        assert!(delivery_time(dev, f64::NAN, false, 5.).is_nan());
        let pushed = delivery_stage(dev, true, false, true, false, true, false, true);
        assert_eq!(pushed, HEAD | DEV | SUCCESS);
        assert_eq!(
            delivery_stage(pushed, true, true, false, false, false, false, false),
            HEAD | DEV
        );
    }
    #[test]
    fn deployment_presence_is_global_but_proof_is_local() {
        let ok = delivery_stage(0, true, true, true, true, true, true, false);
        let later = delivery_stage(ok, false, false, false, false, true, false, true);
        assert_eq!(delivery_time(later, 30., false, 5.), 30.);
        let new = delivery_stage(later, true, true, true, false, true, false, true);
        assert!(delivery_time(new, 40., false, 5.).is_nan());
        assert_eq!(delivery_time(new, 40., true, 5.), 5.);
        assert_eq!(delivery_time(0, f64::NAN, false, 42.), 42.);
    }
}

const DAY: f64 = 86_400_000.;
#[no_mangle]
pub extern "C" fn point_rule(index: usize) -> f64 {
    [
        28. * DAY,
        3.,
        5.,
        600_000.,
        180_000.,
        2.,
        DAY,
        30. * DAY,
        DAY,
        DAY / 4.,
        28. * DAY,
        10.,
    ]
    .get(index)
    .copied()
    .unwrap_or(f64::NAN)
}

/// A failed assessment remains failed only for the same delivery. A fresh
/// judgment wins before checking a previous failure on the same key.
#[no_mangle]
pub extern "C" fn delivery_state(
    canceled: bool,
    done: bool,
    live: bool,
    judged: bool,
    failed: bool,
) -> u32 {
    if canceled {
        0
    } else if !done {
        1
    } else if !live {
        2
    } else if judged {
        3
    } else if failed {
        4
    } else {
        5
    }
}

#[no_mangle]
pub extern "C" fn delivery_failed(attempts: f64) -> bool {
    attempts >= point_rule(2)
}

#[no_mangle]
pub extern "C" fn delivery_retry(attempts: f64) -> f64 {
    if delivery_failed(attempts) {
        point_rule(8)
    } else {
        point_rule(3) * attempts
    }
}

#[test]
fn sync_precedence_and_retry_schedule() {
    assert_eq!(delivery_state(true, false, false, false, false), 0);
    assert_eq!(delivery_state(false, false, false, false, false), 1);
    assert_eq!(delivery_state(false, true, false, true, true), 2);
    assert_eq!(delivery_state(false, true, true, true, true), 3);
    assert_eq!(delivery_state(false, true, true, false, true), 4);
    assert_eq!(delivery_state(false, true, true, false, false), 5);
    assert_eq!(delivery_retry(4.), 40. * 60_000.);
    assert!(!delivery_failed(4.));
    assert_eq!(delivery_retry(5.), DAY);
    assert!(delivery_failed(5.));
    assert_eq!(delivery_retry(6.), DAY);
}

// Never drop a stage: a deployment role without a result is significant.
// For large text, prove that none of the keys read by the fold can be
// present before substituting NULL for the payload. Any Unicode escape
// may spell a key. Leave duplicate keys and malformed inputs to JSON.parse.
// The separate highlights pass still receives every completed payload.
const DELIVERY_ROWS: &str = r#"SELECT n.name, n.role, r.status,
  CASE WHEN (? AND r.status='done') OR typeof(r.output)<>'text'
          OR length(CAST(r.output AS BLOB))<131072 THEN r.output
       WHEN instr(CAST(r.output AS BLOB), CAST('Sha"' AS BLOB))
         OR instr(CAST(r.output AS BLOB), CAST('Path"' AS BLOB))
         OR instr(CAST(r.output AS BLOB), CAST('ion"' AS BLOB))
         OR instr(CAST(r.output AS BLOB), CAST('\u' AS BLOB)) THEN r.output
  END AS output, r.completed_at AS completedAt
  FROM task_stage_records r LEFT JOIN workflow_nodes n ON n.id=r.node_id
  WHERE r.task_id=? ORDER BY r.created_at,r.id"#;

#[no_mangle]
pub extern "C" fn delivery_rows_ptr() -> *const u8 {
    DELIVERY_ROWS.as_ptr()
}
#[no_mangle]
pub extern "C" fn delivery_rows_len() -> usize {
    DELIVERY_ROWS.len()
}

#[test]
fn compact_stage_projection_covers_all_fold_keys() {
    for key in [
        "baseSha",
        "commitSha",
        "mergedCommitSha",
        "pushedCommitSha",
        "repositoryPath",
        "worktreePath",
        "condition",
        "decision",
    ] {
        assert!(["Sha", "Path", "ion"].iter().any(
            |suffix| key.ends_with(suffix) && DELIVERY_ROWS.contains(&format!("'{suffix}\"'"))
        ));
    }
    assert!(DELIVERY_ROWS.contains(r#"'\u'"#));
}

// Preserve ECMAScript Math.log at the two adjacent points only. On a tie the
// lower rank wins. Non-finite historical checks originally chose rank zero.
const SCALE: [f64; 8] = [1., 2., 3., 5., 8., 13., 21., 34.];
#[no_mangle]
pub extern "C" fn point_scale(i: usize) -> f64 {
    SCALE.get(i).copied().unwrap_or(0.)
}
#[no_mangle]
pub extern "C" fn point_lower(value: f64) -> usize {
    if !value.is_finite() || value <= 1. {
        return 0;
    }
    SCALE.partition_point(|x| *x <= value) - 1
}

#[derive(Default)]
struct Evidence {
    files: f64,
    tests: f64,
    added: f64,
    deleted: f64,
    touches: Vec<usize>,
    top: [usize; 8],
    drift: [f64; 4],
}
thread_local! {static EVIDENCE:std::cell::RefCell<Evidence> = std::cell::RefCell::default();}

#[no_mangle]
pub extern "C" fn numstat(
    area: usize,
    new_file: bool,
    test: bool,
    binary: bool,
    added: f64,
    deleted: f64,
) {
    EVIDENCE.with_borrow_mut(|e| {
        if new_file {
            e.files += 1.;
            if test {
                e.tests += 1.;
            }
        }
        if !binary {
            if !added.is_nan() {
                e.added += added;
            }
            if !deleted.is_nan() {
                e.deleted += deleted;
            }
        }
        if area == e.touches.len() {
            e.touches.push(0)
        }
        e.touches[area] += 1;
    })
}

// One-based area handles. Select a bounded prefix with first-touch ties;
// avoid sorting and materializing a second array of all area entries.
#[no_mangle]
pub extern "C" fn numstat_finish() {
    EVIDENCE.with_borrow_mut(|e| {
        e.top.fill(0);
        for (i, &count) in e.touches.iter().enumerate() {
            if let Some(j) = e
                .top
                .iter()
                .position(|&index| index == 0 || count > e.touches[index - 1])
            {
                e.top[j..].rotate_right(1);
                e.top[j] = i + 1;
            }
        }
    })
}
#[no_mangle]
pub extern "C" fn numstat_read(index: usize) -> f64 {
    EVIDENCE.with_borrow(|e| match index {
        0 => e.files,
        1 => e.added,
        2 => e.deleted,
        3 => e.tests,
        _ => e.top.get(index - 4).copied().unwrap_or(0) as f64,
    })
}

#[no_mangle]
pub extern "C" fn point_check(a: usize, b: usize) {
    EVIDENCE.with_borrow_mut(|e| {
        let steps = a.abs_diff(b);
        e.drift[0] += 1.;
        if steps == 0 {
            e.drift[1] += 1.;
        }
        if steps <= 1 {
            e.drift[2] += 1.;
        }
        e.drift[3] += steps as f64;
    })
}
#[no_mangle]
pub extern "C" fn point_drift(i: usize) -> f64 {
    EVIDENCE.with_borrow(|e| {
        if i == 3 {
            e.drift[3] / e.drift[0]
        } else {
            e.drift[i]
        }
    })
}

#[test]
fn binary_and_repeated_files_still_count_as_area_touches() {
    for i in 0..10 {
        numstat(i, true, i == 3, false, 1., 2.)
    }
    numstat(9, false, true, true, 30., 50.);
    numstat(8, false, true, false, f64::NAN, 1.);
    numstat_finish();
    assert_eq!(
        (0..13).map(|i| numstat_read(i)).collect::<Vec<_>>(),
        [10., 10., 21., 1., 9., 10., 1., 2., 3., 4., 5., 6., 0.]
    );
}

#[test]
fn adjacent_scale_and_agreement() {
    assert_eq!(point_lower(f64::NAN), 0);
    assert_eq!(point_lower(f64::INFINITY), 0);
    assert_eq!(point_lower(34.), 7);
    assert_eq!(point_lower(4.), 2);
    assert!(point_drift(3).is_nan());
    point_check(1, 1);
    point_check(1, 0);
    point_check(0, 5);
    assert_eq!(
        [
            point_drift(0),
            point_drift(1),
            point_drift(2),
            point_drift(3)
        ],
        [3., 1., 2., 2.]
    );
}

// Host maps exact, trimmed labels to stable tags. A "merged" condition
// alone can qualify a merge, while "merged_needs_uat" is decision-only.
#[no_mangle]
pub extern "C" fn stage_evidence(condition: i32, decision: i32) -> u32 {
    let deployed = matches!(condition, 0..=3);
    let merged = matches!(decision, 4 | 5) || condition == 4;
    deployed as u32 | ((merged as u32) << 1)
}
#[no_mangle]
pub extern "C" fn evidence_limit(slot: usize) -> u32 {
    [300, 200, 1500, 8, 6, 10][slot]
}
#[test]
fn deploy_and_merge_are_independent() {
    assert_eq!(stage_evidence(-1, -1), 0);
    assert_eq!(stage_evidence(5, -1), 0);
    assert_eq!(stage_evidence(4, -1), 2);
    assert_eq!(stage_evidence(3, 5), 3);
    assert_eq!(stage_evidence(0, 3), 1);
    assert_eq!(evidence_limit(5), 10);
}
