//! Generate both sides of the KPI contract. Field order follows metrics::rate.
//! Keep the browser payload to display labels and tints, without avatar generation prompts.
mod kpi;

const DAYS: usize = 30;
const LABELS: [(&str, &str); 4] = [
    ("lead_time", "交付前置時間"),
    ("points_per_attention_hour", "每小時注意力完成點數"),
    ("self_initiated_share", "自發工作占比"),
    ("project_progress", "專案進度"),
];
const TINTS: [&str; 6] = ["sky", "terracotta", "sage", "lilac", "butter", "rose"];
const RESERVED: [(&str, usize); 6] = [
    ("atelier", 0),
    ("release", 1),
    ("capacity", 2),
    ("coach", 3),
    ("dispatch", 4),
    ("hr", 2),
];

fn compile() -> (String, String) {
    let mut labels = Vec::new();
    let mut keys = Vec::new();
    for (index, (key, label)) in LABELS.iter().enumerate() {
        assert!(key.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') && !keys.contains(key));
        assert!(!label.is_empty() && label.chars().all(char::is_alphabetic));
        keys.push(*key);
        let lower = kpi::lower(index as f64);
        labels.push(format!(r#""{key}":{{"label":"{label}","lower":{lower}}}"#));
    }
    let mut reserved = Vec::new();
    for (name, index) in RESERVED {
        assert!(name.bytes().all(|b| b.is_ascii_lowercase()));
        reserved.push(format!(r#""{name}":"{}""#, TINTS[index]));
    }
    assert!(TINTS
        .iter()
        .all(|s| s.bytes().all(|b| b.is_ascii_lowercase())));
    (
        format!(r#"{{"days":{DAYS},"keys":{keys:?}}}"#),
        format!(
            r#"{{"days":{DAYS},"metrics":{{{}}},"tints":{TINTS:?},"reserved":{{{}}}}}"#,
            labels.join(","),
            reserved.join(",")
        ),
    )
}

fn main() {
    let (server, view) = compile();
    std::fs::write("src/kpi-keys.json", server + "\n").unwrap();
    std::fs::write("view/kpi-display.json", view + "\n").unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_direction_per_rate() {
        let (server, view) = compile();
        assert!(server.contains(r#"["lead_time", "points_per_attention_hour", "self_initiated_share", "project_progress"]"#));
        assert_eq!(view.matches("\"lower\":true").count(), 1);
        assert!(kpi::lower(0.));
        assert!(!kpi::lower(-1.));
    }
    #[test]
    fn reserved_handles_have_stable_tints() {
        let (_, view) = compile();
        assert!(view.contains(r#""hr":"sage""#));
        assert!(view.contains(r#""dispatch":"butter""#));
    }
}
