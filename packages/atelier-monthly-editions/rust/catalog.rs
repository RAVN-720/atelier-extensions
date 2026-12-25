//! Compile the runtime and settings projections from the same calendar.
//! Run only when editing the table. The browser never needs an audio table or a guest.
use std::collections::HashSet;

#[derive(Clone, Copy)]
struct Month(
    &'static str,
    u16,
    &'static str,
    &'static str,
    &'static str,
    [f64; 3],
);
include!("year.rs");

fn safe(s: &str) -> bool {
    !s.trim().is_empty() && !s.contains(['"', '\\']) && !s.chars().any(char::is_control)
}

fn compile(year: &[Month; 12]) -> Result<(String, String), &'static str> {
    let mut styles = HashSet::new();
    let (mut months, mut labels, mut view, mut pins) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (pin, &Month(name, hue, glyph, style, label, notes)) in year.iter().enumerate() {
        if ![name, glyph, style, label].into_iter().all(safe)
            || hue > 360
            || name.encode_utf16().count() > 80
            || glyph.encode_utf16().count() > 16
        {
            return Err("invalid palette");
        }
        if !style.bytes().all(|b| b.is_ascii_lowercase()) || !styles.insert(style) {
            return Err("invalid or duplicate style");
        }
        if notes.iter().any(|n| !(100.0..=4000.0).contains(n)) {
            return Err("invalid chime");
        }
        let [a, b, c] = notes;
        months.push(format!(r#"{{"name":"{name}","hue":{hue},"glyph":"{glyph}","style":"{style}","chime":[{a},{b},{c}]}}"#));
        labels.push(format!(r#""{style}":"{label}""#));
        view.push(format!(r#"{{"name":"{name}","label":"{label}"}}"#));
        pins.push(pin.to_string());
    }
    // A stored pin permits leading zeroes but never whitespace, signs or fractions.
    let runtime = format!(
        r#"{{"pins":"^0*(?:{})$","editions":[{}],"labels":{{{}}}}}"#,
        pins.join("|"),
        months.join(","),
        labels.join(",")
    );
    Ok((runtime, format!("[{}]", view.join(","))))
}
fn main() {
    let (runtime, view) = compile(&YEAR).unwrap();
    for (target, data) in [("src/editions.json", runtime), ("view/months.json", view)] {
        std::fs::write(target, format!("{data}\n")).unwrap();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn each_style_appears_once() {
        let mut year = YEAR;
        year[6].3 = year[8].3;
        assert_eq!(compile(&year).unwrap_err(), "invalid or duplicate style");
    }
    #[test]
    fn invalid_inputs() {
        for value in [99.99, 4000.01, 0.0, -1.0, f64::NAN, f64::INFINITY] {
            let mut year = YEAR;
            year[2].5[0] = value;
            assert!(compile(&year).is_err());
        }
        for bad in ["", " ", "a\n", "\"", "\\"] {
            let mut year = YEAR;
            year[2].4 = bad;
            assert!(compile(&year).is_err());
        }
    }
    #[test]
    fn split_payloads() {
        let (runtime, view) = compile(&YEAR).unwrap();
        assert_eq!(runtime.matches("\"chime\"").count(), 12);
        assert_eq!(view.matches("\"label\"").count(), 12);
        assert!(!view.contains("chime"));
        for Month(name, _, _, _, label, _) in YEAR {
            assert!(view.contains(&format!(r#"{{"name":"{name}","label":"{label}"}}"#)));
        }
    }
}
