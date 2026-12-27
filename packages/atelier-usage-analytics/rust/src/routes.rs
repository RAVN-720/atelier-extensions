//! Report-local joins. Labels, assessments and profile text stay on the host.
//! Each input identifier has one numeric handle, even when reused in many
//! compound keys. Zero is reserved for missing records and absent vectors.
use std::collections::BTreeMap;
type Id = u32;

#[derive(Default)]
pub struct Routes {
    // Default classification is per task. Frozen assignments share a result
    // across tasks, even for malformed saved cells. Slots are one-based.
    defaults: Vec<Id>,
    frozen: Vec<Id>,
    labels: BTreeMap<(u64, u64, u32), Id>,
    dimensions: Vec<[Option<f64>; 2]>,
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

    // Nonnegative requests a host classification (zero means no saved cell).
    // A negative answer reuses the corresponding one-based label slot.
    pub fn lookup(&self, task: Id, node: Id, record: Id, visit: Id) -> f64 {
        let saved = self.resolve(task, node, record, visit);
        let (cache, key) = if saved == 0 {
            (&self.defaults, task)
        } else {
            (&self.frozen, saved)
        };
        match cache.get(key as usize) {
            Some(&slot) if slot != 0 => -f64::from(slot),
            _ => f64::from(saved),
        }
    }

    // The report displays just two dimensions. Preserve zero, missing values
    // and legacy non-integral numbers without retaining every host object.
    pub fn remember(
        &mut self,
        task: Id,
        saved: Id,
        complexity: f64,
        workload: f64,
        present: u32,
    ) -> Id {
        let (cache, key) = if saved == 0 {
            (&mut self.defaults, task)
        } else {
            (&mut self.frozen, saved)
        };
        let key = key as usize;
        if cache.len() <= key {
            cache.resize(key + 1, 0);
        }
        let next = self.labels.len() as Id + 1;
        let slot = *self
            .labels
            .entry((complexity.to_bits(), workload.to_bits(), present))
            .or_insert(next);
        if slot == next {
            self.dimensions.push([
                (present & 1 != 0).then_some(complexity),
                (present & 2 != 0).then_some(workload),
            ]);
        }
        cache[key] = slot;
        slot
    }

    pub fn dimensions(&self, slot: Id) -> Option<[Option<f64>; 2]> {
        self.dimensions.get(slot.checked_sub(1)? as usize).copied()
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
    fn classification_distinguishes_missing_from_unknown_and_scopes_defaults() {
        let mut r = Routes::default();
        assert_eq!(r.lookup(1, 1, 1, 1), 0.);
        assert_eq!(r.remember(1, 0, 0., 0., 0), 1);
        assert_eq!(r.lookup(1, 2, 2, 2), -1.);
        assert_eq!(r.lookup(2, 2, 2, 2), 0.);
        r.profile(2, 1, 1);
        r.assign(3, 1, 2, 2, 1);
        assert_eq!(r.lookup(2, 1, 1, 1), 1.);
        assert_eq!(r.remember(2, 1, 0., 0., 3), 2);
        assert_eq!(r.lookup(3, 1, 2, 2), -2.);
        assert_eq!(r.remember(3, 0, 0., 0., 3), 2);
        assert_eq!(r.lookup(3, 2, 2, 2), -2.);
        assert_eq!(r.lookup(1, 1, 1, 1), -1.);
    }

    #[test]
    fn dimensions_preserve_absence_and_fractional_legacy_values() {
        let mut routes = Routes::default();
        let slot = routes.remember(1, 0, 1.5, 0., 1);
        assert_eq!(routes.dimensions(slot), Some([Some(1.5), None]));
        assert_eq!(routes.dimensions(0), None);
        assert_eq!(routes.dimensions(slot + 1), None);
        assert_eq!(routes.remember(2, 0, 1.5, 0., 1), slot);
        let other = routes.remember(1, 2, 1.5, 0., 3);
        assert_eq!(routes.dimensions(other), Some([Some(1.5), Some(0.)]));
    }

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
