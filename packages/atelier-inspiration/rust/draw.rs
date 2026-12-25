//! Compile the stable card catalog and the order statistics for rerolls.
//! Each six-card block has 64 exclusion patterns. Concatenate the survivors
//! in block order to obtain exactly the old filtered order without copying cards.
use std::collections::HashSet;
const WIDTH: usize = 6;
const SOURCE: &str = include_str!("chores.tsv");

fn survivors(mask: usize) -> Vec<usize> {
    (0..WIDTH).filter(|i| mask & (1 << i) == 0).collect()
}
fn compile(source: &str) -> Result<String, &'static str> {
    let mut groups = Vec::new();
    let mut ids = HashSet::new();
    let mut cards = Vec::new();
    for line in source.lines() {
        let fields = line.split('\t').collect::<Vec<_>>();
        let &[band, duration, kind, blurb, ref labels @ ..] = fields.as_slice() else {
            return Err("missing band fields");
        };
        if !band.bytes().all(|b| b.is_ascii_lowercase())
            || !ids.insert(band)
            || labels.is_empty()
            || fields.iter().any(|s| {
                s.trim().is_empty() || s.contains(['"', '\\']) || s.chars().any(char::is_control)
            })
        {
            return Err("invalid band");
        }
        groups.push(format!(
            r#""{band}":{{"duration":"{duration}","kind":"{kind}","blurb":"{blurb}"}}"#
        ));
        for (index, text) in labels.iter().enumerate() {
            cards.push(format!(
                r#"{{"id":"{band}-{index}","band":"{band}","text":"{text}"}}"#
            ));
        }
    }
    if cards.len() < 2 {
        return Err("a reel needs at least two cards");
    }
    let ranks = (0..(1 << WIDTH)).map(survivors).collect::<Vec<_>>();
    let blocks = cards.len().div_ceil(WIDTH);
    Ok(format!(
        r#"{{"bands":{{{}}},"cards":[{}],"width":{WIDTH},"blocks":{blocks},"ranks":{ranks:?}}}"#,
        groups.join(","),
        cards.join(",")
    ))
}
fn main() {
    std::fs::write("view/draw.json", compile(SOURCE).unwrap() + "\n").unwrap();
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_exclusions() {
        for mask in 0..1 << WIDTH {
            let kept = survivors(mask);
            assert_eq!(kept.len() + mask.count_ones() as usize, WIDTH);
            assert!(kept.windows(2).all(|p| p[0] < p[1]));
            for i in 0..WIDTH {
                assert_eq!(kept.contains(&i), mask & (1 << i) == 0);
            }
        }
    }
    #[test]
    fn catalog_ids() {
        let payload = compile(SOURCE).unwrap();
        assert_eq!(payload.matches("\"id\"").count(), 48);
        assert!(payload.contains("\"id\":\"quick-0\""));
        assert!(payload.contains("\"id\":\"life-6\""));
    }
    #[test]
    fn malformed_bands() {
        for data in [
            "",
            "a\tb\tc\td\te",
            "a\tb\tc\td\te\na\tb\tc\td\tf",
            "a\tb\tc\td\t\tf",
            "a\tb\tc\td\tf\t\"",
        ] {
            assert!(compile(data).is_err())
        }
    }
}
