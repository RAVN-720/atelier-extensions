//! IDs are local to one durable queue snapshot. Slot zero represents a
//! running canvas or a row deferred to the next pass.
mod mentions;
mod attachments;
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
// The low bits distinguish queued, done, failed and disabled. A queued
// recipient delays completion even if another recipient has already failed.
#[no_mangle]
pub extern "C" fn settlement(queued: bool, failed: i32, disabled: i32) -> u32 {
    let (outcome, index) = if failed >= 0 {
        (2, failed + 1)
    } else if disabled >= 0 {
        (3, disabled + 1)
    } else {
        (1, 0)
    };
    ((index as u32) << 2) | if queued { 0 } else { outcome }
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
        assert_eq!(settlement(false, -1, -1), 1);
        assert_eq!(settlement(false, -1, 0), 7);
        assert_eq!(settlement(false, 2, 0), 14);
        assert_eq!(settlement(true, 2, 0), 12);
    }
}
