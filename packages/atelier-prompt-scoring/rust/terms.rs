//! The host handles Unicode segmentation. Only fixed-size ASCII fragments
//! and counts cross the boundary, even for very long terms and requests.
#[no_mangle]
pub extern "C" fn estimate_tokens(units: u32, cjk_units: u32, cjk: u32) -> u32 {
    (units - cjk_units).div_ceil(4) + cjk
}

fn stop(word: &[u8]) -> bool {
    matches!(
        word,
        b"the"
            | b"and"
            | b"that"
            | b"this"
            | b"with"
            | b"from"
            | b"into"
            | b"when"
            | b"then"
            | b"than"
            | b"only"
            | b"each"
            | b"every"
            | b"your"
            | b"their"
            | b"there"
            | b"what"
            | b"which"
            | b"while"
            | b"where"
            | b"before"
            | b"after"
            | b"does"
            | b"done"
            | b"have"
            | b"has"
            | b"will"
            | b"would"
            | b"should"
            | b"could"
            | b"must"
            | b"never"
            | b"always"
            | b"also"
            | b"about"
            | b"over"
            | b"under"
            | b"once"
            | b"more"
            | b"most"
            | b"other"
            | b"others"
            | b"same"
            | b"such"
            | b"them"
            | b"they"
            | b"these"
            | b"those"
            | b"been"
            | b"being"
            | b"were"
            | b"was"
            | b"are"
            | b"not"
            | b"any"
            | b"all"
            | b"its"
            | b"for"
            | b"you"
            | b"use"
            | b"used"
            | b"using"
            | b"run"
            | b"runs"
            | b"ask"
            | b"asks"
    )
}

// Up to six prefix bytes cover every stop word. Three final bytes cover
// every suffix. Longer roots cannot match the stop list.
#[no_mangle]
pub extern "C" fn term_length(len: usize, first: u32, next: u32, tail: u32) -> usize {
    if len < 4 {
        return 0;
    }
    let last = tail.to_le_bytes();
    let root = len
        - match &last[..3] {
            b"ing" => 3,
            [_, b'e', b'd' | b's'] => 2,
            [_, _, b's'] => 1,
            _ => 0,
        };
    let [a, b, c, _] = first.to_le_bytes();
    let [d, e, f, _] = next.to_le_bytes();
    let prefix = [a, b, c, d, e, f];
    if (len <= prefix.len() && stop(&prefix[..len]))
        || (root <= prefix.len() && stop(&prefix[..root]))
    {
        0
    } else {
        root
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn length(word: &[u8]) -> usize {
        let mut bytes = [0_u8; 6];
        for (dst, src) in bytes.iter_mut().zip(word) {
            *dst = *src;
        }
        let pack = |b: &[u8]| u32::from_le_bytes([b[0], b[1], b[2], 0]);
        term_length(
            word.len(),
            pack(&bytes),
            pack(&bytes[3..]),
            pack(&word[word.len() - 3..]),
        )
    }
    #[test]
    fn counts_astral_units_once() {
        assert_eq!(estimate_tokens(8, 3, 2), 4);
    }
    #[test]
    fn filters_before_and_after_stemming() {
        for w in ["this", "using", "askes", "beforeing", "theirs", "runes"] {
            assert_eq!(length(w.as_bytes()), 0, "{w}");
        }
        for (w, expected) in [
            ("sing", 1),
            ("users", 4),
            ("misses", 4),
            ("beforexing", 7),
            ("classes", 5),
            ("needed", 4),
        ] {
            assert_eq!(length(w.as_bytes()), expected, "{w}");
        }
    }
}
