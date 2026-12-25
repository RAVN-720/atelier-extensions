//! A longest common subsequence length rises by zero or one along each
//! edge. Tabulate four adjacent cells at once. The browser only supplies
//! equality bits and the incoming edges, never stores a matrix of lengths.
const CELLS: usize = 2_000_000;
fn tile(above: u8, mut side: u8, equal: u8, width: u8) -> u8 {
    let mut below = 0;
    for j in 0..width {
        let top = (above >> j) & 1;
        // Relative to the shared upper-left vertex, take the diagonal on a
        // match, otherwise the longer prefix. Return both outgoing edges.
        let corner = if (equal >> j) & 1 == 1 {
            1
        } else {
            top.max(side)
        };
        below |= (corner - side) << j;
        side = corner - top;
    }
    below | (side << width)
}
fn table(width: u8) -> Vec<u8> {
    let mask = (1 << width) - 1;
    (0..1usize << (width * 2 + 1))
        .map(|bits| {
            tile(
                bits as u8 & mask,
                (bits >> width) as u8 & 1,
                (bits >> (width + 1)) as u8,
                width,
            )
        })
        .collect()
}
fn main() {
    println!(
        r#"{{"cells":{CELLS},"four":{:?},"one":{:?}}}"#,
        table(4),
        table(1)
    );
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn four_matches_four_single_steps() {
        let one = table(1);
        for (idx, result) in table(4).iter().enumerate() {
            let mut side = (idx >> 4) & 1;
            let mut bottom = 0;
            for i in 0..4 {
                let next = one[((idx >> i) & 1) | (side << 1) | (((idx >> (i + 5)) & 1) << 2)];
                side = (next >> 1) as usize;
                bottom |= (next & 1) << i;
            }
            assert_eq!(*result, bottom | ((side as u8) << 4));
        }
    }
    #[test]
    fn matches_full_length_recurrence() {
        for a in 0u8..16 {
            for b in 0u8..16 {
                let mut previous = [0u8; 5];
                let mut top = 0;
                for i in 0..4 {
                    let mut row = [0u8; 5];
                    let mut equal = 0;
                    for j in 0..4 {
                        row[j + 1] = if ((a >> i) ^ (b >> j)) & 1 == 0 {
                            equal |= 1 << j;
                            previous[j] + 1
                        } else {
                            row[j].max(previous[j + 1])
                        };
                    }
                    let result = tile(top, 0, equal, 4);
                    for j in 0..4 {
                        assert_eq!((result >> j) & 1, row[j + 1] - row[j]);
                    }
                    assert_eq!(result >> 4, row[4] - previous[4]);
                    top = result & 15;
                    previous = row;
                }
            }
        }
    }
}
