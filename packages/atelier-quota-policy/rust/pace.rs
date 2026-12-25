//! Synchronous quota policy. The host keeps the original samples and computes
//! the high-water gains so every policy uses the same reset/flicker semantics.
#![cfg_attr(target_arch = "wasm32", no_std)]

mod observations;
mod history;
mod sprint;
#[cfg(any(test, target_arch = "wasm32"))]
mod queries;
#[cfg(any(test, target_arch = "wasm32"))]
mod report;
const HOUR: f64 = 3_600_000.0;
#[no_mangle]
pub extern "C" fn auto_starts_at(reset: f64) -> f64 {
    reset - f64::from(sprint::LEAD_HOURS) * HOUR
}

#[no_mangle]
pub extern "C" fn changes_since(alarm: f64) -> f64 {
    alarm - 24.0 * HOUR
}

const WINDOW: f64 = 3.0 * HOUR;
const MIN_COVERAGE: f64 = 2.0 * HOUR;
const FIRE: f64 = 3.0;
const CLEAR: f64 = 1.5;

#[derive(Debug, PartialEq)]
struct Reading {
    at: f64,
    used: f64,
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
        at,
        used,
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

fn evaluate(
    h: &mut impl History,
    count: usize,
    cap: f64,
    latched: bool,
    exact: Option<f64>,
) -> Option<Verdict> {
    let last = count.checked_sub(1)?;
    if let Some(at) = exact {
        if h.at(last) != at {
            return None;
        }
    } else if h.used(last) >= cap {
        return Some(Verdict::OverCap);
    }
    let current = reading(h, count, cap)?;
    let active = if exact.is_some() {
        false
    } else if latched {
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
    mut publish: impl FnMut(f64, i32),
) {
    let mut events = events.peekable();
    let mut active = 0;
    for i in 0..(WINDOW / HOUR) as u32 {
        let hour = from + i as f64 * HOUR;
        while let Some((_, delta)) = events.next_if(|&(at, _)| at <= hour) {
            active += delta;
        }
        let mut peak = active;
        while let Some((_, delta)) = events.next_if(|&(at, _)| at < hour + HOUR) {
            active += delta;
            peak = peak.max(active);
        }
        publish(hour, peak);
    }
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
        fn next_event_time() -> f64;
        fn delta() -> i32;
        fn publish(hour: f64, peak: i32);
        fn at(i: usize) -> f64;
        fn used(i: usize) -> f64;
        fn has_reset(i: usize) -> bool;
        fn reset(i: usize) -> f64;
        fn prepare(count: usize);
        fn gain(i: usize) -> f64;
        fn elapsed(i: usize) -> f64;
        fn emit(at: f64, used: f64, recent: f64, sustainable: f64, ratio: f64, coverage: f64);
    }
    #[no_mangle]
    pub extern "C" fn peaks(from: f64) {
        hourly_peaks(
            from,
            core::iter::from_fn(|| unsafe {
                let at = next_event_time();
                if at.is_nan() {
                    None
                } else {
                    Some((at, delta()))
                }
            })
            .fuse(),
            |hour, peak| unsafe { publish(hour, peak) },
        );
    }
    struct Host;
    // Each index addresses the sorted account slice supplied by the caller.
    // No pointer or Rust reference crosses the Wasm boundary.
    impl History for Host {
        fn at(&self, i: usize) -> f64 {
            unsafe { at(i) }
        }
        fn used(&self, i: usize) -> f64 {
            unsafe { used(i) }
        }
        fn reset(&self, i: usize) -> Option<f64> {
            unsafe { has_reset(i).then(|| reset(i)) }
        }
        fn prepare_gains(&mut self, count: usize) {
            unsafe { prepare(count) }
        }
        fn step(&self, i: usize) -> (f64, f64) {
            unsafe { (gain(i), elapsed(i)) }
        }
    }

    #[no_mangle]
    pub extern "C" fn window() -> f64 {
        WINDOW
    }
    #[no_mangle]
    pub extern "C" fn minimum() -> f64 {
        MIN_COVERAGE
    }
    #[no_mangle]
    pub extern "C" fn fire() -> f64 {
        FIRE
    }
    #[no_mangle]
    pub extern "C" fn clear() -> f64 {
        CLEAR
    }
    #[no_mangle]
    pub extern "C" fn decide(count: usize, cap: f64, latched: bool, exact: bool, now: f64) -> i32 {
        match evaluate(&mut Host, count, cap, latched, exact.then_some(now)) {
            None => -1,
            Some(Verdict::OverCap) => 2,
            Some(Verdict::Measured(active, r)) => {
                unsafe { emit(r.at, r.used, r.recent, r.sustainable, r.ratio, r.coverage) }
                active as i32
            }
        }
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

// Only the newest eligible reading in a chronologically ordered poll
// can settle the cap early. Unordered callers still sort before deciding.
#[no_mangle]
pub extern "C" fn sample(
    matches: bool,
    connected: bool,
    used: f64,
    at: f64,
    now: f64,
    latest: bool,
    cap: f64,
) -> u32 {
    if !(matches && connected && (0.0..=100.0).contains(&used) && at <= now) {
        0
    } else if latest && used >= cap {
        2
    } else {
        1
    }
}

#[test]
fn only_latest_valid_sample_can_clear_a_capped_account() {
    assert_eq!(default_cap(false), 95.);
    assert_eq!(default_cap(true), 90.);
    for cap in [0., 72., 90., 95., 100.] {
        assert_eq!(sample(true, true, cap, 1., 1., true, cap), 2);
        assert_eq!(sample(true, true, cap, 1., 1., false, cap), 1);
        assert_eq!(sample(true, false, cap, 1., 1., true, cap), 0);
        assert_eq!(sample(false, true, cap, 1., 1., true, cap), 0);
        assert_eq!(sample(true, true, cap, 2., 1., true, cap), 0);
        assert_eq!(sample(true, true, f64::NAN, 1., 1., true, cap), 0);
    }
}
