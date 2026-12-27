//! Reserve exact matches first, then align edited statements by coverage.
//! Only the winning spans cross back for Unicode and requirement checks.
use super::{INPUT, OUTPUT};
use std::{cell::RefCell, collections::BTreeMap};

struct Statement {
    key: u32,
    block: u32,
    terms: Vec<u32>,
}
#[derive(Default)]
struct Alignment {
    old: Vec<Statement>,
    current: Vec<Statement>,
    pending: Vec<usize>,
    intact: Vec<Option<usize>>,
    owner: Vec<Option<usize>>,
    spans: Vec<Vec<usize>>,
    terms: usize,
    ready: bool,
}
struct Candidate {
    old: usize,
    start: usize,
    end: usize,
    covered: usize,
    score: f64,
}

impl Alignment {
    fn prepare(&mut self) {
        let mut positions = BTreeMap::new();
        for (i, s) in self.current.iter().enumerate() {
            positions.entry(s.key).or_insert(i);
        }
        self.intact.resize(self.current.len(), None);
        self.owner.resize(self.current.len(), None);
        self.spans.resize_with(self.old.len(), Vec::new);
        for (i, s) in self.old.iter().enumerate() {
            if let Some(&j) = positions.get(&s.key) {
                self.intact[j].get_or_insert(i);
            } else {
                self.pending.push(i);
            }
        }
        self.ready = true;
    }
    fn candidate(&self, o: usize) -> Option<Candidate> {
        let statement = &self.old[o];
        let mut best: Option<Candidate> = None;
        // The input terms are dense report-local slots. Mark membership once per
        // old sentence and use distinct epochs for each possible start position.
        let mut need = vec![false; self.terms];
        for &term in &statement.terms {
            need[term as usize] = true;
        }
        let mut seen = vec![0; self.terms];
        let same = |p: usize| self.old[p].block == statement.block;
        for start in 0..self.current.len() {
            if self.intact[start].is_some() {
                continue;
            }
            if let Some(p) = self.owner[start] {
                if !(same(p)
                    && ((p + 1 == o && self.spans[p].last() == Some(&start))
                        || (p == o + 1 && self.spans[p][0] == start)))
                {
                    continue;
                }
            }
            let (mut covered, mut size) = (0, 0);
            for end in start..self.current.len() {
                if let Some(p) = self.intact[end] {
                    if !same(p) {
                        break;
                    }
                    continue;
                }
                let shared_end = self.owner[end]
                    .is_some_and(|p| p == o + 1 && same(p) && self.spans[p][0] == end);
                if self.owner[end].is_some() && end != start && !shared_end {
                    break;
                }
                for &id in &self.current[end].terms {
                    let i = id as usize;
                    if seen[i] == start + 1 {
                        continue;
                    }
                    seen[i] = start + 1;
                    size += 1;
                    if need[i] {
                        covered += 1;
                    }
                }
                let score = covered as f64 / (statement.terms.len() + size - covered) as f64;
                if best.as_ref().is_none_or(|b| {
                    covered > b.covered || (covered == b.covered && score > b.score)
                }) {
                    best = Some(Candidate {
                        old: o,
                        start,
                        end,
                        covered,
                        score,
                    });
                }
                if covered == statement.terms.len() || shared_end {
                    break;
                }
            }
        }
        best
    }
    fn next(&mut self, out: &mut Vec<f64>) -> i32 {
        if !self.ready {
            self.prepare();
        }
        if self.pending.is_empty() {
            return 0;
        }
        let mut best: Option<Candidate> = None;
        for &o in &self.pending {
            if let Some(c) = self.candidate(o) {
                if best.as_ref().is_none_or(|b| c.score > b.score) {
                    best = Some(c);
                }
            }
        }
        let Some(c) = best else { return -1 };
        let o = c.old;
        let parts: Vec<_> = (c.start..=c.end)
            .filter(|&i| self.intact[i].is_none())
            .collect();
        let mut emit = |index: usize, items: &[usize]| {
            out.extend([index as f64, items.len() as f64]);
            out.extend(items.iter().map(|i| *i as f64));
        };
        emit(o, &parts);
        let mut partners = Vec::new();
        for &i in &parts {
            if let Some(p) = self.owner[i] {
                if partners.contains(&p) {
                    continue;
                }
                partners.push(p);
                let mut union = parts.clone();
                union.extend(&self.spans[p]);
                union.sort_unstable();
                union.dedup();
                emit(p, &union);
            } else {
                self.owner[i] = Some(o);
            }
        }
        self.spans[o] = parts;
        self.pending.retain(|&i| i != o);
        out.len() as i32
    }
}
thread_local! {static PLAN:RefCell<Alignment>=RefCell::default();}
#[no_mangle]
pub extern "C" fn retention_statement(old: bool, key: u32, block: u32) {
    PLAN.with_borrow_mut(|plan| {
        let terms = INPUT.with_borrow(|v| v.clone());
        if let Some(&id) = terms.iter().max() {
            plan.terms = plan.terms.max(id as usize + 1);
        }
        let s = Statement { key, block, terms };
        if old {
            plan.old.push(s);
        } else {
            plan.current.push(s);
        }
    })
}
#[no_mangle]
pub extern "C" fn retention_next() -> i32 {
    OUTPUT.with_borrow_mut(|out| {
        out.clear();
        PLAN.with_borrow_mut(|p| p.next(out))
    })
}

