//! Score jobs travel as timestamps and a view bit. Text and proposal bodies
//! remain on the host. A scheduled pass keeps at most eight ordinary jobs.
use std::{cell::RefCell, cmp::Ordering};

#[derive(Clone, Copy)]
struct Job {
    tried: f64,
    viewed: bool,
    written: f64,
}

impl Job {
    fn order(&self, other: &Self) -> Ordering {
        (self.tried > 0.)
            .cmp(&(other.tried > 0.))
            .then_with(|| other.viewed.cmp(&self.viewed))
            .then_with(|| {
                self.tried
                    .partial_cmp(&other.tried)
                    .unwrap_or(Ordering::Equal)
            })
            .then_with(|| {
                other
                    .written
                    .partial_cmp(&self.written)
                    .unwrap_or(Ordering::Equal)
            })
    }
}

#[no_mangle]
pub extern "C" fn pass_size() -> usize {
    8
}

#[no_mangle]
pub extern "C" fn score_order(a: f64, av: bool, at: f64, b: f64, bv: bool, bt: f64) -> i32 {
    Job {
        tried: a,
        viewed: av,
        written: at,
    }
    .order(&Job {
        tried: b,
        viewed: bv,
        written: bt,
    }) as i32
}

thread_local! {static PASS:RefCell<Vec<Job>>=const{RefCell::new(Vec::new())};}

#[no_mangle]
pub extern "C" fn offer_score(tried: f64, viewed: bool, written: f64, limit: usize) -> usize {
    PASS.with_borrow_mut(|jobs| {
        let limit = limit.min(pass_size());
        let job = Job {
            tried,
            viewed,
            written,
        };
        // Place new entries after ties, exactly like the stable full queue.
        let slot = jobs.partition_point(|old| old.order(&job) != Ordering::Greater);
        if slot >= limit {
            return 0;
        }
        jobs.insert(slot, job);
        jobs.truncate(limit);
        slot + 1
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_admission_preserves_priority() {
        assert_eq!(offer_score(20., true, 2., 3), 1);
        assert_eq!(offer_score(0., false, 1., 3), 1);
        assert_eq!(offer_score(0., true, 0., 3), 1);
        assert_eq!(offer_score(0., false, 1., 3), 3);
        assert_eq!(offer_score(0., false, 1., 3), 0);
        assert_eq!(offer_score(0., false, 2., 3), 2);
        assert_eq!(offer_score(1., true, 3., 3), 0);
        assert_eq!(score_order(3., false, 1., 5., false, 10.), -1);
        assert_eq!(score_order(7., true, 1., 1., false, 11.), -1);
    }
}
