//! Fixed counters for each ledger kind. The host retains only rows it displays.
//! A subagent can contribute to either population. Unknown kinds still count
//! in the denominator, matching the pre-existing SQL window.
use std::cell::RefCell;
type Counts = [f64; 7];
const GROUPS: [(u32, bool); 8] = [
    (0, true),
    (1, true),
    (1, false),
    (2, true),
    (3, false),
    (4, false),
    (5, false),
    (6, false),
];
const SUBAGENT_OVERHEAD: usize = 2;
#[derive(Default)]
struct Window {
    total: f64,
    buckets: [Counts; 8],
}
impl Window {
    fn add(&mut self, kind: u32, task: bool, row: Counts) {
        self.total += row[6];
        if let Some(i) = GROUPS.iter().position(|&group| group == (kind, task)) {
            for (total, n) in self.buckets[i].iter_mut().zip(row) {
                *total += n;
            }
        }
    }
    fn rows(&self) -> Vec<(u32, bool, Counts, f64)> {
        GROUPS
            .iter()
            .enumerate()
            .filter_map(|(i, &(kind, task))| {
                let counts = self.buckets[i];
                if i == SUBAGENT_OVERHEAD && counts[0] == 0. {
                    return None;
                }
                let share = if self.total > 0. {
                    counts[6] / self.total
                } else {
                    0.
                };
                Some((kind, task, counts, share))
            })
            .collect()
    }
}
thread_local! {
    static WINDOW:RefCell<Window>=RefCell::new(Window::default());
}
#[unsafe(no_mangle)]
pub extern "C" fn window_usage(
    kind: u32,
    task: bool,
    requests: f64,
    input: f64,
    write: f64,
    cached: f64,
    output: f64,
    reasoning: f64,
    headline: f64,
) {
    WINDOW.with_borrow_mut(|w| {
        w.add(
            kind,
            task,
            [requests, input, write, cached, output, reasoning, headline],
        )
    });
}
pub fn run() -> Option<Vec<u8>> {
    WINDOW.with_borrow(|w| serde_json::to_vec(&(w.total, w.rows())).ok())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn subagents_preserve_order_and_partition() {
        let mut w = Window::default();
        assert_eq!(w.rows().len(), 7);
        let row = [1., 2., 3., 4., 5., 6., 7.];
        w.add(1, false, row);
        w.add(1, true, row);
        w.add(1, true, row);
        w.add(u32::MAX, false, row);
        let rows = w.rows();
        assert_eq!(rows.len(), 8);
        assert_eq!(rows[1], (1, true, row.map(|x| x * 2.), 0.5));
        assert_eq!(rows[2], (1, false, row, 0.25));
        assert_eq!(rows[3], (2, true, [0.; 7], 0.));
    }
}
