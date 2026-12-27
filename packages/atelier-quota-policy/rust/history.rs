//! Keep contiguous histories allocation-free. For unordered input only timestamps and row
//! indices enter the guest, so a large poll never copies account objects.
fn ordered(n: usize, mut at: impl FnMut(usize) -> f64) -> bool {
    let mut previous = f64::NEG_INFINITY;
    for i in 0..n {
        let time = at(i);
        if time < previous {
            return false;
        }
        if !time.is_nan() {
            previous = time;
        }
    }
    true
}

// Radix passes are stable, so timestamp ties retain their host order.
// IEEE negative numbers reverse the unsigned bit order. Both zeros share
// the same key, matching the subtraction comparator on the previous host.
fn chronological(
    index: &mut [u32],
    scratch: &mut [u32],
    keys: &mut [u64],
    mut at: impl FnMut(usize) -> f64,
) -> usize {
    let mut n = 0;
    let mut descending = true;
    let mut previous = f64::INFINITY;
    for i in 0..index.len() {
        let time = at(i);
        if time.is_nan() {
            continue;
        }
        descending &= time < previous;
        previous = time;
        let raw = time.to_bits();
        keys[i] = if time < 0. { !raw } else { raw | (1 << 63) };
        index[n] = i as u32;
        n += 1;
    }
    if descending {
        index[..n].reverse();
        return n;
    }
    let mut swapped = false;
    for shift in (0..64).step_by(8) {
        let (input, output) = if swapped {
            (&scratch[..n], &mut index[..n])
        } else {
            (&index[..n], &mut scratch[..n])
        };
        let byte = |i: u32| ((keys[i as usize] >> shift) & 255) as usize;
        let mut counts = [0_usize; 256];
        for &i in input {
            counts[byte(i)] += 1;
        }
        if counts.contains(&n) {
            continue;
        }
        let mut total = 0;
        for count in &mut counts {
            let size = *count;
            *count = total;
            total += size;
        }
        for &i in input {
            let cursor = &mut counts[byte(i)];
            output[*cursor] = i;
            *cursor += 1;
        }
        swapped = !swapped;
    }
    if swapped {
        index[..n].copy_from_slice(&scratch[..n]);
    }
    n
}

#[cfg(target_arch = "wasm32")]
pub fn prepare(n: usize) -> Option<(&'static [u32], &'static mut [u32])> {
    use core::arch::wasm32::{memory_grow, memory_size};
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn timestamp(i: usize) -> f64;
    }
    let at = |i| unsafe { timestamp(i) };
    if ordered(n, at) {
        return None;
    }
    // A private no-allocator guest owns the added pages. Cache timestamps
    // once so a heavily shuffled poll never crosses the JS boundary for
    // each comparison. Account objects remain solely in the host.
    let bytes = n.checked_mul(16).unwrap();
    let pages = bytes.div_ceil(65536);
    let base = memory_size::<0>();
    assert!(bytes <= isize::MAX as usize && memory_grow::<0>(pages) != usize::MAX);
    let ptr = (base * 65536) as *mut u64;
    // Split the page-aligned region into disjoint key and index columns.
    let keys = unsafe { core::slice::from_raw_parts_mut(ptr, n) };
    let columns = unsafe { core::slice::from_raw_parts_mut(ptr.add(n).cast::<u32>(), 2 * n) };
    let (index, scratch) = columns.split_at_mut(n);
    let len = chronological(index, scratch, keys, at);
    let result = &index[..len];
    Some((result, scratch))
}

