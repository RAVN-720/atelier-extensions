//! No access to models, credentials or the database. Workflow node labels
//! are interned by the host, including isolated start and acceptance nodes.
mod trials;
mod benchmarks;
use std::cell::RefCell;

#[no_mangle]
pub extern "C" fn cell(evidence: bool, uncertainty: f64, steps: f64) -> u32 {
    if !evidence
        || !matches!(uncertainty, 0. | 1. | 2.)
        || !steps.is_finite()
        || steps < 1.
        || steps.fract() != 0.
    {
        return 0;
    }
    let workload = if steps <= 3. {
        1
    } else if steps <= 7. {
        2
    } else {
        3
    };
    ((uncertainty as u32 + 1) << 2) | workload
}

#[derive(Default)]
struct Comparison {
    total: u32,
    passed: u32,
    reported: u32,
    input: f64,
    output: f64,
    cached: f64,
}
impl Comparison {
    fn add(&mut self, passed: bool, input: f64, output: f64, cached: f64) {
        self.total += 1;
        self.passed += passed as u32;
        if input > 0. && output >= 0. && input.is_finite() && output.is_finite() {
            self.reported += 1;
            self.input += input;
            self.output += output;
            self.cached += cached;
        }
    }
    fn coverage(&self) -> f64 {
        self.reported as f64 / self.total as f64
    }
}

thread_local! {
    static COUNTS: RefCell<Comparison> = RefCell::new(Comparison::default());
    static EDGES: RefCell<Vec<u32>> = const {RefCell::new(Vec::new())};
}
#[no_mangle]
pub extern "C" fn reset() {
    COUNTS.set(Comparison::default())
}
#[no_mangle]
pub extern "C" fn observe(passed: bool, input: f64, output: f64, cached: f64) {
    COUNTS.with_borrow_mut(|c| c.add(passed, input, output, cached))
}
#[no_mangle]
pub extern "C" fn coverage() -> f64 {
    COUNTS.with_borrow(Comparison::coverage)
}
#[no_mangle]
pub extern "C" fn passed() -> u32 {
    COUNTS.with_borrow(|c| c.passed)
}
#[no_mangle]
pub extern "C" fn tokens(which: u32) -> f64 {
    COUNTS.with_borrow(|c| match which {
        0 => c.input,
        1 => c.output,
        _ => c.cached,
    })
}

#[no_mangle]
pub extern "C" fn edge(from: u32, to: u32) {
    EDGES.with_borrow_mut(|data| data.extend([from, to]))
}

// Forward-star adjacency keeps one link per directed edge. Mark before
// pushing so cycles and duplicate links never grow the stack past V.
fn reaches(nodes: usize, start: usize, goal: usize, edges: &[u32]) -> bool {
    if start >= nodes || goal >= nodes || edges.len() % 2 != 0 {
        return false;
    }
    let mut head = vec![usize::MAX; nodes];
    let mut links = Vec::with_capacity(edges.len() / 2);
    for pair in edges.chunks_exact(2) {
        let (from, to) = (pair[0] as usize, pair[1] as usize);
        if from >= nodes || to >= nodes {
            return false;
        }
        links.push(std::mem::replace(&mut head[from], links.len()));
    }
    let mut seen = vec![false; nodes];
    seen[start] = true;
    let mut stack = vec![start];
    while let Some(current) = stack.pop() {
        if current == goal {
            return true;
        }
        let mut link = head[current];
        while link != usize::MAX {
            let next = edges[2 * link + 1] as usize;
            if !std::mem::replace(&mut seen[next], true) {
                stack.push(next);
            }
            link = links[link];
        }
    }
    false
}
#[no_mangle]
pub extern "C" fn downstream(nodes: usize, start: usize, goal: usize) -> bool {
    EDGES.with_borrow(|edges| reaches(nodes, start, goal, edges))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_and_bins() {
        assert_eq!(cell(false, 0., 1.), 0);
        assert_eq!(cell(true, 0., 3.), 5);
        assert_eq!(cell(true, 1., 4.), 10);
        assert_eq!(cell(true, 1., 7.), 10);
        assert_eq!(cell(true, 2., 8.), 15);
        for x in [0., -1., 1.5, f64::INFINITY, f64::NAN] {
            assert_eq!(cell(true, 1., x), 0);
        }
    }
    #[test]
    fn reported_usage() {
        let mut c = Comparison::default();
        assert!(c.coverage().is_nan());
        c.add(true, 15., 0., 1.);
        c.add(false, 1., 2., 0.);
        assert_eq!(
            (c.passed, c.input, c.output, c.cached, c.coverage()),
            (1, 16., 2., 1., 1.)
        );
        c.add(true, 0., 0., 0.);
        c.add(true, 1., -1., 0.);
        assert_eq!(c.coverage(), 0.5);
    }
    #[test]
    fn direction_and_cycles() {
        let edges = [2, 3, 1, 2, 2, 1, 0, 1, 0, 1];
        assert!(reaches(5, 0, 3, &edges));
        assert!(!reaches(5, 3, 0, &edges));
        assert!(!reaches(5, 0, 4, &edges));
        assert!(!reaches(5, 0, 1, &[0, 1, 2]));
    }
    #[test]
    fn reverse_ordered_chain() {
        let edges: Vec<u32> = (0..30000).rev().flat_map(|x| [x, x + 1]).collect();
        assert!(reaches(30001, 0, 30000, &edges));
    }
}
