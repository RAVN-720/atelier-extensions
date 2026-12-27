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

// The editor cannot instantiate Wasm. Compile the fence/table state machine
// into reusable transitions so scanning a line never allocates a step object.
#[derive(Clone, Copy)]
enum Line {
    Fence,
    Blank,
    Skip,
    Table,
    Content,
}
const FENCED: u8 = 1;
const HEADER: u8 = 2;

#[derive(Debug, PartialEq)]
enum Action {
    Ignore,
    Flush,
    Row,
    Content,
}
fn step(state: u8, line: Line) -> (u8, Action) {
    match line {
        Line::Fence => (state ^ FENCED, Action::Flush),
        _ if state & FENCED != 0 => (state, Action::Ignore),
        Line::Blank => (0, Action::Flush),
        Line::Skip => (state, Action::Flush),
        Line::Table if state & HEADER == 0 => (state | HEADER, Action::Flush),
        Line::Table => (state, Action::Row),
        Line::Content => (state, Action::Content),
    }
}
fn transitions(line: Line) -> String {
    (0..4)
        .map(|state| {
            let (next, action) = step(state, line);
            let flush = matches!(action, Action::Flush | Action::Row);
            let row = action == Action::Row;
            let content = action == Action::Content;
            format!(r#"{{"next":{next},"flush":{flush},"row":{row},"content":{content}}}"#)
        })
        .collect::<Vec<_>>()
        .join(",")
}
// Reverse scan of the suffix table, for both disambiguation and draft
// traceback. A mismatch tied in length drops the original sentence first.
fn reverse(bits: u8) -> (u8, u8, bool) {
    let below = bits & 1;
    let right = bits >> 1 & 1;
    let equal = bits >> 2;
    let edges = tile(below, right, equal, 1);
    (edges & 1, edges >> 1, equal == 0 && below >= right)
}
fn reverse_table() -> String {
    (0..8)
        .map(|bits| {
            let (rise, side, down) = reverse(bits);
            format!(r#"{{"rise":{rise},"side":{side},"down":{down}}}"#)
        })
        .collect::<Vec<_>>()
        .join(",")
}
fn main() {
    println!(
        r#"{{"cells":{CELLS},"four":{:?},"reverse":[{}],"lines":{{"fence":[{}],"blank":[{}],"skip":[{}],"table":[{}],"content":[{}]}}}}"#,
        table(4),
        reverse_table(),
        transitions(Line::Fence),
        transitions(Line::Blank),
        transitions(Line::Skip),
        transitions(Line::Table),
        transitions(Line::Content),
    );
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reverse_trace_follows_suffix_lengths_and_breaks_ties_downward() {
        for bits in 0..8 {
            let (rise, side, down) = reverse(bits);
            let bottom = bits & 1;
            let right = (bits >> 1) & 1;
            let score = if bits >= 4 { 1 } else { bottom.max(right) };
            assert_eq!((rise + right, side + bottom), (score, score));
            assert_eq!(down, bits < 4 && bottom >= right);
        }
    }
    #[test]
    fn only_visible_blank_lines_reset_table_headers() {
        for state in [0, HEADER] {
            let (inside, _) = step(state, Line::Fence);
            for line in [Line::Blank, Line::Skip, Line::Table, Line::Content] {
                assert_eq!(step(inside, line), (inside, Action::Ignore));
            }
            assert_eq!(step(inside, Line::Fence), (state, Action::Flush));
            assert_eq!(step(state, Line::Skip), (state, Action::Flush));
            assert_eq!(step(state, Line::Blank), (0, Action::Flush));
        }
        assert_eq!(step(0, Line::Table), (HEADER, Action::Flush));
        assert_eq!(step(HEADER, Line::Table), (HEADER, Action::Row));
    }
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
