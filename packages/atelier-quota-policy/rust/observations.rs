//! One chronological pass per account. Invalid and switched samples break the
//! burn chain, even though they do not contribute to the projected rate.
use super::HOUR;

#[derive(Default)]
struct Account {
    unreadable: Option<f64>,
    previous: Option<(f64, f64)>,
    burn: f64,
    coverage: f64,
}

fn valid(used: f64) -> bool {
    (0.0..=100.0).contains(&used)
}

impl Account {
    fn sample(&mut self, now: f64, at: f64, used: f64, matches: bool) {
        if !(at <= now) {
            return;
        }
        if valid(used) {
            self.unreadable = None;
        } else {
            self.unreadable.get_or_insert(at);
        }
        if at < now - 6.0 * HOUR {
            return;
        }
        if !valid(used) || !matches {
            self.previous = None;
            return;
        }
        if let Some((before, value)) = self.previous {
            if at > before && used >= value {
                self.coverage += at - before;
                self.burn += used - value;
            }
        }
        self.previous = Some((at, used));
    }
}

#[derive(Default)]
struct Pool {
    count: usize,
    remaining: f64,
    cap: f64,
    rate: f64,
    coverage: f64,
    reset: Option<f64>,
}

impl Pool {
    fn add(&mut self, account: &Account, used: f64, cap: f64, reset: f64, now: f64) {
        self.count += 1;
        self.remaining += (cap - used).max(0.0);
        self.cap += cap;
        if reset.is_finite() && reset > now {
            self.reset = Some(self.reset.map_or(reset, |first| first.min(reset)));
        }
        if account.coverage >= HOUR {
            self.rate += account.burn / account.coverage;
            self.coverage = self.coverage.max(account.coverage);
        }
    }
    fn projection(&self, now: f64, low: f64) -> (f64, Option<f64>, bool) {
        let percent = self.remaining / self.cap * 100.0;
        let eta = self.remaining / self.rate;
        let exhaust = (self.rate > 0.0 && self.reset.map_or(true, |reset| now + eta < reset))
            .then_some(now + eta);
        let predicted = self.reset.is_some() && exhaust.is_some() && eta <= 24.0 * HOUR;
        (percent, exhaust, percent < low || predicted)
    }
}

#[cfg(target_arch = "wasm32")]
mod bridge {
    use super::*;
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn select(i: usize) -> bool;
        fn sample_time(i: usize) -> f64;
        fn sample_usage(i: usize) -> f64;
        fn same_account(i: usize) -> bool;
        fn weekly_usage() -> f64;
        fn weekly_reset() -> f64;
        fn cap_percent() -> f64;
        fn has_account() -> bool;
        fn sprint() -> bool;
        fn latched() -> bool;
        fn report_account(
            since: f64,
            unreadable: bool,
            release_all: bool,
            release_other: bool,
            eligible: bool,
            pace: i32,
            low_usage: bool,
            low_remaining: bool,
            surplus: bool,
            recent: f64,
            sustainable: f64,
            ratio: f64,
        );
        fn report_pool(percent: f64, reset: f64, exhaust: f64, coverage: f64, active: bool);
    }
    #[no_mangle]
    pub extern "C" fn observe(
        now: f64,
        checked: f64,
        providers: usize,
        samples: usize,
        low_usage: f64,
        low_remaining: f64,
        surplus: f64,
        lead: f64,
        pool_enabled: bool,
    ) {
        if checked > now || now - checked > 300_000.0 {
            return;
        }
        let mut pool = Pool::default();
        let (order, mut slots) = if providers > 0 {
            crate::history::prepare(samples).unzip()
        } else {
            (None, None)
        };
        // The host supplies scalar values and consumes reports synchronously.
        // The gain callback may borrow numeric positions only for its own prefix.
        unsafe {
            for p in 0..providers {
                if !select(p) {
                    continue;
                }
                let mut account = Account::default();
                let mut selection = crate::history::Selection::default();
                let used = weekly_usage();
                let reset = weekly_reset();
                let readable = valid(used);
                let known = readable && has_account();
                let eligible = known && reset.is_finite() && reset > now;
                let running = sprint();
                let pace = eligible && !running;
                for pos in 0..order.map_or(samples, |rows| rows.len()) {
                    let i = order.map_or(pos, |rows| rows[pos] as usize);
                    let at = sample_time(i);
                    if at <= now {
                        let usage = sample_usage(i);
                        let matches = same_account(i);
                        account.sample(now, at, usage, matches);
                        if pace && matches && valid(usage) {
                            selection.add(i, &mut slots, || crate::history::indices(samples));
                        }
                    }
                }
                let active = !readable
                    && account
                        .unreadable
                        .is_some_and(|since| now - since >= HOUR / 2.0);
                let remaining = 100.0 - used;
                let cap = if readable { cap_percent() } else { 0. };
                if readable {
                    pool.add(&account, used, cap, reset, now);
                }
                let verdict = if pace {
                    crate::wasm::decide(&selection, slots.as_deref(), cap, latched())
                } else {
                    None
                };
                // Deliver measured values and the decision together. No
                // temporary reading can survive into another account.
                let (status, rates) = match verdict {
                    None => (-1, [0.; 3]),
                    Some(crate::Verdict::OverCap) => (2, [0.; 3]),
                    Some(crate::Verdict::Measured(active, r)) => (
                        active as i32,
                        [r.recent, r.sustainable, r.ratio].map(crate::display_rate),
                    ),
                };
                report_account(
                    account.unreadable.unwrap_or(f64::NAN),
                    active,
                    running || active,
                    known,
                    eligible,
                    status,
                    used < low_usage,
                    remaining < low_remaining,
                    remaining > surplus && reset - now <= lead * HOUR,
                    rates[0],
                    rates[1],
                    rates[2],
                );
            }
            if pool.count != 0 {
                let (percent, exhaust, low) = pool.projection(now, low_remaining);
                report_pool(
                    percent,
                    pool.reset.unwrap_or(f64::NAN),
                    exhaust.unwrap_or(f64::NAN),
                    pool.coverage,
                    pool_enabled && low,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn broken_chains_and_window() {
        let mut a = Account::default();
        for (at, used, matches) in [
            (-7., 1., true),
            (-6., 3., true),
            (-5., 6., true),
            (-4., 9., false),
            (-3., 10., true),
            (-2., f64::NAN, true),
            (-1., 20., true),
            (0., f64::NAN, false),
            (1., 24., true),
        ] {
            a.sample(0., at * HOUR, used, matches);
        }
        assert_eq!((a.burn, a.coverage, a.unreadable), (3., HOUR, Some(0.)));
    }
    #[test]
    fn exact_reset_prevents_projection() {
        let mut pool = Pool::default();
        let a = Account {
            burn: 10.,
            coverage: HOUR,
            ..Account::default()
        };
        pool.add(&a, 80., 90., HOUR, 0.);
        assert_eq!(pool.projection(0., 10.).1, None);
        pool.reset = Some(HOUR + 1.);
        assert_eq!(pool.projection(0., 10.).1, Some(HOUR));
        assert!(pool.projection(0., 10.).2);
        pool.reset = None;
        assert!(!pool.projection(0., 10.).2);
    }
}
