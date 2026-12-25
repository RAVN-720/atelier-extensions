//! Compile browser read lifetimes into plain transition tables. Browser CSP
//! permits static data, and all promises, timers and cancellation stay local.
//! Lower four bits are the next state. Higher bits request host actions.
const BUSY: u16 = 1;
const AGAIN: u16 = 2;
const PAUSED: u16 = 4;
const DEAD: u16 = 8;

const START: u16 = 16;
const JOIN: u16 = 32;
const INVALIDATE: u16 = 64;
const ABORT: u16 = 128;
const NOTIFY: u16 = 256;
const SCHEDULE: u16 = 512;
const IMMEDIATE: u16 = 1024;

#[derive(Clone, Copy, Debug)]
enum Channel {
    Refresh,
    Invalidate,
    Enable,
    Disable,
    Finish,
    Reset,
    Stop,
}
fn channel(state: u16, event: Channel) -> u16 {
    use Channel::*;
    if state & DEAD != 0 {
        return DEAD;
    }
    match event {
        Stop => DEAD | INVALIDATE,
        Invalidate => state | AGAIN | INVALIDATE,
        Enable if state & PAUSED != 0 => (state & !PAUSED) | INVALIDATE,
        Disable if state & PAUSED == 0 => state | PAUSED | INVALIDATE,
        Refresh if state & PAUSED != 0 => state | AGAIN,
        Refresh if state & BUSY != 0 => state | AGAIN | JOIN,
        Refresh => BUSY | START,
        Finish if state & AGAIN != 0 && state & PAUSED == 0 => BUSY | START,
        Finish | Reset => state & !BUSY,
        _ => state,
    }
}

#[derive(Clone, Copy, Debug)]
enum Poll {
    Wake,
    Tick,
    Hide,
    Show,
    Failed,
    Delay,
    Idle,
    StopOnNull,
    Dispose,
}
fn poll(state: u16, event: Poll) -> u16 {
    use Poll::*;
    if state & DEAD != 0 {
        return DEAD;
    }
    match event {
        Dispose => DEAD | ABORT,
        Hide if state & PAUSED == 0 => (state & AGAIN) | PAUSED | ABORT | NOTIFY,
        Show if state & PAUSED != 0 => (state & AGAIN) | NOTIFY,
        Hide | Show => state,
        _ if state & PAUSED != 0 => state,
        Wake if state & BUSY != 0 => state | AGAIN,
        Tick if state & BUSY != 0 => state,
        Wake | Tick => state | BUSY | START,
        Failed | StopOnNull => 0,
        Idle | Delay if state & AGAIN != 0 => SCHEDULE | IMMEDIATE,
        Delay => SCHEDULE,
        Idle => 0,
    }
}
fn table<E: Copy + std::fmt::Debug>(events: &[E], next: fn(u16, E) -> u16) {
    for event in events {
        let row: Vec<_> = (0..16).map(|s| next(s, *event)).collect();
        print!(",\n  \"{event:?}\": {row:?}");
    }
}
fn main() {
    use Channel::*;
    use Poll::*;
    print!("{{\n  \"mask\": 15, \"busy\": {BUSY}, \"paused\": {PAUSED}, \"dead\": {DEAD},\n  \"start\": {START}, \"join\": {JOIN}, \"invalidate\": {INVALIDATE}, \"abort\": {ABORT}, \"notify\": {NOTIFY}, \"schedule\": {SCHEDULE}, \"immediate\": {IMMEDIATE}");
    table(
        &[Refresh, Invalidate, Enable, Disable, Finish, Reset, Stop],
        channel,
    );
    table(
        &[
            Wake, Tick, Hide, Show, Failed, Delay, Idle, StopOnNull, Dispose,
        ],
        poll,
    );
    println!("\n}}");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disabled_and_disposed_never_launch() {
        for state in 0..16 {
            if state & (PAUSED | DEAD) != 0 {
                for e in [Channel::Refresh, Channel::Finish] {
                    assert_eq!(channel(state, e) & (START | JOIN), 0);
                }
                for e in [Poll::Wake, Poll::Tick, Poll::Idle, Poll::Delay] {
                    assert_eq!(poll(state, e) & (START | SCHEDULE), 0);
                }
            }
        }
    }
    #[test]
    fn coalesces_invalidations_and_excludes_stale_results() {
        use Channel::*;
        let running = channel(0, Refresh) & 15;
        let dirty = channel(running, Refresh);
        assert_eq!(dirty & JOIN, JOIN);
        assert_eq!(channel(dirty & 15, Refresh), dirty);
        assert_eq!(channel(dirty & 15, Finish), START | BUSY);
        assert_eq!(channel(running, Invalidate), INVALIDATE | AGAIN | BUSY);
        assert_eq!(channel(running, Disable), INVALIDATE | PAUSED | BUSY);
        assert_eq!(channel(PAUSED | BUSY, Disable), PAUSED | BUSY);
        assert_eq!(channel(running, Finish), 0);
    }
    #[test]
    fn wake_during_a_read_obeys_each_clients_null_contract() {
        use Poll::*;
        let waiting = poll(BUSY, Wake);
        assert_eq!(poll(waiting, Idle), SCHEDULE | IMMEDIATE);
        assert_eq!(poll(waiting, StopOnNull), 0);
        assert_eq!(poll(waiting, Failed), 0);
        assert_eq!(poll(waiting, Hide), PAUSED | AGAIN | ABORT | NOTIFY);
    }
}