#[no_mangle]
pub extern "C" fn retention_reset() {
    PLAN.with_borrow_mut(|p| *p = Alignment::default());
}

#[test]
fn shared_edge_is_checked_again_in_order() {
    let mut plan = Alignment {
        terms: 3,
        ..Alignment::default()
    };
    let s = |key, terms| Statement {
        key,
        terms,
        block: 0,
    };
    plan.old = vec![s(0, vec![1]), s(1, vec![2])];
    plan.current = vec![s(2, vec![1, 2])];
    let mut out = vec![];
    assert_eq!(plan.next(&mut out), 3);
    assert_eq!(out, [0., 1., 0.]);
    out.clear();
    assert_eq!(plan.next(&mut out), 6);
    assert_eq!(out, [1., 1., 0., 0., 1., 0.]);
    assert_eq!(plan.next(&mut out), 0);
}

// Unicode segmentation stays with the host. Each nonempty normalized token is
// one UTF-16 line. CR separates old clauses; a leading '!' requires every token
// in a symbol-only clause. Do not normalize code spans or numeric neighbors.
fn quantity(word: &[u16]) -> bool {
    matches!(word.first(), Some(48..=57))
}
fn literal(word: &[u16]) -> bool {
    word.first() == Some(&96)
        || CONDITIONS
            .iter()
            .any(|s| word.iter().copied().eq(s.encode_utf16()))
}
fn preserves(old: &[u16], current: &[u16]) -> bool {
    let tokens = || current.split(|&c| c == 10);
    let mut remaining = tokens().filter(|word| quantity(word));
    // Build only on demand, once per span. The empty right edge lets a
    // final word participate in presence checks without inventing a neighbor.
    let mut pairs = None;
    let exception = std::cell::OnceCell::new();
    let mut contains = |word: &[u16], next: Option<&[u16]>| {
        let index = pairs.get_or_insert_with(|| {
            let mut entries: Vec<_> = tokens()
                .zip(tokens().skip(1).chain(std::iter::once(&[][..])))
                .collect();
            entries.sort_unstable();
            entries
        });
        match next {
            Some(right) => index.binary_search(&(word, right)).is_ok(),
            None => index.binary_search_by(|entry| entry.0.cmp(word)).is_ok(),
        }
    };
    for clause in old.split(|&c| c == 13) {
        let Some((&mode, body)) = clause.split_first() else {
            return false;
        };
        let mut previous = None;
        let mut words = body.split(|&c| c == 10).peekable();
        while let Some(word) = words.next() {
            if quantity(word) {
                // Duplicate quantities must each consume a distinct occurrence.
                if !remaining.any(|part| part == word) {
                    return false;
                }
                let pair = words
                    .peek()
                    .map(|&next| (word, next))
                    .or_else(|| previous.map(|p| (p, word)));
                if pair.is_some_and(|(left, right)| !contains(left, Some(right))) {
                    return false;
                }
            } else if (mode == b'!' as u16 || literal(word)) && !contains(word, None) {
                // The exception synonym is valid only for presence, never adjacency.
                if !word.iter().copied().eq("except".encode_utf16())
                    || !*exception.get_or_init(|| {
                        tokens().any(|t| t.iter().copied().eq("exception".encode_utf16()))
                    })
                {
                    return false;
                }
            }
            previous = Some(word);
        }
    }
    true
}

#[no_mangle]
pub extern "C" fn retention_requirements(split: usize) -> bool {
    super::sentences::TEXT.with_borrow(|text| {
        text.split_at_checked(split)
            .is_some_and(|(old, current)| preserves(old, current))
    })
}

#[test]
fn edits_preserve_conditions_code_and_symbol_only_clauses() {
    let keeps = |a: &str, b: &str| {
        preserves(
            &a.encode_utf16().collect::<Vec<_>>(),
            &b.encode_utf16().collect::<Vec<_>>(),
        )
    };
    assert!(keeps(".except\n`A B`\r!_\n`>`", "exception\n_\n`>`\n`A B`"));
    assert!(!keeps(".except\n`A B`", "exception\n`a b`"));
    assert!(!keeps("!_\n`>`", "`>`"));
    assert!(keeps(".ok\n_", "ok"));
    for condition in [
        "if", "unless", "except", "only", "before", "after", "until", "without",
    ] {
        assert!(!keeps(&format!(".{condition}"), "other"));
    }
}

