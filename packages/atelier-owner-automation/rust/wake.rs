//! Only time stamps, scores and state tags cross the ABI. The host owns
//! admission, evidence, wake receipts, cursor advancement and all effects.
mod bootstrap;
mod sweep;
use std::cell::Cell;
const COALESCE: f64 = 3. * 3600000.;
const MIN_SCORE: f64 = 80.;
const DROP: f64 = 5.;
#[no_mangle]
pub extern "C" fn interval() -> f64 {
    COALESCE
}
#[no_mangle]
pub extern "C" fn minimum() -> f64 {
    MIN_SCORE
}
#[no_mangle]
pub extern "C" fn drop_size() -> f64 {
    DROP
}
#[no_mangle]
pub extern "C" fn low(score: f64) -> bool {
    score < MIN_SCORE
}
#[no_mangle]
pub extern "C" fn fell(previous: f64, score: f64) -> bool {
    previous - score >= DROP
}
#[no_mangle]
pub extern "C" fn due(now: f64, last: f64) -> bool {
    now - last >= COALESCE
}
#[no_mangle]
pub extern "C" fn remind(elapsed: f64, limit: f64, acknowledged: bool) -> bool {
    elapsed >= limit && !acknowledged
}
#[no_mangle]
pub extern "C" fn disposition(project: bool, same: bool, state: i32) -> i32 {
    if same {
        0
    } else if project || !(0..5).contains(&state) {
        1
    } else {
        2
    }
}

#[derive(Clone, Copy)]
struct Range {
    min: f64,
    max: f64,
    classified: f64,
    urgent: bool,
}
thread_local! {static WINDOW:Cell<Range>=const{Cell::new(Range{min:f64::INFINITY,max:f64::NEG_INFINITY,classified:f64::NEG_INFINITY,urgent:false})};}

#[no_mangle]
pub extern "C" fn observe(time: f64, classified: f64, urgent: bool) {
    let prior = WINDOW.get();
    WINDOW.set(Range {
        min: prior.min.min(time),
        max: prior.max.max(time),
        classified: prior.classified.max(classified),
        urgent: prior.urgent || urgent,
    })
}
#[no_mangle]
pub extern "C" fn first() -> f64 {
    WINDOW.get().min
}
#[no_mangle]
pub extern "C" fn until() -> f64 {
    WINDOW.get().max + 1.
}
// Cover the complete original interval, including gaps. Older policies may
// return a text with a different timestamp than the cached classification.
// Limit repeated setup work for hosts that scan owner memberships per read.
#[no_mangle]
pub extern "C" fn read_windows() -> u32 {
    let hours = (until() - first()) / 3_600_000.;
    (hours / 6.).ceil().clamp(1., 8.) as u32
}
#[no_mangle]
pub extern "C" fn boundary(index: u32) -> f64 {
    let count = read_windows();
    if index == 0 {
        first()
    } else if index >= count {
        until()
    } else {
        first() + ((until() - first()) * index as f64 / count as f64).floor()
    }
}

#[no_mangle]
pub extern "C" fn dialogue_since(now: f64) -> f64 {
    now - 7. * 24. * 3_600_000.
}

#[no_mangle]
pub extern "C" fn cursor() -> f64 {
    WINDOW.get().classified
}
#[no_mangle]
pub extern "C" fn urgent() -> bool {
    WINDOW.get().urgent
}

// One isolated instance per snapshot. The calling host keeps message text
// and stores the high-water timestamp only when the wake is acknowledged.
thread_local! {
    static SIGNALS:Cell<(u32,f64,u32)>=const{Cell::new((0,f64::NEG_INFINITY,0))};
}
// Bit 0 selects the newest changed records. Bit 1 independently selects
// untriaged records from all open signals, regardless of the cursor.
#[no_mangle]
pub extern "C" fn signal(at: f64, cursor: f64, all: bool, triaged: bool, limit: u32) -> u32 {
    let (n, latest, open) = SIGNALS.get();
    let changed = all || at > cursor;
    SIGNALS.set((
        n + changed as u32,
        if changed { latest.max(at) } else { latest },
        open + (!triaged) as u32,
    ));
    (changed && n < limit) as u32 | (((!triaged && open < limit) as u32) << 1)
}
#[no_mangle]
pub extern "C" fn untriaged() -> u32 {
    SIGNALS.get().2
}
#[no_mangle]
pub extern "C" fn signal_count() -> u32 {
    SIGNALS.get().0
}
#[no_mangle]
pub extern "C" fn latest_signal() -> f64 {
    SIGNALS.get().1
}
#[no_mangle]
pub extern "C" fn coverage(
    now: f64,
    checked: f64,
    stale: f64,
    already_seen: bool,
    last: f64,
    cooldown: f64,
) -> bool {
    now - checked > stale && !already_seen && now - last >= cooldown
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inclusive_limits() {
        assert!(low(79.99) && !low(80.) && !low(f64::NAN));
        assert!(fell(85., 80.) && !fell(85., 80.01));
        assert!(due(COALESCE, 0.) && !due(COALESCE, 1.));
        assert!(remind(100., 100., false) && !remind(101., 100., true));
    }
    #[test]
    fn distinguishes_silent_updates() {
        assert_eq!(disposition(false, true, 0), 0);
        assert_eq!(disposition(true, false, 4), 1);
        assert_eq!(disposition(false, false, -1), 1);
        assert_eq!(disposition(false, false, 4), 2);
    }
    #[test]
    fn signal_boundaries() {
        assert_eq!(signal(10., 10., false, false, 1), 2);
        assert_eq!(signal(f64::NAN, 10., false, true, 1), 0);
        for i in 0..160000 {
            assert_eq!(signal(11. + i as f64, 10., false, true, 8), (i < 8) as u32);
        }
        assert_eq!(signal(20., 10., false, false, 1), 0);
        assert_eq!(untriaged(), 2);
        assert_eq!((signal_count(), latest_signal()), (160001, 160010.));
        assert!(!coverage(100., 50., 50., false, 0., 0.));
        assert!(!coverage(100., 49., 50., true, 0., 0.));
        assert!(coverage(100., 49., 50., false, 20., 80.));
    }

    #[test]
    fn independent_time_axes() {
        observe(900., 700., false);
        observe(300., 800., true);
        observe(500., 400., false);
        assert_eq!(
            (first(), until(), cursor(), urgent()),
            (300., 901., 800., true)
        );
    }
}

#[cfg(test)]
mod windows {
    use super::*;
    #[test]
    fn ordered_windows_cover_distant_observations_without_skipping_a_millisecond() {
        observe(100., 2., false);
        assert_eq!(read_windows(), 1);
        observe(100. + 6. * 3_600_000., 3., true);
        assert_eq!(read_windows(), 2);
        observe(200. + 30. * 24. * 3_600_000., 4., false);
        assert_eq!(read_windows(), 8);
        assert_eq!(boundary(0), 100.);
        for i in 0..8 {
            assert!(boundary(i) < boundary(i + 1));
            assert_eq!(boundary(i).fract(), 0.);
        }
        assert_eq!(boundary(8), 201. + 30. * 24. * 3_600_000.);
        assert_eq!(cursor(), 4.);
        assert!(urgent());
        assert_eq!(dialogue_since(604_800_100.), 100.);
    }
}
