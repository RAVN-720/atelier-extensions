//! Synchronous quota policy. The host keeps the original samples and computes
//! the high-water gains so every policy uses the same reset/flicker semantics.
#![cfg_attr(target_arch = "wasm32", no_std)]

mod history;
mod observations;
#[cfg(any(test, target_arch = "wasm32"))]
mod queries;
#[cfg(any(test, target_arch = "wasm32"))]
mod report;
mod sprint;
const HOUR: f64 = 3_600_000.0;
#[no_mangle]
pub extern "C" fn auto_starts_at(reset: f64) -> f64 {
    reset - f64::from(sprint::LEAD_HOURS) * HOUR
}

fn changes_since(alarm: f64) -> f64 {
    alarm - 24.0 * HOUR
}

const WINDOW: f64 = 3.0 * HOUR;
const MIN_COVERAGE: f64 = 2.0 * HOUR;
const FIRE: f64 = 3.0;
const CLEAR: f64 = 1.5;

#[derive(Debug, PartialEq)]
struct Reading {
    recent: f64,
    sustainable: f64,
    ratio: f64,
    coverage: f64,
}

trait History {
    fn at(&self, i: usize) -> f64;
    fn used(&self, i: usize) -> f64;
    fn reset(&self, i: usize) -> Option<f64>;
    fn prepare_gains(&mut self, count: usize);
    fn step(&self, i: usize) -> (f64, f64);
}

fn reading(h: &mut impl History, count: usize, cap: f64) -> Option<Reading> {
    let last = count.checked_sub(1)?;
    let at = h.at(last);
    let reset = h.reset(last)?;
    if reset <= at {
        return None;
    }
    // Compute gains over the entire prefix before restricting coverage.
    h.prepare_gains(count);
    let (mut burn, mut coverage) = (0.0, 0.0);
    for i in 1..count {
        if h.at(i - 1) > at - WINDOW {
            let (gain, elapsed) = h.step(i);
            burn += gain;
            coverage += elapsed;
        }
    }
    let used = h.used(last);
    let headroom = cap - used;
    if coverage < MIN_COVERAGE || headroom <= 0.0 {
        return None;
    }
    let recent = burn / coverage * HOUR;
    let sustainable = headroom / ((reset - at) / HOUR);
    Some(Reading {
        recent,
        sustainable,
        ratio: recent / sustainable,
        coverage,
    })
}

#[derive(Debug, PartialEq)]
enum Verdict {
    OverCap,
    Measured(bool, Reading),
}

fn evaluate(h: &mut impl History, count: usize, cap: f64, latched: bool) -> Option<Verdict> {
    let last = count.checked_sub(1)?;
    if h.used(last) >= cap {
        return Some(Verdict::OverCap);
    }
    let current = reading(h, count, cap)?;
    let active = if latched {
        current.ratio >= CLEAR
    } else {
        // A lookup by timestamp includes all ties, even for the prior tick.
        let before = if last > 0 && h.at(last - 1) == h.at(last) {
            count
        } else {
            last
        };
        let previous = reading(h, before, cap);
        current.ratio >= FIRE && previous.is_some_and(|r| r.ratio >= FIRE)
    };
    Some(Verdict::Measured(active, current))
}

// Deltas are grouped by timestamp so endings and starts at a shared
// boundary change the active count atomically. Each sample is [start,end).
fn hourly_peaks(
    from: f64,
    events: impl Iterator<Item = (f64, i32)>,
) -> [i32; (WINDOW / HOUR) as usize] {
    let mut events = events.peekable();
    let mut active = 0;
    core::array::from_fn(|i| {
        let hour = from + i as f64 * HOUR;
        while let Some((_, delta)) = events.next_if(|&(at, _)| at <= hour) {
            active += delta;
        }
        let mut peak = active;
        while let Some((_, delta)) = events.next_if(|&(at, _)| at < hour + HOUR) {
            active += delta;
            peak = peak.max(active);
        }
        peak
    })
}

// Round a displayed rate to tenths below ten, otherwise whole points.
// The no_std guest keeps the host's tie rule (toward positive infinity).
fn display_rate(value: f64) -> f64 {
    let scale = if value >= 10. { 1. } else { 10. };
    let amount = value * scale;
    if !amount.is_finite() || amount.abs() >= 4503599627370496. {
        return amount / scale;
    }
    let whole = amount as i64 as f64;
    let rem = amount - whole;
    let rounded = if rem >= 0.5 {
        whole + 1.
    } else if rem < -0.5 {
        whole - 1.
    } else {
        whole
    };
    rounded / scale
}

#[test]
fn labels_keep_threshold_and_half_ties() {
    for (n, expected) in [
        (9.95, 10.),
        (10.49, 10.),
        (10.5, 11.),
        (0.05, 0.1),
        (-1.25, -1.2),
        (-1.26, -1.3),
    ] {
        assert_eq!(display_rate(n), expected);
    }
    assert_eq!(display_rate(f64::INFINITY), f64::INFINITY);
    assert!(display_rate(f64::NAN).is_nan());
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        core::arch::wasm32::unreachable()
    }

    #[link(wasm_import_module = "env")]
    extern "C" {
        fn at(i: usize) -> f64;
        fn used(i: usize) -> f64;
        fn has_reset(i: usize) -> bool;
        fn reset(i: usize) -> f64;
        fn prepare(count: usize, first: usize, ptr: *const u32);
        fn gain(i: usize) -> f64;
        fn elapsed(i: usize) -> f64;
    }
    struct Host<'a> {
        first: usize,
        rows: Option<&'a [u32]>,
    }
    impl Host<'_> {
        fn index(&self, i: usize) -> usize {
            self.rows.map_or(self.first + i, |rows| rows[i] as usize)
        }
    }
    impl History for Host<'_> {
        fn at(&self, i: usize) -> f64 {
            unsafe { at(self.index(i)) }
        }
        fn used(&self, i: usize) -> f64 {
            unsafe { used(self.index(i)) }
        }
        fn reset(&self, i: usize) -> Option<f64> {
            let j = self.index(i);
            unsafe { has_reset(j).then(|| reset(j)) }
        }
        fn prepare_gains(&mut self, count: usize) {
            unsafe {
                prepare(
                    count,
                    self.first,
                    self.rows.map_or(core::ptr::null(), |rows| rows.as_ptr()),
                )
            }
        }
        fn step(&self, i: usize) -> (f64, f64) {
            unsafe { (gain(i), elapsed(i)) }
        }
    }

    #[no_mangle]
    pub extern "C" fn window() -> f64 {
        WINDOW
    }
    pub fn decide(
        account: &history::Selection,
        slots: Option<&[u32]>,
        cap: f64,
        latched: bool,
    ) -> Option<Verdict> {
        let mut host = Host {
            first: account.first,
            rows: account.rows(slots),
        };
        evaluate(&mut host, account.count, cap, latched)
    }
}

#[cfg(test)]
mod tests;

#[no_mangle]
pub extern "C" fn default_cap(claude: bool) -> f64 {
    if claude {
        90.0
    } else {
        95.0
    }
}

#[test]
fn default_caps() {
    assert_eq!(default_cap(false), 95.);
    assert_eq!(default_cap(true), 90.);
}