#[test]
fn quantities_keep_order_multiplicity_and_clause_local_neighbors() {
    let keeps = |a: &str, b: &str| {
        preserves(
            &a.encode_utf16().collect::<Vec<_>>(),
            &b.encode_utf16().collect::<Vec<_>>(),
        )
    };
    let rule = ".17\n秒\r.待\n30";
    assert!(keeps(rule, "17\n秒\nthen\n待\n30"));
    assert!(!keeps(rule, "待\n30\n17\n秒"));
    assert!(!keeps(rule, "17\n分\n待\n30"));
    assert!(!keeps(rule, "17\n秒\n讀\n30"));
    assert!(!keeps(".1\r.1", "1"));
    assert!(keeps(".1\r.1", "1\n2\n1"));
    assert!(!keeps(".3.5\nexception", "3.5\nexcept"));
}

// Clause separators use JavaScript's ASCII word boundary even before non-Latin
// text. Token offsets and punctuation are measured in UTF-16 units.
const CONDITIONS: [&str; 8] = [
    "if", "unless", "except", "only", "before", "after", "until", "without",
];
fn condition_start(text: &[u16]) -> bool {
    CONDITIONS.iter().any(|word| {
        let Some((prefix, rest)) = text.split_at_checked(word.len()) else {
            return false;
        };
        !matches!(rest.first(), Some(48..=57 | 65..=90 | 95 | 97..=122))
            && prefix
                .iter()
                .zip(word.bytes())
                .all(|(&unit, b)| unit == b as u16 || unit == b.to_ascii_uppercase() as u16)
    })
}

// Convert token starts into exclusive token ends in place. There cannot be
// more nonempty clauses than tokens. Ignore punctuation within code spans.
fn ranges(text: &mut [u16], starts: &mut [u32], clauses: bool) -> usize {
    use super::sections::space;
    let (mut i, mut token, mut count, mut start) = (0, 0, 0, 0);
    while i < text.len() {
        if text[i] == 96 {
            if let Some(n) = text[i + 1..].iter().position(|&u| u == 96 || u == 10) {
                if n > 0 && text[i + n + 1] == 96 {
                    // The mask contributes a word character to an adjacent
                    // condition. For instance if`x` has no boundary after if.
                    text[i..i + n + 2].fill(b'x' as u16);
                    i += n + 2;
                    continue;
                }
            }
        }
        i += 1;
    }
    i = 0;
    while i < text.len() {
        if !space(text[i]) {
            i += 1;
            continue;
        }
        let end = i;
        let punctuation = i > 0
            && (matches!(
                text[i - 1],
                33 | 46 | 59 | 63 | 0x3002 | 0xff01 | 0xff1f | 0xff1b
            ) || clauses && text[i - 1] == 44);
        while i < text.len() && space(text[i]) {
            i += 1
        }
        if punctuation || text[end..i].contains(&10) || clauses && condition_start(&text[i..]) {
            while token < starts.len() && (starts[token] as usize) < end {
                token += 1
            }
            if token > start {
                starts[count] = token as u32;
                count += 1;
                start = token;
            }
        }
    }
    if start < starts.len() {
        starts[count] = starts.len() as u32;
        count += 1;
    }
    count
}

#[no_mangle]
pub extern "C" fn retention_ranges(clauses: bool) -> usize {
    super::sentences::TEXT
        .with_borrow_mut(|text| INPUT.with_borrow_mut(|starts| ranges(text, starts, clauses)))
}
#[test]
fn ranges_keep_code_atomic_and_respect_clause_boundaries() {
    let ends = |text: &str, offsets: &[u32], clauses| {
        let mut values = offsets.to_vec();
        let count = ranges(
            &mut text.encode_utf16().collect::<Vec<_>>(),
            &mut values,
            clauses,
        );
        values.truncate(count);
        values
    };
    let text = "a `x. if y` IF中。 b\nc";
    assert_eq!(ends(text, &[0, 2, 12, 17, 19], false), [3, 4, 5]);
    assert_eq!(ends(text, &[0, 2, 12, 17, 19], true), [2, 3, 4, 5]);
    assert_eq!(ends("a if_more, b", &[0, 2, 11], true), [2, 3]);
    assert_eq!(ends("a if_more, b", &[0, 2, 11], false), [3]);
    assert_eq!(ends("a\u{3000}before b", &[0, 2, 9], true), [1, 3]);
    assert_eq!(ends("a except`x`", &[0, 2, 8], true), [3]);
    assert_eq!(ends("a except`x", &[0, 2, 9], true), [1, 3]);
    assert!(ends("\n\n", &[], true).is_empty());
}
