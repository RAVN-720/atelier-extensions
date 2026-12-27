//! Read only delimiters and bounded handles. Fence masking precedes inline
//! matching, so even a newline inside a fenced block is hidden from a quote.
use std::collections::BTreeSet;

const MARKER: u32 = 0;
const INLINE: u32 = 1;
const FENCE: u32 = 2;
const TICK: u32 = 96;

fn lead(c: char) -> bool {
    matches!(c, '(' | '（' | '，' | ',' | '。' | ':' | '：') || super::whitespace(c)
}

fn scan(
    len: usize,
    find: impl Fn(u32, usize) -> usize,
    unit: impl Fn(usize) -> u32,
    mut emit: impl FnMut(usize, usize),
) {
    let fenced = |i: usize| i + 2 < len && unit(i + 1) == TICK && unit(i + 2) == TICK;
    let after_block = |i: usize| find(FENCE, i + 3).saturating_add(3).min(len);
    let mut seen = BTreeSet::new();
    let mut start = 0;
    let mut boundary = 0;
    while start < len {
        let i = find(MARKER, start);
        if i >= len {
            break;
        }
        start = i + 1;
        if unit(i) == TICK {
            if fenced(i) {
                start = after_block(i);
                boundary = start;
            } else {
                // An unpaired tick is literal. Look ahead without storing
                // its contents and skip nested fences just as the mask did.
                let mut at = start;
                while at < len {
                    let end = find(INLINE, at);
                    if end >= len || unit(end) != TICK {
                        break;
                    }
                    if fenced(end) {
                        at = after_block(end);
                        continue;
                    }
                    start = end + 1;
                    boundary = start;
                    break;
                }
            }
            continue;
        }
        if i != boundary && !char::from_u32(unit(i - 1)).is_some_and(lead) {
            continue;
        }
        let mut handle = [0_u8; 25];
        let mut n = 0;
        while n < handle.len() && start + n < len {
            let Ok(c) = u8::try_from(unit(start + n)) else {
                break;
            };
            if !(c.is_ascii_alphanumeric() || c == b'-') {
                break;
            }
            handle[n] = c.to_ascii_lowercase();
            n += 1;
        }
        if (2..=24).contains(&n) && seen.insert(handle) {
            emit(start, n);
        }
        start += n;
    }
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "message")]
extern "C" {
    fn find(kind: u32, from: usize) -> usize;
    fn unit(i: usize) -> u32;
    fn emit(start: usize, len: usize);
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn mentions(len: usize) {
    scan(
        len,
        |k, i| unsafe { find(k, i) },
        |i| unsafe { unit(i) },
        |i, n| unsafe { emit(i, n) },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn handles(s: &str) -> String {
        let text: Vec<u16> = s.encode_utf16().collect();
        let mut found = Vec::new();
        let next = |kind, from: usize| {
            (from..text.len())
                .find(|&i| match kind {
                    MARKER => matches!(text[i], 64 | 96),
                    INLINE => matches!(text[i], 10 | 96),
                    _ => text[i..].starts_with(&[96; 3]),
                })
                .unwrap_or(usize::MAX)
        };
        scan(
            text.len(),
            next,
            |i| u32::from(text[i]),
            |i, n| {
                found.push(
                    String::from_utf16(&text[i..i + n])
                        .unwrap()
                        .to_ascii_lowercase(),
                )
            },
        );
        found.join(",")
    }
    #[test]
    fn masked_boundaries_and_unpaired_backticks() {
        assert_eq!(
            handles("a`skip`@yes ```x```@keep `@no @last"),
            "yes,keep,last"
        );
        assert_eq!(handles("🙂＠other\r@kept @a-@missing"), "kept,a-");
    }
    #[test]
    fn delimiters_and_lengths() {
        assert_eq!(
            handles("@AB x@no @ab，@Yo-Yo：@x @0123456789012345678901234\u{feff}@ZZ\u{85}@skip"),
            "ab,yo-yo,zz"
        );
    }
    #[test]
    fn code_blocks_and_inline() {
        assert_eq!(
            handles("@one` @no ```\n@no``` @more`@two ``` @unfinished"),
            "one,two"
        );
        assert_eq!(handles("` @aa\n @bb ` @cc ` @dd"), "aa,bb,dd");
    }
}
