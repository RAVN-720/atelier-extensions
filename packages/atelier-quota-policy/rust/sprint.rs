//! The daemon uses the lead time directly. The desktop and phone consume
//! compiled presentation and preference tables without evaluating Wasm.
pub const LEAD_HOURS: u32 = 4;

#[cfg(not(target_arch = "wasm32"))]
mod compiler {
    use super::LEAD_HOURS;
    const BLOCKS: [&str; 3] = ["unreadable", "exhausted", "no_reset"];
    const ALERTS: [(&str, bool); 3] = [
        ("lowUsage", false),
        ("lowRemaining", true),
        ("surplus", false),
    ];

    fn status(bits: u8) -> &'static str {
        let (active, manual, until, scheduled) =
            (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0);
        let blocked = bits >> 4;
        if active {
            match (manual, until) {
                (true, true) => "manualUntil",
                (true, false) => "manual",
                (false, true) => "autoUntil",
                (false, false) => "auto",
            }
        } else if blocked != 0 {
            BLOCKS[blocked as usize - 1]
        } else if scheduled {
            "scheduled"
        } else {
            "idle"
        }
    }

    pub fn compile() -> String {
        let mut settings = vec![
            r#""sprintAutoEnabled":true"#.to_owned(),
            r#""sprintAutoCodexEnabled":true"#.to_owned(),
            r#""sprintAutoClaudeEnabled":true"#.to_owned(),
            r#""primaryHome":"~/.codex-atelier-1""#.to_owned(),
            r#""secondaryHome":"~/.codex-atelier-2""#.to_owned(),
        ];
        let mut switches = Vec::new();
        let mut limits = Vec::new();
        let mut keys = Vec::new();
        for (prefix, on) in ALERTS {
            assert!(prefix.bytes().all(|c| c.is_ascii_alphabetic()));
            let flag = format!("{prefix}Enabled");
            let pct = format!("{prefix}Percent");
            settings.push(format!(r#""{flag}":{on}"#));
            settings.push(format!(r#""{pct}":20"#));
            switches.push(flag.clone());
            limits.push(format!(
                r#"{{"key":"{pct}","max":100,"error":"Percentages must be between 0 and 100."}}"#
            ));
            keys.extend([flag, pct]);
        }
        settings.push(r#""leadHours":24"#.into());
        keys.push("leadHours".into());
        let week = 7 * 24;
        limits.push(format!(r#"{{"key":"leadHours","max":{week},"error":"Lead time must be between 0 and {week} hours."}}"#));
        // Bit order is active, manual, has end, scheduled, blocker (two bits).
        let labels: Vec<_> = (0..64).map(status).collect();
        let lead = LEAD_HOURS * 3_600_000;
        format!(
            r#"{{"defaults":{{{}}},"notifications":{keys:?},"switches":{switches:?},"ranges":[{}],"lead":{lead},"blockers":{BLOCKS:?},"labels":{labels:?}}}"#,
            settings.join(","),
            limits.join(",")
        )
    }

    #[test]
    fn active_and_blocker_priority() {
        for blocker in 0..=3 {
            for bits in 0..16 {
                let k = status(blocker * 16 + bits);
                let expected = if bits & 1 == 1 {
                    ["auto", "manual", "autoUntil", "manualUntil"][((bits >> 1) & 3) as usize]
                } else if blocker != 0 {
                    ["unreadable", "exhausted", "no_reset"][blocker as usize - 1]
                } else if bits & 8 == 0 {
                    "idle"
                } else {
                    "scheduled"
                };
                assert_eq!(k, expected);
            }
        }
    }
    #[test]
    fn compilation_preserves_legacy_layout() {
        let plan = compile();
        assert!(plan.contains(
            r#""lowUsageEnabled":false,"lowUsagePercent":20,"lowRemainingEnabled":true"#
        ));
        assert!(plan.contains(r#""lead":14400000"#));
        assert!(plan.contains(r#""key":"leadHours","max":168"#));
    }
}
#[cfg(not(target_arch = "wasm32"))]
#[allow(dead_code)]
fn main() {
    println!("{}", compiler::compile())
}
