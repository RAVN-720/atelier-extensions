mod calibration;
mod delivery;
mod identity;
mod ledger;
mod routes;
mod steps;
mod window;
use serde::Serialize;
use std::cmp::Ordering;

const HOUR: f64 = 3_600_000.;
const LIMIT: usize = 30;
const THIN: usize = 5;

#[unsafe(no_mangle)]
pub extern "C" fn report_days(days: f64) -> u32 {
    if days == 7. {
        7
    } else if days == 30. {
        30
    } else {
        14
    }
}

#[test]
fn report_window_defaults_to_two_weeks() {
    for d in [7., 30.] {
        assert_eq!(report_days(d), d as u32);
    }
    for d in [f64::NAN, -1., 7.5, 14., 30.1] {
        assert_eq!(report_days(d), 14);
    }
}

// Input is fixed-width little-endian numeric rows. Labels and identifiers
// never cross the Wasm boundary. NaN denotes a missing reading.
fn numbers<const N: usize>(row: &[u8]) -> [f64; N] {
    std::array::from_fn(|i| f64::from_le_bytes(row[i * 8..i * 8 + 8].try_into().unwrap()))
}
fn weight([model, input, cache, output]: [f64; 4]) -> (f64, bool) {
    let input = input.max(0.);
    let cached = cache.max(0.).min(input);
    let rate = if model == 2. { 5. } else { 8. };
    (
        input - cached + cached * 0.1 + output.max(0.) * rate,
        model != 0. && cache.is_nan() && input > 0.,
    )
}