// Only the final account name and percentages come from the host.
#[cfg(target_arch = "wasm32")]
static TITLES: &str = r#"{"lowRemaining":"剩餘額度偏低","lowUsage":"用量偏低","surplus":"重設前尚有剩餘額度","unreadable":"讀不到額度","poolLow":"自動化額度快用完","pace":"額度消耗過快"}"#;
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn titles() -> *const u8 {
    TITLES.as_ptr()
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn titles_len() -> usize {
    TITLES.len()
}

#[test]
fn preserve_ties_and_ignore_invalid_times() {
    let times = [1., -0., f64::NAN, 1., 0., -2., f64::INFINITY];
    assert!(!ordered(times.len(), |i| times[i]));
    let mut indices = [0; 7];
    let n = chronological(&mut indices, &mut [0; 7], &mut [0; 7], |i| times[i]);
    assert_eq!(&indices[..n], &[5, 1, 4, 0, 3, 6]);
    assert!(ordered(n, |i| times[indices[i] as usize]));
    assert!(ordered(3, |i| [1., f64::NAN, 1.][i]));
}

#[test]
fn interleaved_times_match_stable_sort() {
    let mut times = vec![-0., 0., f64::INFINITY, f64::NEG_INFINITY, f64::NAN];
    times.extend((0..5000).map(|i| ((i * 257) % 188 - 33) as f64 / 10.));
    let n = times.len();
    let mut index = vec![0; n];
    let len = chronological(&mut index, &mut vec![0; n], &mut vec![0; n], |i| times[i]);
    let mut expected: Vec<_> = (0..n as u32)
        .filter(|&i| !times[i as usize].is_nan())
        .collect();
    expected.sort_by(|&a, &b| times[a as usize].partial_cmp(&times[b as usize]).unwrap());
    assert_eq!(index[..len], expected);
}

// Keep one dense range until a poll interleaves providers or invalid rows.
// Sparse providers share a single index column, reusing radix scratch when
// timestamps were unordered. No accounts, labels or gains enter that column.
#[derive(Default)]
pub struct Selection {
    pub first: usize,
    pub count: usize,
    sparse: bool,
}
impl Selection {
    pub fn add<'a>(
        &mut self,
        index: usize,
        slots: &mut Option<&'a mut [u32]>,
        allocate: impl FnOnce() -> &'a mut [u32],
    ) {
        if self.count == 0 {
            self.first = index;
        }
        if self.sparse || index != self.first + self.count {
            let rows = slots.get_or_insert_with(allocate);
            if !self.sparse {
                for (offset, row) in rows[..self.count].iter_mut().enumerate() {
                    *row = (self.first + offset) as u32;
                }
                self.sparse = true;
            }
            rows[self.count] = index as u32;
        }
        self.count += 1;
    }
    pub fn rows<'a>(&self, slots: Option<&'a [u32]>) -> Option<&'a [u32]> {
        self.sparse.then(|| &slots.unwrap()[..self.count])
    }
}

#[cfg(target_arch = "wasm32")]
pub fn indices(n: usize) -> &'static mut [u32] {
    use core::arch::wasm32::memory_grow;
    let bytes = n.checked_mul(4).unwrap();
    assert!(bytes <= isize::MAX as usize);
    let base = memory_grow::<0>(bytes.div_ceil(65536));
    assert_ne!(base, usize::MAX);
    // Only the newly added pages belong to this poll's index.
    unsafe { core::slice::from_raw_parts_mut((base * 65536) as *mut u32, n) }
}

#[test]
fn dense_and_sparse_accounts_reuse_one_column() {
    let mut scratch = [0; 8];
    let mut slots = None;
    let mut first = Selection::default();
    first.add(2, &mut slots, || unreachable!());
    first.add(3, &mut slots, || unreachable!());
    assert!(first.rows(slots.as_deref()).is_none());
    first.add(1, &mut slots, || &mut scratch);
    first.add(5, &mut slots, || unreachable!());
    assert_eq!(first.rows(slots.as_deref()).unwrap(), [2, 3, 1, 5]);
    let mut second = Selection::default();
    second.add(0, &mut slots, || unreachable!());
    assert!(second.rows(slots.as_deref()).is_none());
    second.add(7, &mut slots, || unreachable!());
    assert_eq!(second.rows(slots.as_deref()).unwrap(), [0, 7]);
}
