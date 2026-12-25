//! IDs are local to one durable queue snapshot. Slot zero represents a
//! running canvas or a row deferred to the next pass.
mod attachments;
mod materialize;
mod mentions;
mod order;
mod pages;
fn whitespace(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}
use std::cell::RefCell;
const PER_HOST: usize = 3;
const PER_TURN: usize = 20;
#[derive(Default, Clone, Copy)]
struct Slot {
    batch: usize,
    responder: usize,
    items: usize,
}
#[derive(Default)]
struct Schedule {
    canvases: Vec<Slot>,
    hosts: Vec<usize>,
    batches: usize,
}
impl Schedule {
    fn ensure(&mut self, canvas: usize, host: usize) {
        if self.canvases.len() <= canvas {
            self.canvases.resize(canvas + 1, Slot::default());
        }
        if self.hosts.len() <= host {
            self.hosts.resize(host + 1, 0);
        }
    }
    fn active(&mut self, canvas: usize, host: usize) {
        self.ensure(canvas, host);
        self.canvases[canvas].items = PER_TURN;
        self.hosts[host] += 1;
    }
    fn admit(&mut self, canvas: usize, host: usize, responder: usize) -> usize {
        self.ensure(canvas, host);
        let slot = &mut self.canvases[canvas];
        if slot.items == 0 {
            if self.hosts[host] >= PER_HOST {
                return 0;
            }
            self.hosts[host] += 1;
            self.batches += 1;
            slot.batch = self.batches;
            slot.responder = responder;
        }
        if slot.items >= PER_TURN || slot.responder != responder {
            return 0;
        }
        slot.items += 1;
        slot.batch
    }
}
thread_local! {static QUEUE:RefCell<Schedule>=RefCell::new(Schedule::default());}
#[no_mangle]
pub extern "C" fn active(canvas: usize, host: usize) {
    QUEUE.with_borrow_mut(|s| s.active(canvas, host))
}
#[no_mangle]
pub extern "C" fn admit(canvas: usize, host: usize, responder: usize) -> usize {
    QUEUE.with_borrow_mut(|s| s.admit(canvas, host, responder))
}
// A disabled first recipient must not block later responders.
#[no_mangle]
pub extern "C" fn start_queued(enabled: bool, recipients: usize) -> bool {
    enabled || recipients > 1
}

// The low bits track the most severe completed outcome, bit 2 records
// pending work, and the upper bits identify the first error at that severity.
#[no_mangle]
pub extern "C" fn recipient(state: u32, status: u32, index: u32) -> u32 {
    match status {
        0 => state | 4,
        2 if state & 3 != 2 => ((index + 1) << 3) | (state & 4) | 2,
        3 if state & 3 == 1 => ((index + 1) << 3) | (state & 4) | 3,
        _ => state,
    }
}

#[no_mangle]
pub extern "C" fn settlement(state: u32) -> u32 {
    ((state >> 3) << 2) | if state & 4 != 0 { 0 } else { state & 3 }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn order_and_limits() {
        let mut s = Schedule::default();
        s.active(1, 1);
        assert_eq!(s.admit(1, 1, 1), 0);
        assert_eq!(s.admit(2, 1, 3), 1);
        assert_eq!(s.admit(2, 1, 4), 0);
        assert_eq!(s.admit(3, 1, 4), 2);
        assert_eq!(s.admit(4, 1, 4), 0);
        assert_eq!(s.admit(5, 2, 4), 3);
        for _ in 1..20 {
            assert_eq!(s.admit(2, 1, 3), 1);
        }
        assert_eq!(s.admit(2, 1, 3), 0);
    }
    #[test]
    fn settled_status_and_error_priority() {
        assert!(!start_queued(false, 1));
        assert!(start_queued(false, 2));
        assert!(start_queued(true, 1));
        for input in 0u32..4096 {
            let statuses: Vec<u32> = (0..6).map(|i| (input >> (2 * i)) & 3u32).collect();
            let state = statuses
                .iter()
                .enumerate()
                .fold(1, |s, (i, &v)| recipient(s, v, i as u32));
            let mut outcome = 1;
            for status in [2, 3] {
                if let Some(i) = statuses.iter().position(|&v| v == status) {
                    outcome = ((i as u32 + 1) << 2) | status;
                    break;
                }
            }
            if statuses.contains(&0) {
                outcome &= !3;
            }
            assert_eq!(settlement(state), outcome);
        }
    }
}

// Session instructions, run history and responder arrays are not part of
// the liveness check. Re-read generation and proof on every check.
const READS: &str = concat!(
    "SELECT status,token_hash,generation FROM canvas_reply_jobs WHERE id=?\0",
    "SELECT generation FROM canvas_sessions WHERE canvas_id=?\0",
    "SELECT id,title,current_rev FROM canvases WHERE host_kind=? AND host_id=? AND id<>?\0",
    "SELECT id FROM canvas_threads WHERE canvas_id=? AND removed_at IS NULL ORDER BY number\0",
);
#[no_mangle]
pub extern "C" fn reads_ptr() -> *const u8 {
    READS.as_ptr()
}
#[no_mangle]
pub extern "C" fn reads_len() -> usize {
    READS.len()
}

// A retry gets one fresh session, and only after the first attempt has
// released its transport, run context and image files.
#[no_mangle]
pub extern "C" fn retry_turn(
    owner: bool,
    recovery: bool,
    remaining: bool,
    validation: bool,
    missing: bool,
    unavailable: bool,
) -> bool {
    !owner && !recovery && remaining && (validation || missing || unavailable)
}
#[test]
fn one_retry_for_agent_only() {
    for flags in 0..64 {
        let bit = |i| flags & (1 << i) != 0;
        assert_eq!(
            retry_turn(bit(0), bit(1), bit(2), bit(3), bit(4), bit(5)),
            flags & 7 == 4 && flags >= 8
        );
    }
    assert_eq!(
        READS
            .split_terminator('\0')
            .map(|sql| sql.matches('?').count())
            .collect::<Vec<_>>(),
        [1, 1, 3, 1]
    );
}

// Untrusted responses never cross into Wasm. Reject oversized replies
// before trimming. Resumed sessions may still use a legacy envelope.
#[no_mangle]
pub extern "C" fn reply_oversize(length: f64, budget: f64) -> bool {
    length > budget
}
#[no_mangle]
pub extern "C" fn reply_route(marker: bool, jobs: usize) -> u32 {
    if !marker {
        1
    } else if jobs == 1 {
        2
    } else {
        3
    }
}
// Only after the host establishes that this is a validation error.
#[no_mangle]
pub extern "C" fn repair_message(reading_reply: bool, unchanged: bool) -> bool {
    reading_reply || unchanged
}
#[test]
fn reply_compatibility() {
    assert!(!reply_oversize(20., 20.));
    assert!(reply_oversize(21., 20.));
    assert_eq!(reply_route(false, 3), 1);
    assert_eq!(reply_route(true, 1), 2);
    assert_eq!(reply_route(true, 2), 3);
    assert!(!repair_message(false, false));
    assert!(repair_message(false, true));
    assert!(repair_message(true, false));
    assert!(repair_message(true, true));
}