// Scalar reads don't need JSON, linear-memory scratch or a mutable guest
// instance per call. Both use the same rules as the ranking accumulator.
#[unsafe(no_mangle)]
pub extern "C" fn run_weight(model: f64, input: f64, cache: f64, output: f64) -> f64 {
    weight([model, input, cache, output]).0
}
#[unsafe(no_mangle)]
pub extern "C" fn weight_estimated(model: f64, input: f64, cache: f64) -> bool {
    weight([model, input, cache, 0.]).1
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    row: usize,
    // Most groups have a single account. Allocate the list only for a
    // second distinct account, or when returning a final top entry.
    #[serde(skip)]
    first_account: usize,
    accounts: Vec<usize>,
    runs: usize,
    input_tokens: f64,
    cached_input_tokens: f64,
    output_tokens: f64,
    weighted_tokens: f64,
    last_at: f64,
    estimated: bool,
    share: f64,
    #[serde(skip)]
    kind: usize,
}
fn order(a: &Entry, b: &Entry) -> Ordering {
    b.weighted_tokens
        .total_cmp(&a.weighted_tokens)
        .then(b.last_at.total_cmp(&a.last_at))
        .then(a.kind.cmp(&b.kind))
        .then(a.row.cmp(&b.row))
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Ranking {
    total_weighted_tokens: f64,
    accounts: Vec<(usize, f64, f64)>,
    all_accounts: Vec<(usize, f64, f64)>,
    entries: Vec<Entry>,
}
// Aggregate at the host cursor. No event buffer, statement or account
// identifier survives this ranking instance.
#[derive(Default)]
struct Ranker {
    groups: Vec<Entry>,
    weights: Vec<(bool, f64)>,
    positions: Vec<usize>,
    total: f64,
}
impl Ranker {
    fn push(
        &mut self,
        [model, input, cache, output, at, account, group, row]: [f64; 8],
    ) -> Option<()> {
        let Self {
            groups,
            weights,
            total,
            ..
        } = self;
        let (cost, estimated) = weight([model, input, cache, output]);
        // Negative one-based indices identify seeded accounts.
        let seeded = account < 0.;
        let account = (account.abs() as usize).checked_sub(1)?;
        if account == weights.len() {
            weights.push((seeded, 0.))
        }
        weights.get_mut(account)?.1 += cost;
        *total += cost;
        let id = group as usize / 3;
        if id == groups.len() {
            groups.push(Entry {
                row: row as usize,
                first_account: account,
                kind: group as usize % 3,
                last_at: at,
                ..Default::default()
            });
        }
        let e = groups.get_mut(id)?;
        if e.first_account != account && !e.accounts.contains(&account) {
            e.accounts.push(account)
        }
        e.runs += 1;
        e.input_tokens += input;
        e.cached_input_tokens += if cache.is_nan() { 0. } else { cache };
        e.output_tokens += output;
        e.weighted_tokens += cost;
        e.last_at = e.last_at.max(at);
        e.estimated |= estimated;
        Some(())
    }
    fn finish(self) -> Ranking {
        let Self {
            groups,
            weights,
            total,
            positions,
        } = self;
        let position = |id: usize| positions.get(id).copied().unwrap_or(usize::MAX);
        let share = |cost: f64| {
            if total > 0. {
                (cost / total * 1000.).round() / 10.
            } else {
                0.
            }
        };
        let mut top: [Vec<Entry>; 3] = Default::default();
        for e in groups.into_iter().filter(|e| e.weighted_tokens > 0.) {
            let list = &mut top[e.kind];
            let pos = list.partition_point(|item| order(item, &e).is_lt());
            if pos < LIMIT {
                list.insert(pos, e);
                list.truncate(LIMIT)
            }
        }
        let mut entries: Vec<_> = top.into_iter().flatten().collect();
        entries.sort_unstable_by(order);
        for e in &mut entries {
            e.accounts.insert(0, e.first_account);
            e.accounts.sort_by_key(|&id| position(id));
            e.share = share(e.weighted_tokens);
            e.weighted_tokens = e.weighted_tokens.round();
        }
        let mut accounts = vec![];
        let mut all_accounts = vec![];
        let mut unknown = 0.;
        for (i, (seeded, w)) in weights.into_iter().enumerate() {
            if w <= 0. {
                continue;
            }
            let item = (i, w.round(), share(w));
            all_accounts.push(item);
            if seeded {
                accounts.push(item)
            } else {
                unknown += w
            }
        }
        if unknown > 0. {
            accounts.push((usize::MAX, unknown.round(), share(unknown)))
        }
        accounts.sort_by_key(|item| position(item.0));
        all_accounts.sort_by_key(|item| position(item.0));
        Ranking {
            total_weighted_tokens: total.round(),
            accounts,
            all_accounts,
            entries,
        }
    }
}

thread_local! {
    static RANKER: std::cell::RefCell<Ranker> = std::cell::RefCell::new(Ranker::default());
}

// Hosts know the order of their seeded and custom account names. Accept
// only their numeric ordinals and keep any unknown totals at the end.
#[unsafe(no_mangle)]
pub extern "C" fn account_position(position: usize) {
    RANKER.with_borrow_mut(|r| r.positions.push(position))
}

// Attribution is host-owned. Keep coverage in the same order as the
// ledger and leave out-of-window requests available for delivery joins.
#[unsafe(no_mangle)]
pub extern "C" fn fallback_total(
    total: f64,
    from: f64,
    to: f64,
    at: f64,
    input: f64,
    cached: f64,
    output: f64,
) -> f64 {
    if at >= from && at <= to {
        let delta = input - cached;
        total + (if delta < 0. { 0. } else { delta }) + output
    } else {
        total
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn rank_run(
    model: f64,
    input: f64,
    cache: f64,
    output: f64,
    at: f64,
    account: f64,
    group: f64,
) -> bool {
    // Group IDs increase in order of first appearance, including zero-cost
    // rows. Their ordinal is therefore also the stable final tie break.
    RANKER.with_borrow_mut(|ranker| {
        ranker
            .push([
                model,
                input,
                cache,
                output,
                at,
                account,
                group,
                (group / 3.).floor(),
            ])
            .is_some()
    })
}
#[cfg(test)]
fn ranking(data: &[u8]) -> Option<Ranking> {
    if data.len() % 64 != 0 {
        return None;
    }
    let mut ranker = Ranker::default();
    for raw in data.chunks_exact(64) {
        ranker.push(numbers(raw))?;
    }
    Some(ranker.finish())
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Hour {
    at: f64,
    used_percent: Option<f64>,
    burn_percent: Option<f64>,
    sustainable_percent: Option<f64>,
    tasks: usize,
    points: f64,
    tokens: f64,
    tokens_per_point: Option<f64>,
    #[serde(skip)]
    scored: f64,
}

struct Pace {
    start: f64,
    cap: f64,
    hours: Vec<Hour>,
}
thread_local! {
    static PACE: std::cell::RefCell<Option<Pace>> = const { std::cell::RefCell::new(None) };
}

// Keep one accumulator per displayed hour, regardless of work volume.
#[unsafe(no_mangle)]
pub extern "C" fn begin_pacing(start: f64, end: f64, cap: f64) -> bool {
    let n = ((end - start) / HOUR).ceil() as usize;
    if n > 24 * 366 {
        return false;
    }
    let hours = (0..n)
        .map(|i| Hour {
            at: start + HOUR * i as f64,
            ..Default::default()
        })
        .collect();
    PACE.set(Some(Pace { start, cap, hours }));
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn pace_sample(at: f64, used: f64, reset: f64, gain: f64) {
    PACE.with_borrow_mut(|state| {
        let Some(p) = state else {
            return;
        };
        if at < p.start {
            return;
        }
        if let Some(h) = p.hours.get_mut(((at - p.start) / HOUR) as usize) {
            h.used_percent = Some(used);
            *h.burn_percent.get_or_insert(0.) += gain;
            h.sustainable_percent =
                (reset > at).then(|| (p.cap - used).max(0.) / ((reset - at) / HOUR));
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pace_work(bucket: f64, tokens: f64, points: f64) {
    if bucket < 0. || bucket.fract() != 0. {
        return;
    }
    PACE.with_borrow_mut(|state| {
        let Some(p) = state else {
            return;
        };
        if let Some(h) = p.hours.get_mut(bucket as usize) {
            h.tasks += 1;
            h.tokens += tokens;
            h.points += points;
            if points > 0. {
                h.scored += tokens;
            }
        }
    })
}

fn pacing() -> Option<Vec<Hour>> {
    let mut hours = PACE.take()?.hours;
    for h in &mut hours {
        h.tokens_per_point = (h.points > 0.).then(|| h.scored / h.points)
    }
    Some(hours)
}

fn run(method: u32, data: &[u8]) -> Option<Vec<u8>> {
    match method {
        0 if data.is_empty() => {
            RANKER.with_borrow_mut(|state| serde_json::to_vec(&std::mem::take(state).finish()).ok())
        }
        1 if data.is_empty() => serde_json::to_vec(&pacing()?).ok(),
        3..=5 => calibration::run(method, data),
        6 if data.is_empty() => delivery::run(),
        7 => steps::run(data),
        8 if data.is_empty() => window::run(),
        9 if data.is_empty() => ledger::projection(),
        _ => None,
    }
}
thread_local! { static BUFFER:std::cell::RefCell<Vec<u8>>=const{std::cell::RefCell::new(Vec::new())}; }
#[unsafe(no_mangle)]
pub extern "C" fn reserve(n: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|b| {
        b.resize(n, 0);
        b.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn evaluate(method: u32) -> usize {
    BUFFER.with_borrow_mut(|b| {
        *b = run(method, b).unwrap_or_default();
        b.len()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    BUFFER.with_borrow(|b| b.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_counts_include_both_endpoints_and_preserve_invalid_counts() {
        let fold = |at, input| fallback_total(5., 1., 4., at, input, 3., 2.);
        assert_eq!(fold(1., 1.), 7.);
        assert_eq!(fold(4., 7.), 11.);
        assert_eq!(fold(0., 7.), 5.);
        assert_eq!(fold(5., 7.), 5.);
        assert_eq!(fold(f64::NAN, 7.), 5.);
        assert!(fold(2., f64::NAN).is_nan());
    }
    fn bytes(v: &[f64]) -> Vec<u8> {
        v.iter().flat_map(|v| v.to_le_bytes()).collect()
    }
    #[test]
    fn weights() {
        assert_eq!(weight([1., 100., 900., 10.]), (90., false));
        assert_eq!(weight([2., 100., f64::NAN, 10.]), (150., true));
        assert_eq!(weight([0., -100., -1., -1.]), (0., false));
    }
    #[test]
    fn single_account_storage_and_display_order() {
        let mut r = Ranker::default();
        for id in [1., 1., 2., 1., 3., 2.] {
            r.push([1., 1., 0., 0., 7., -id, 0., 0.]).unwrap();
            if id == 1. && r.groups[0].runs <= 2 {
                assert_eq!(r.groups[0].accounts.capacity(), 0);
            }
        }
        r.positions = vec![2, 0, 1];
        let result = r.finish();
        assert_eq!(result.entries[0].accounts, [1, 2, 0]);
        assert_eq!(result.accounts[0].0, 1);
        assert_eq!(result.all_accounts[1].0, 2);
    }
    #[test]
    fn stable_cutoff_and_legacy_accounts() {
        let mut v = vec![];
        for i in 0..99 {
            v.extend([
                1.,
                1.,
                0.,
                0.,
                1.,
                if i % 2 == 0 { -1. } else { 2. },
                (i * 3 + 2 - i % 3) as f64,
                i as f64,
            ]);
        }
        let r = ranking(&bytes(&v)).unwrap();
        assert_eq!(r.accounts, [(0, 50., 50.5), (usize::MAX, 49., 49.5)]);
        assert_eq!(r.entries.len(), 90);
        assert_eq!(r.entries[0].row, 2);
        assert_eq!(r.entries[89].row, 87);
    }
    #[test]
    fn streamed_owners_keep_their_first_ordinal_and_reset_between_windows() {
        assert!(rank_run(1., 0., 0., 0., 7., -1., 2.));
        assert!(rank_run(1., 3., 0., 0., 7., -1., 5.));
        assert!(rank_run(1., 3., 0., 0., 7., 2., 2.));
        let data = run(0, &[]).unwrap();
        let ranking: serde_json::Value = serde_json::from_slice(&data).unwrap();
        assert_eq!(ranking["entries"][0]["row"], 0);
        assert_eq!(ranking["entries"][0]["runs"], 2);
        assert_eq!(ranking["entries"][1]["row"], 1);
        let data = run(0, &[]).unwrap();
        let empty: serde_json::Value = serde_json::from_slice(&data).unwrap();
        assert_eq!(empty["entries"].as_array().unwrap().len(), 0);
        assert!(!rank_run(1., 3., 0., 0., 7., 0., 2.));
    }
    #[test]
    fn hourly_boundaries_and_missing_data() {
        assert!(begin_pacing(0., 3. * HOUR, 95.));
        pace_sample(-1., 4., HOUR, 1.);
        pace_sample(0., 5., HOUR, 1.);
        pace_sample(HOUR, 10., HOUR, 5.);
        pace_sample(3. * HOUR, 50., 0., 40.);
        pace_work(0., 100., 0.);
        pace_work(0., 20., 2.);
        pace_work(-1., 10., 1.);
        pace_work(0.5, 10., 1.);
        let h = pacing().unwrap();
        assert!(pacing().is_none());
        assert_eq!(h[0].sustainable_percent, Some(90.));
        assert_eq!(h[0].burn_percent, Some(1.));
        assert_eq!(h[0].tokens, 120.);
        assert_eq!(h[0].tokens_per_point, Some(10.));
        assert_eq!(h[1].sustainable_percent, None);
        assert_eq!(h[2].used_percent, None);
    }
    #[test]
    fn malformed_input() {
        assert!(ranking(&[0; 63]).is_none());
        assert!(ranking(&[0; 64]).is_none());
        assert!(run(1, &[0; 33]).is_none());
        assert!(!begin_pacing(0., 24. * 367. * HOUR, 90.));
    }
}

#[test]
fn scalar_weight_matches_ranking() {
    for model in [0., 1., 2.] {
        for input in [-1., 0., 12., f64::INFINITY] {
            for cache in [f64::NAN, -3., 0., 3., 200.] {
                let pair = weight([model, input, cache, 19.]);
                assert_eq!(run_weight(model, input, cache, 19.), pair.0);
                assert_eq!(weight_estimated(model, input, cache), pair.1);
            }
        }
    }
}
