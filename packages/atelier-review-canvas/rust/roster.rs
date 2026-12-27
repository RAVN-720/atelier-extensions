//! Compile owner polling and avatar scheduling for the CSP-restricted view.
const LIMIT: usize = 2;
const RETRIES: [u32; 3] = [10_000, 30_000, 60_000];

fn start(running: usize, ready: bool, loading: bool, delayed: bool) -> bool {
    running < LIMIT && !(ready || loading || delayed)
}

fn retry(stage: usize) -> (u32, usize) {
    let last = RETRIES.len() - 1;
    (RETRIES[stage.min(last)], (stage + 1).min(last))
}

fn main() {
    // Bits encode a confirmed image, a live request and a pending timer.
    let masks: Vec<_> = (0..=LIMIT)
        .map(|running| {
            (0..8).fold(0u8, |mask, state| {
                let run = start(running, state & 1 != 0, state & 2 != 0, state & 4 != 0);
                mask | ((run as u8) << state)
            })
        })
        .collect();
    let retries: Vec<_> = (0..RETRIES.len())
        .map(|stage| {
            let (delay, next) = retry(stage);
            [delay, next as u32]
        })
        .collect();
    println!(r#"{{"poll":5000,"start":{masks:?},"retries":{retries:?}}}"#);
}

#[test]
fn reserve_capacity_and_hold_after_three_failures() {
    assert!(start(1, false, false, false));
    assert!(!start(2, false, false, false));
    assert!(!start(0, true, false, false));
    assert!(!start(0, false, true, false));
    assert!(!start(0, false, false, true));
    assert_eq!(retry(0), (10_000, 1));
    assert_eq!(retry(1), (30_000, 2));
    assert_eq!(retry(2), (60_000, 2));
}
