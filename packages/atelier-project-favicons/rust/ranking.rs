//! The host interns canonical URLs. Rank only numeric slots, keeping the
//! position of the first winning occurrence for each URL.
use std::{cell::RefCell, cmp::Ordering};
#[derive(Clone, Copy)]
struct Choice {
    order: f64,
    priority: i32,
    index: u32,
    id: u32,
}
impl Choice {
    fn compare(&self, other: &Self) -> Ordering {
        self.priority
            .cmp(&other.priority)
            .then_with(|| {
                self.order
                    .partial_cmp(&other.order)
                    .unwrap_or(Ordering::Equal)
            })
            .then(self.index.cmp(&other.index))
    }
}
#[derive(Default)]
struct Ranking {
    choices: Vec<Choice>,
    order: Vec<u32>,
}
impl Ranking {
    fn push(&mut self, c: Choice) {
        if c.id as usize == self.choices.len() {
            self.choices.push(c)
        } else {
            let previous = &mut self.choices[c.id as usize];
            if c.compare(previous).is_lt() {
                *previous = c
            }
        }
    }
    fn finish(&mut self) -> &[u32] {
        self.choices.sort_unstable_by(Choice::compare);
        self.order.clear();
        self.order.extend(self.choices.drain(..).map(|c| c.id));
        &self.order
    }
}
thread_local! {static RANK:RefCell<Ranking>=RefCell::new(Ranking::default());}
#[no_mangle]
pub extern "C" fn candidate(id: u32, index: u32, priority: i32, order: f64, svg: bool, ico: bool) {
    let priority = priority - (svg as i32) * 40 + (ico as i32) * 30;
    RANK.with_borrow_mut(|r| {
        r.push(Choice {
            id,
            index,
            priority,
            order,
        })
    });
}
#[no_mangle]
pub extern "C" fn ranked() -> *const u32 {
    RANK.with_borrow_mut(|r| {
        // For already ordered candidates the caller owns the exact result.
        if r.choices
            .windows(2)
            .all(|pair| !pair[0].compare(&pair[1]).is_gt())
        {
            r.choices.clear();
            std::ptr::null()
        } else {
            r.finish().as_ptr()
        }
    })
}
#[test]
fn ordered_input_needs_no_permutation() {
    candidate(0, 0, 0, 0., false, false);
    candidate(1, 1, 1, 0., false, false);
    assert!(ranked().is_null());
    candidate(0, 0, 1, 0., false, false);
    candidate(1, 1, 0, 0., false, false);
    assert!(!ranked().is_null());
}

#[test]
fn order_uses_the_winning_position() {
    let mut r = Ranking::default();
    for (index, (id, priority, order)) in [
        (0, 1, -1.),
        (1, 0, 0.),
        (0, 0, -0.),
        (2, 0, 0.),
        (1, 0, -0.),
    ]
    .into_iter()
    .enumerate()
    {
        r.push(Choice {
            id,
            index: index as u32,
            priority,
            order,
        });
    }
    assert_eq!(r.finish(), [1, 0, 2]);
    assert!(r.finish().is_empty());
}
#[test]
fn extension_scores_can_combine() {
    candidate(0, 0, 0, 0., false, false);
    candidate(1, 1, 0, 0., true, true);
    candidate(2, 2, 0, 0., false, true);
    candidate(3, 3, 0, 0., true, false);
    RANK.with_borrow_mut(|r| assert_eq!(r.finish(), [3, 1, 0, 2]));
}
