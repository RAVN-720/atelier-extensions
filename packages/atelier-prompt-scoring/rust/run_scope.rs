// Run membership needs only block positions, reach bits and project ids.
// Reserve zero for universal blocks and one for runs without a project.
use std::cell::RefCell;
use std::collections::BTreeMap;

#[derive(Default)]
struct Runs {
    global: [Vec<u32>; 4],
    scoped: BTreeMap<u32, [Vec<u32>; 3]>,
    chat: Vec<u32>,
    row: Vec<u32>,
}

impl Runs {
    fn add(&mut self, slot: u32, kind: i32, doc: bool, mask: u32, project: u32) {
        if doc {
            return;
        }
        if kind == 5 && mask & 2 != 0 {
            self.chat.push(slot);
        }
        if kind == 0 && mask & 8 != 0 {
            self.global[3].push(slot);
        }
        for k in 0..3 {
            if !super::bundles::base_block(kind, doc, mask & (1 << k) != 0, project > 1, true) {
                continue;
            }
            let row = if project == 0 || kind < 3 {
                &mut self.global[k]
            } else {
                &mut self.scoped.entry(project).or_default()[k]
            };
            // A repeated project within one scope still names a single block.
            if row.last() != Some(&slot) {
                row.push(slot);
            }
        }
    }

    fn load(&mut self, kind: usize, project: u32) -> usize {
        self.row.clear();
        let Some(all) = self.global.get(kind) else {
            return 0;
        };
        let mut common = all.iter().copied().peekable();
        if let Some(local) = self.scoped.get(&project).and_then(|rows| rows.get(kind)) {
            for &slot in local {
                while common.peek().is_some_and(|&n| n < slot) {
                    self.row.push(common.next().unwrap());
                }
                self.row.push(slot);
            }
        }
        self.row.extend(common);
        if matches!(kind, 1 | 2) {
            self.row.extend_from_slice(&self.chat)
        }
        self.row.len()
    }
}

thread_local! { static RUNS:RefCell<Runs>=RefCell::new(Runs::default()); }
#[no_mangle]
pub extern "C" fn run_add(slot: u32, kind: i32, doc: bool, mask: u32, project: u32) {
    RUNS.with_borrow_mut(|runs| runs.add(slot, kind, doc, mask, project))
}
#[no_mangle]
pub extern "C" fn run_load(kind: usize, project: u32) -> usize {
    RUNS.with_borrow_mut(|runs| runs.load(kind, project))
}
#[no_mangle]
pub extern "C" fn run_slots() -> *const u32 {
    RUNS.with_borrow(|runs| runs.row.as_ptr())
}

#[test]
fn scoped_rows_merge_in_block_order_and_chat_rules_follow() {
    let mut runs = Runs::default();
    runs.add(0, 5, false, 2, 0);
    runs.add(1, 0, false, 15, 0);
    runs.add(2, 3, false, 3, 7);
    runs.add(3, 3, false, 15, 1);
    runs.add(4, 1, false, 3, 0);
    runs.add(5, 4, false, 7, 7);
    runs.add(5, 4, false, 7, 1);
    runs.add(5, 4, false, 7, 7);
    runs.add(6, 0, true, 15, 0);
    runs.add(7, 4, false, 7, 0);
    for (kind, project, expected) in [
        (0, 7, vec![1, 2, 4, 5, 7]),
        (1, 7, vec![1, 2, 4, 5, 7, 0]),
        (0, 8, vec![1, 4, 7]),
        (2, 1, vec![1, 5, 7, 0]),
        (3, 1, vec![1]),
    ] {
        assert_eq!(runs.load(kind, project), expected.len());
        assert_eq!(runs.row, expected)
    }
}
