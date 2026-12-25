//! Build-only OpenCC s2tw table compiler. Locale extraction is delegated to
//! the package's public ESM export. No dictionary path guesses or JS sorting.
use std::{
    collections::BTreeMap,
    env, fs,
    io::{self, BufWriter, Write},
};

type Dictionary = BTreeMap<Vec<u16>, Vec<u16>>;
fn encode(group: &str) -> Dictionary {
    let mut entries = Dictionary::new();
    // Within one dictionary a later row wins. Earlier dictionaries within
    // a group take priority over later dictionaries.
    for source in group.split('\0').rev() {
        for line in source.split('|') {
            let mut columns = line.split(' ');
            let key = columns
                .next()
                .filter(|s| !s.is_empty())
                .expect("missing source");
            let value = columns.next().expect("missing replacement");
            entries.insert(key.encode_utf16().collect(), value.encode_utf16().collect());
        }
    }
    entries
}
fn compile(input: &str, mut out: impl Write) -> io::Result<()> {
    let groups: Vec<_> = input.split("\0\0").collect();
    assert_eq!(groups.len(), 4);
    let first: Vec<_> = groups[1].split('\0').take(2).collect();
    assert_eq!(first.join("\0"), groups[3]);
    let boundary = encode(groups[3]);
    let mut words = Vec::new();
    for (i, group) in groups[..3].iter().enumerate() {
        let entries = encode(group);
        out.write_all(&u32::try_from(entries.len()).unwrap().to_le_bytes())?;
        for (key, value) in entries {
            out.write_all(&u32::try_from(words.len()).unwrap().to_le_bytes())?;
            for size in [key.len(), value.len()] {
                out.write_all(&u16::try_from(size).unwrap().to_le_bytes())?;
            }
            out.write_all(&u32::from(i == 1 && boundary.contains_key(&key)).to_le_bytes())?;
            for unit in key.into_iter().chain(value) {
                words.extend_from_slice(&unit.to_le_bytes());
            }
        }
    }
    out.write_all(&words)?;
    out.flush()
}
fn main() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let source = fs::read_to_string(args.next().expect("dictionary input"))?;
    let output = BufWriter::new(fs::File::create(args.next().expect("lexicon output"))?);
    compile(&source, output)
}
#[test]
fn source_order_and_utf16_sort() {
    let entries = encode("a b|a c|😀 x|\u{e000} y\0a z");
    let pairs: Vec<_> = entries
        .into_iter()
        .map(|(k, v)| {
            (
                String::from_utf16(&k).unwrap(),
                String::from_utf16(&v).unwrap(),
            )
        })
        .collect();
    assert_eq!(pairs[0], ("a".into(), "c".into()));
    assert_eq!(pairs[1].0, "😀");
}
#[test]
fn tables_use_byte_offsets_and_segment_only_the_middle_group() {
    let mut bytes = Vec::new();
    compile("a b\0\0b c\0c d\0\0d e\0\0b c\0c d", &mut bytes).unwrap();
    let field = |i| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
    assert_eq!([field(0), field(16), field(44)], [1, 2, 1]);
    assert_eq!([field(4), field(20), field(32), field(48)], [0, 4, 8, 12]);
    assert_eq!([field(12), field(28), field(40), field(56)], [0, 1, 1, 0]);
}
