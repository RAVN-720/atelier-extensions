//! Known right and misplaced instructions for both placement judges.
//! Compile the texts only into the build tool. Wasm receives the masks.
const RIGHT: usize = 8;
const FIXTURES: &[(&str,&str,&str)] = &[
("workflow","workflow","Every step hands over through the same worktreePath; no second worktree."),
("workflow","workflow","The approved design is the only standard; later steps do not redesign."),
("step","step","Commit every tracked change and report worktreePath, branch, baseSha and commitSha."),
("step","step","Do not publish; a later stage delivers."),
("step","step","Done when the checks pass at the reported commit and their output is attached."),
("skill","skill","Respond on pointer-down, not on release."),
("skill","skill","Define every component state before styling it."),
("skill","skill","先重現問題，再改程式。"),
("workflow","step","When you verify the published app, attach one screenshot per failing screen."),
("workflow","step","Before merging, compare the diff from baseSha with the files the task names."),
("workflow","skill","改動畫之前，先確認每個動畫都能中途打斷並改變方向。"),
("step","task","Move the button on the March invoice page four pixels to the left."),
("skill","doc","When exporting slides, set the page to 1920×1080 and embed the fonts listed in the appendix."),
("step","step","After the merge, watch the deployment until the running app reports the published commit."),
("step","skill","Generate two to four design directions as mockups, one full screen per direction."),
("step","skill","Check contrast in light and dark and at the smallest supported width."),
("skill","step","Open the pull request as a draft and report its number as this step's result."),
("workflow","atelier","A step that cannot finish states what it needs in one form."),
("workflow","global","Reply to the person in Traditional Chinese."),
("step","workflow","Each step's summary gives the result first, then the verification."),
("step","project","This repository releases by pushing to its main branch; there is no pull request."),
("skill","project","Include the issue tracker's identifier in the changelog entry of the billing service."),
("skill","project","Our staging server is reached through the company VPN only."),
("step","schema","\"decision\" is one of approved, needs_changes or blocked."),
("workflow","routing","Use this workflow for work that changes a screen in more than one app."),
("skill","atelier","Every workflow step writes long output to the outputs folder and reports only its path."),
];

// Answers use fixture indices even when judge two only sees a subset.
const SIZE: usize = FIXTURES.len();
const _: () = assert!(RIGHT < SIZE && SIZE < u32::BITS as usize);
const ALL: u32 = (1 << SIZE) - 1;
const CORRECT: u32 = (1 << RIGHT) - 1;
// A rule belonging to another step still counts as 'step'. That is a separate question.
const MISPLACED: u32 = {
    let mut i = RIGHT;
    let mut bits = 0;
    while i < SIZE {
        let (seat, expected, _) = FIXTURES[i];
        if !equal(seat.as_bytes(), expected.as_bytes()) {
            bits |= 1 << i;
        }
        i += 1;
    }
    bits
};

const fn equal(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

#[no_mangle]
pub extern "C" fn calibration_moved(answered: u32, same: u32) -> u32 {
    ALL & answered & !same
}

/// Four byte counters, low to high. A disagreement is answered but not flagged.
#[no_mangle]
pub extern "C" fn calibration_result(answered: u32, same: u32, second: u32, agree: u32) -> u32 {
    let moved = calibration_moved(answered, same);
    let flagged = moved & second & agree;
    let missing = (ALL & !answered) | (moved & !second);
    u32::from_le_bytes([
        (MISPLACED & flagged).count_ones() as u8,
        (CORRECT & flagged).count_ones() as u8,
        missing.count_ones() as u8,
        MISPLACED.count_ones() as u8,
    ])
}

#[cfg(not(target_arch = "wasm32"))]
#[allow(dead_code)]
fn main() {
    println!("{{\"placed\":{RIGHT},\"fixtures\":[");
    for (i, (seat, expected, text)) in FIXTURES.iter().enumerate() {
        if i < RIGHT {
            assert_eq!(seat, expected);
        }
        assert!(!text.contains(char::is_control));
        let text = text.replace('\\', "\\\\").replace('"', "\\\"");
        let comma = if i + 1 == SIZE { "" } else { "," };
        println!("{{\"in\":\"{seat}\",\"belongs\":\"{expected}\",\"text\":\"{text}\"}}{comma}");
    }
    println!("]}}");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn place_masks() {
        for (i, (seat, expected, _)) in FIXTURES.iter().enumerate() {
            let bit = 1u32 << i;
            let wrong = (i >= RIGHT && seat != expected) as u8;
            let false_alarm = (i < RIGHT) as u8;
            let scored = |a, s, b, c| calibration_result(a, s, b, c).to_le_bytes();
            let total = MISPLACED.count_ones() as u8;
            assert_eq!(scored(ALL, !bit, bit, bit), [wrong, false_alarm, 0, total]);
            assert_eq!(scored(ALL, !bit, bit, 0), [0, 0, 0, total]);
            assert_eq!(scored(ALL, !bit, 0, bit), [0, 0, 1, total]);
            assert_eq!(scored(!bit, ALL, ALL, ALL), [0, 0, 1, total]);
        }
    }
}
