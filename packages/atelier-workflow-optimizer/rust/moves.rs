//! Invert the ordered pairing and reclaim sentences moved elsewhere in the draft.
use super::{pair, SAME};

pub fn resolve(left: &[u32], right: &[u32]) -> Option<Vec<u32>> {
    let n = left.len() / 2;
    // Both directions use one-based indices with zero for an unmatched sentence.
    let mut owner = pair(left, right, false);
    let mut cells = vec![0; right.len() + 1];
    let mut fixed = 0;
    for i in 1..=n {
        let to = owner[i];
        if to != 0 {
            cells[(to & !SAME) as usize] = (to & SAME) | i as u32;
        }
        if to & SAME != 0 {
            fixed += 1;
        }
    }
    if fixed == n || fixed == right.len() {
        return Some(cells);
    }
    // The host interns both spellings and the draft in a single dense table.
    // Chain spelling slots in ascending source order, skipping equal aliases.
    let mut heads = vec![0u32; left.len() + right.len() + 1];
    let mut links = vec![0u32; left.len()];
    for i in (0..n).rev() {
        if owner[i + 1] & SAME != 0 {
            continue;
        }
        for slot in [2 * i, 2 * i + 1] {
            let id = left[slot];
            if id == 0 || slot % 2 == 1 && id == left[slot - 1] {
                continue;
            }
            let head = heads.get_mut(id as usize)?;
            links[slot] = *head;
            *head = slot as u32 + 1;
        }
    }
    let mut moved = false;
    for (j, &id) in right.iter().enumerate() {
        let to = j + 1;
        if cells[to] & SAME != 0 {
            continue;
        }
        let head = heads.get_mut(id as usize)?;
        if *head == 0 {
            continue;
        }
        let slot = (*head - 1) as usize;
        *head = links[slot];
        let from = slot / 2 + 1;
        let other = owner[from];
        // A prior claim via the other spelling still consumes this candidate.
        if other & SAME != 0 {
            continue;
        }
        if other != 0 && other as usize != to {
            cells[other as usize] = 0;
        }
        let previous = cells[to] as usize;
        if previous != 0 {
            owner[previous] = 0;
        }
        cells[to] = SAME | from as u32;
        owner[from] = SAME | to as u32;
        moved = true;
    }
    if moved {
        let mut open = (1..=n).filter(|&i| owner[i] == 0);
        for cell in &mut cells[1..] {
            if *cell == 0 {
                let Some(i) = open.next() else { break };
                *cell = i as u32;
            }
        }
    }
    Some(cells)
}

#[test]
fn moved_and_unmatched() {
    assert_eq!(
        resolve(&[1, 4, 2, 0, 3, 0], &[2, 3, 4, 5]).unwrap(),
        [0, SAME | 2, SAME | 3, SAME | 1, 0]
    );
    assert_eq!(
        resolve(&[1, 0, 2, 0, 3, 0], &[2, 3, 4]).unwrap(),
        [0, SAME | 2, SAME | 3, 0]
    );
}
