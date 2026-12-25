//! Each instruction merges all groups that share its sentences. A group moves
//! to the end on every merge, so current tails in ascending order give exactly
//! the required ordering of prior groups, including transitive overlaps.
use std::collections::BTreeMap;

fn root(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

// Input rows are [length, sentence ids...]. Output rows use decision indices.
// Store the sequence as linked lists with the newest decision as the tail.
// Appending two long groups then costs one link, with no copying of members.
pub fn groups(mut input: &[u32]) -> Option<Vec<u32>> {
    let mut by_sentence = BTreeMap::new();
    let mut parent = Vec::new();
    let mut first = Vec::new();
    let mut next = Vec::new();
    let mut touched = Vec::new();
    while let Some((&count, remaining)) = input.split_first() {
        let (row, rest) = remaining.split_at_checked(count as usize)?;
        input = rest;
        let i = parent.len();
        parent.push(i);
        first.push(i);
        next.push(i);
        touched.clear();
        for sentence in row {
            if let Some(previous) = by_sentence.insert(*sentence, i) {
                let tail = root(&mut parent, previous);
                if tail != i {
                    touched.push(tail);
                }
            }
        }
        touched.sort_unstable();
        touched.dedup();
        for &tail in touched.iter().rev() {
            parent[tail] = i;
            next[tail] = first[i];
            first[i] = first[tail];
        }
    }
    let mut out = Vec::with_capacity(parent.len() + 1);
    for (tail, &p) in parent.iter().enumerate() {
        if tail != p {
            continue;
        }
        let length = out.len();
        out.push(0);
        let mut current = first[tail];
        loop {
            out.push(current as u32);
            if current == tail {
                break;
            }
            current = next[current];
        }
        out[length] = (out.len() - length - 1) as u32;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn move_groups_to_tail_and_preserve_join_order() {
        let input = [1, 1, 1, 2, 2, 1, 1, 0, 2, 1, 2];
        assert_eq!(groups(&input), Some(vec![1, 3, 4, 1, 0, 2, 4]));
        assert_eq!(groups(&[3, 1, 2]), None);
    }
    #[test]
    fn one_large_component() {
        let input = [1, 1].repeat(160000);
        let out = groups(&input).unwrap();
        assert_eq!(out.len(), 160001);
        assert_eq!(out[0], 160000);
        assert!(out[1..].iter().copied().eq(0..160000));
    }
}
