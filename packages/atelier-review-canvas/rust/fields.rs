//! Compile editable paths into a prefix tree. The editor can reject a
//! branch without visiting the data below it. A cell may be both a leaf
//! and an object with a text field. An array index is never a cell key.
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Inline,
    Plain,
    Markdown,
}
use Kind::*;

const OWNERS: &[(&str, &[(&str, Kind)])] = &[
    ("heading", &[("text", Inline), ("lead", Inline)]),
    ("text", &[("markdown", Markdown)]),
    ("callout", &[("title", Inline), ("text", Markdown)]),
    (
        "facts",
        &[("items.#.label", Inline), ("items.#.value", Markdown)],
    ),
    ("quote", &[("text", Markdown), ("source", Inline)]),
    ("list", &[("items.#", Markdown)]),
    ("questions", &[("items.#", Markdown)]),
    ("code", &[("text", Plain)]),
    (
        "table",
        &[
            ("columns.#.label", Inline),
            ("rows.#.group", Inline),
            ("rows.#.cells.*", Inline),
            ("rows.#.cells.*.text", Inline),
        ],
    ),
    (
        "timeline",
        &[
            ("items.#.when", Inline),
            ("items.#.title", Inline),
            ("items.#.text", Inline),
        ],
    ),
    (
        "kanban",
        &[("columns.#.title", Inline), ("columns.#.cards.#", Inline)],
    ),
    (
        "options",
        &[
            ("items.#.title", Inline),
            ("items.#.pros.#", Inline),
            ("items.#.cons.#", Inline),
        ],
    ),
    ("stepper", &[("steps.#.label", Inline)]),
    ("checklist", &[("items.#.text", Inline)]),
    (
        "links",
        &[("items.#.label", Inline), ("items.#.meta", Inline)],
    ),
    (
        "metrics",
        &[("items.#.label", Inline), ("items.#.note", Inline)],
    ),
    (
        "delta",
        &[
            ("label", Inline),
            ("before.label", Inline),
            ("after.label", Inline),
            ("change", Inline),
        ],
    ),
    ("bars", &[("title", Inline), ("items.#.label", Inline)]),
    ("share", &[("label", Inline)]),
    (
        "line",
        &[
            ("title", Inline),
            ("x.#", Inline),
            ("series.#.name", Inline),
        ],
    ),
    ("gallery", &[]),
    ("compare", &[]),
    ("annotated", &[]),
    ("ask", &[]),
    ("diagram", &[]),
    ("drawio", &[]),
];

#[derive(Default)]
struct Node {
    kind: Option<Kind>,
    children: BTreeMap<&'static str, Node>,
}
impl Node {
    fn add(&mut self, path: &'static str, kind: Kind) {
        let mut node = self;
        for key in path.split('.') {
            assert!(!key.is_empty() && key != "kind" && !key.contains('"'));
            node = node.children.entry(key).or_default();
        }
        assert!(node.kind.replace(kind).is_none());
    }
    fn json(&self) -> String {
        if self.children.contains_key("#") || self.children.contains_key("*") {
            assert_eq!(self.children.len(), 1);
        }
        let mut entries = vec![];
        if let Some(kind) = self.kind {
            entries.push(format!(
                r#""kind":"{}""#,
                match kind {
                    Inline => "inline",
                    Plain => "plain",
                    Markdown => "markdown",
                }
            ));
        }
        for (key, child) in &self.children {
            entries.push(format!(r#""{key}":{}"#, child.json()));
        }
        format!("{{{}}}", entries.join(","))
    }
}
fn schema() -> Node {
    let mut root = Node::default();
    for &(owner, patterns) in OWNERS {
        let mut block = Node::default();
        for &(path, kind) in patterns {
            block.add(path, kind)
        }
        assert!(root.children.insert(owner, block).is_none());
    }
    root
}
fn main() {
    println!("{}", schema().json())
}

#[test]
fn table_cells_can_be_strings_or_annotated_objects() {
    let root = schema();
    let cells =
        &root.children["table"].children["rows"].children["#"].children["cells"].children["*"];
    assert_eq!(cells.kind, Some(Inline));
    assert_eq!(cells.children["text"].kind, Some(Inline));
    assert_eq!(cells.children.len(), 1);
}
#[test]
fn only_explicit_text_owners_are_editable() {
    let root = schema();
    for kind in [
        "gallery",
        "compare",
        "annotated",
        "ask",
        "diagram",
        "drawio",
    ] {
        assert!(root.children[kind].children.is_empty());
    }
    assert_eq!(root.children["code"].children["text"].kind, Some(Plain));
    assert_eq!(
        root.children["text"].children["markdown"].kind,
        Some(Markdown)
    );
    assert_eq!(root.children.len(), 26);
}
