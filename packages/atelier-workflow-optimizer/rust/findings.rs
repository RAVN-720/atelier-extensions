//! Input is sorted UTF-16 sentence starts and pairs of issue start/kind.
//! Output reuses the same buffer for a list head per sentence then one
//! next-link per finding. Links are one-based. No prompt text crosses here.
use super::BUFFER;
#[no_mangle]
pub extern "C" fn link_findings(sentences: usize) {
    BUFFER.with_borrow_mut(|data| link(data, sentences))
}

fn priority(kind: u32) -> u32 {
    // Stable ABI tags, separate from processing order. Unknown kinds had
    // index -1 in the original editor and continue to precede known ones.
    match kind {
        2 => 1, // contradiction
        4 => 2, // layering
        3 => 3, // duplication
        1 => 4, // clarity
        _ => 0,
    }
}
fn link(data: &mut [u32], n: usize) {
    let (starts, issues) = data.split_at_mut(n);
    for pair in issues.chunks_exact_mut(2) {
        let pos = starts.partition_point(|&s| s <= pair[0]);
        pair[0] = if pos > 0 && starts[pos - 1] == pair[0] {
            pos as u32
        } else {
            0
        };
        pair[1] = priority(pair[1]);
    }
    starts.fill(0);
    // Prepend in reverse source order. Five linear passes avoid the
    // quadratic copying of growing lists at one crowded sentence.
    for rank in (0..5).rev() {
        for (i, pair) in issues.chunks_exact_mut(2).enumerate().rev() {
            if pair[1] != rank || pair[0] == 0 {
                continue;
            }
            let head = &mut starts[pair[0] as usize - 1];
            pair[0] = *head;
            *head = (i + 1) as u32;
        }
    }
    for i in 0..issues.len() / 2 {
        issues[i] = issues[2 * i]
    }
}
#[no_mangle]
pub extern "C" fn automatic_rewrite(table: bool, count: usize) -> u32 {
    if table {
        1
    } else if count >= 100 {
        2
    } else {
        0
    }
}
#[test]
fn rewrites() {
    assert_eq!(automatic_rewrite(false, 99), 0);
    assert_eq!(automatic_rewrite(false, 100), 2);
    assert_eq!(automatic_rewrite(true, 100), 1);
}
#[test]
fn lists() {
    let mut input = [2, 8, 13, 8, 1, 8, 2, 2, 4, 8, 2, 9, 1, 8, 3, 8, 4, 8, 0];
    link(&mut input, 3);
    assert_eq!(input[..3], [3, 8, 0]);
    assert_eq!(input[3..11], [0, 4, 0, 7, 0, 1, 6, 2]);
    let mut repeated = [9, 9, 9, 2];
    link(&mut repeated, 2);
    assert_eq!(repeated[..3], [0, 1, 0]);
}
