//! Intern sentence identities in the guest without keeping source slices or
//! prompt strings. The dictionary stores one representative row per value.
//! Hashes select probes only. Every match is confirmed by exact equality.
use std::hash::{DefaultHasher, Hasher};

const WINDOW: usize = 1024;
fn index(
    values: &mut [u32],
    mut read: impl FnMut(usize, usize, &mut [u16]) -> Option<usize>,
    mut equal: impl FnMut(usize, usize) -> bool,
) -> Option<()> {
    let mut table = vec![(0_u32, 0_u32); values.len() * 3 / 2 + 1];
    let mut window = [0_u16; WINDOW];
    let mut next = 0;
    'rows: for i in 0..values.len() {
        let mut hash = DefaultHasher::new();
        let mut offset = 0;
        loop {
            let n = read(i, offset, &mut window)?;
            if n == usize::MAX {
                values[i] = 0;
                continue 'rows;
            }
            for &unit in window.get(..n)? {
                hash.write_u16(unit);
            }
            window[..n].fill(0);
            offset += n;
            if n < WINDOW {
                break;
            }
        }
        let key = hash.finish() as u32;
        let mut at = (key as usize) % table.len();
        loop {
            let (previous, entry) = table[at];
            if entry == 0 {
                table[at] = (key, (i + 1) as u32);
                next += 1;
                values[i] = next;
                break;
            }
            let other = entry as usize - 1;
            if previous == key && equal(i, other) {
                values[i] = values[other];
                break;
            }
            at = (at + 1) % table.len();
        }
    }
    Some(())
}

#[cfg(target_arch = "wasm32")]
pub fn prepare(data: &mut [u32], diff: bool) -> Option<()> {
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn read_units(i: usize, offset: usize, ptr: *mut u16, capacity: usize) -> usize;
    }
    if diff && ends_only(data, super::alias) {
        return Some(());
    }
    let (h, data) = data.split_at_mut_checked(3)?;
    let count = (h[0] as usize).checked_mul(2)?.checked_add(h[1] as usize)?;
    index(
        data.get_mut(..count)?,
        |i, offset, buf| {
            // A synchronous import can only fill the supplied window. It returns
            // the all-ones sentinel for a missing alias, distinct from empty text.
            Some(unsafe { read_units(i, offset, buf.as_mut_ptr(), buf.len()) })
        },
        super::alias,
    )
}

#[test]
fn missing_empty_and_surrogates() {
    let long = vec![0xd800; WINDOW * 2];
    let rows: [Option<&[u16]>; 8] = [
        None,
        Some(&[]),
        Some(&long),
        Some(&long),
        Some(&long[..WINDOW]),
        Some(&[]),
        None,
        Some(&[0xdc00]),
    ];
    let mut ids = [0; 8];
    index(
        &mut ids,
        |i, offset, buf| {
            let Some(text) = rows[i] else {
                return Some(usize::MAX);
            };
            let n = (text.len() - offset).min(buf.len());
            buf[..n].copy_from_slice(&text[offset..offset + n]);
            Some(n)
        },
        |a, b| rows[a] == rows[b],
    )
    .unwrap();
    assert_eq!(ids, [0, 1, 2, 2, 3, 1, 0, 4]);
}

// A proposal can stop at either callback boundary. No model request occurs
// for a deterministic plan, and a cancelled model reply cannot be applied.
#[no_mangle]
pub extern "C" fn proposal(phase: u8, active: bool, items: bool) -> u8 {
    if !active {
        return 0;
    }
    match phase {
        0 if items => 1, // request
        0 => 3,          // finalize
        1 => 2,          // accept
        2 => 4,          // publish
        _ => 0,
    }
}
#[no_mangle]
pub extern "C" fn daily_limit() -> u32 {
    30
}

#[test]
fn proposal_order_and_cancellation() {
    for phase in 0..=2 {
        assert_eq!(proposal(phase, false, true), 0);
    }
    assert_eq!(proposal(0, true, true), 1);
    assert_eq!(proposal(0, true, false), 3);
    assert_eq!(proposal(1, true, true), 2);
    assert_eq!(proposal(2, true, false), 4);
    assert_eq!(daily_limit(), 30);
}

// A diff beyond the editor's cell cap only uses equal ends. When even
// trimming both ends cannot admit the middle, the middle needs no IDs.
// The comparisons below use combined row slots, not document coordinates.
fn ends_only(data: &mut [u32], mut equal: impl FnMut(usize, usize) -> bool) -> bool {
    let (n, m) = (data[0] as usize, data[1] as usize);
    let within = |shared: usize| (n - shared).saturating_mul(m - shared) <= super::LIMIT;
    if within(0) {
        return false;
    }
    let mut first = 0;
    while first < n.min(m) && equal(2 * first, 2 * n + first) {
        first += 1;
        if within(first) {
            return false;
        }
    }
    let mut tail = 0;
    while tail < n.min(m) - first && equal(2 * (n - tail - 1), 2 * n + m - tail - 1) {
        tail += 1;
        if within(first + tail) {
            return false;
        }
    }
    // Keep the middle distinct and the ends equal. The normal diff path
    // still computes the exact scalar edit boundaries inside each hunk.
    data[3..3 + 2 * n + m].fill(0);
    for index in first..n - tail {
        data[3 + 2 * index] = 1;
    }
    true
}

#[test]
fn middle_over_budget_only_after_trimming() {
    let n = 1100;
    let mut data = vec![7; 3 + 3 * n];
    data[0] = n as u32;
    data[1] = n as u32;
    assert!(ends_only(&mut data, |i, _| i < 8 || i >= 2 * n - 6));
    assert_eq!(data[3 + 6], 0);
    assert_eq!(data[3 + 8], 1);
    assert_eq!(data[3 + 2 * n - 6], 0);
    assert!(!ends_only(&mut data, |i, _| i < 64 || i >= 2 * n - 64));
}
