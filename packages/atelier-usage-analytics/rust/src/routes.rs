//! Report-local joins. Labels, assessments and profile text stay on the host.
//! Each input identifier has one numeric handle, even when reused in many
//! compound keys. Zero is reserved for missing records and absent vectors.
use std::collections::BTreeMap;
type Id = u32;

#[derive(Default)]
pub struct Routes {
    visit: BTreeMap<(Id, Id, Id), Id>,
    record: BTreeMap<(Id, Id, Id), Id>,
    // Last assignment and last profile. A profile never overrides an assignment.
    node: BTreeMap<(Id, Id), (Id, Id)>,
    steps: BTreeMap<(Id, Id), usize>,
    cells: BTreeMap<(usize, Id, Id), usize>,
}

impl Routes {
    pub fn assign(&mut self, task: Id, node: Id, record: Id, visit: Id, vector: Id) {
        self.visit.entry((task, node, visit)).or_insert(vector);
        self.record.insert((task, node, record), vector);
        self.node.entry((task, node)).or_default().0 = vector;
    }

    pub fn profile(&mut self, task: Id, node: Id, vector: Id) {
        self.node.entry((task, node)).or_default().1 = vector;
    }

    pub fn resolve(&self, task: Id, node: Id, record: Id, visit: Id) -> Id {
        let Some(&(latest, profile)) = self.node.get(&(task, node)) else {
            return 0;
        };
        // A first dispatch freezes the whole visit, including later retries.
        // Retained records and deleted tasks still carry their own evidence.
        self.visit
            .get(&(task, node, visit))
            .copied()
            .filter(|&v| v != 0)
            .or_else(|| {
                self.record
                    .get(&(task, node, record))
                    .copied()
                    .filter(|&v| v != 0)
            })
            .unwrap_or(if latest != 0 { latest } else { profile })
    }

    // Dense first-seen order is the output order, independent of key sorting.
    pub fn group(
        &mut self,
        workflow: Id,
        node: Id,
        complexity: Id,
        workload: Id,
    ) -> (usize, usize) {
        let next_step = self.steps.len();
        let step = *self.steps.entry((workflow, node)).or_insert(next_step);
        let next_cell = self.cells.len();
        let cell = *self
            .cells
            .entry((step, complexity, workload))
            .or_insert(next_cell);
        (step, cell)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frozen_visits_take_precedence_over_newer_dispatches() {
        let mut routes = Routes::default();
        routes.assign(1, 2, 3, 4, 5);
        routes.assign(1, 2, 3, 4, 6);
        routes.assign(1, 2, 7, 8, 9);
        routes.profile(1, 2, 10);
        routes.profile(2, 2, 11);
        routes.profile(2, 2, 12);
        assert_eq!(routes.resolve(1, 2, 7, 4), 5);
        assert_eq!(routes.resolve(1, 2, 3, 0), 6);
        assert_eq!(routes.resolve(1, 2, 0, 0), 9);
        assert_eq!(routes.resolve(2, 2, 3, 4), 12);
        assert_eq!(routes.resolve(1, 3, 3, 4), 0);
    }

    #[test]
    fn absent_vectors_fall_through_without_overwriting_the_first_visit() {
        let mut r = Routes::default();
        r.assign(1, 2, 3, 4, 0);
        r.assign(1, 2, 4, 4, 1);
        r.assign(1, 2, 5, 5, 0);
        r.profile(1, 2, 2);
        assert_eq!(r.resolve(1, 2, 3, 4), 2);
        assert_eq!(r.resolve(1, 2, 4, 4), 1);
    }

    #[test]
    fn group_ids_follow_observation_order_and_scope() {
        let mut r = Routes::default();
        assert_eq!(r.group(5, 6, 1, 2), (0, 0));
        assert_eq!(r.group(4, 6, 1, 2), (1, 1));
        assert_eq!(r.group(5, 6, 2, 1), (0, 2));
        assert_eq!(r.group(5, 6, 1, 2), (0, 0));
        assert_eq!(r.group(4, 5, 1, 2), (2, 3));
    }
}
