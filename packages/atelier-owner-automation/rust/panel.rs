//! Compile panel labels and numeric display rules into browser data.
//! Leave JS number rounding and local date formatting to the host.
const LIMIT: usize = 3;
const DAY_HOURS: usize = 24;
const DAY_THRESHOLD: usize = 2 * DAY_HOURS;
const TARGETS: [(&str, &str, Unit); 9] = [
    ("avoidable_asks", "可避免的提問", Unit::Asks),
    ("asks", "提問次數", Unit::Asks),
    ("stage_failures", "stage 失敗率", Unit::Failure),
    ("stage_retries", "重試次數", Unit::Retry),
    ("task_reworks", "返工輪數", Unit::Rework),
    ("lead_time", "交付前置時間", Unit::Lead),
    (
        "points_per_attention_hour",
        "每小時注意力完成點數",
        Unit::Points,
    ),
    ("self_initiated_share", "自發工作占比", Unit::Share),
    ("project_progress", "專案進度", Unit::Weighted),
];
#[derive(Clone, Copy)]
enum Unit {
    Asks,
    Failure,
    Retry,
    Rework,
    Lead,
    Points,
    Share,
    Weighted,
}
impl Unit {
    fn plan(self) -> String {
        let kpi = matches!(
            self,
            Self::Lead | Self::Share | Self::Points | Self::Weighted
        );
        let (pattern, precision) = match self {
            Self::Asks => ("每 10 次 stage {0} 次", 2),
            Self::Failure => ("{0}%", 1),
            Self::Retry => ("每次 stage {0} 次", 2),
            Self::Rework => ("每張任務 {0} 輪", 2),
            Self::Lead => ("中位數 {0}", 1),
            Self::Points => ("每小時 {0} 點", 2),
            Self::Share => ("{0}%", 0),
            Self::Weighted => ("加權 {0} 點", 1),
        };
        let scale = 10u32.pow(precision);
        let times = if matches!(self, Self::Failure | Self::Share) {
            100 * scale
        } else {
            scale
        };
        let hours = matches!(self, Self::Lead);
        format!(
            r#"{{"kpi":{kpi},"pattern":"{pattern}","scale":{scale},"times":{times},"hours":{hours}}}"#
        )
    }
}
fn compile() -> String {
    let targets = TARGETS
        .map(|(id, label, unit)| format!(r#""{id}":{{"label":"{label}","plan":{}}}"#, unit.plan()))
        .join(",");
    let status = [
        ("open", "進行中", true),
        ("landed", "已上線・等待驗收", true),
        ("closed", "已結案", false),
        ("reverted", "已還原", false),
        ("abandoned", "已放棄", false),
    ]
    .map(|(id, label, active)| format!(r#""{id}":{{"label":"{label}","active":{active}}}"#))
    .join(",");
    let verdicts = [
        ("pending", "待驗收", "Clock", "muted"),
        ("effective", "有效", "CircleCheck", "success"),
        ("ineffective", "無效", "CircleMinus", "muted"),
        ("regressed", "退步", "TrendingDown", "danger"),
        ("inconclusive", "無法判定", "CircleHelp", "muted"),
    ]
    .map(|(id, label, icon, tone)| {
        format!(r#""{id}":{{"label":"{label}","icon":"{icon}","tone":"{tone}"}}"#)
    })
    .join(",");
    let labels = |rows: &[(&str, &str)]| {
        rows.iter()
            .map(|(id, label)| format!(r#""{id}":"{label}""#))
            .collect::<Vec<_>>()
            .join(",")
    };
    let reasons = labels(&[
        ("manual", "手動"),
        ("signals", "新訊號"),
        ("bet_due", "驗收到期"),
        ("task_update", "任務更新"),
        ("task_recovery", "接手停滯任務"),
        ("circuit", "側錄熔斷"),
        ("coverage_stale", "側錄資料過期"),
    ]);
    let outcomes = labels(&[
        ("skipped_busy", "略過：上一輪尚未結束"),
        ("skipped_limit", "略過：已達每日上限"),
        ("failed", "喚醒失敗"),
    ]);
    format!(
        r#"{{"targets":{{{targets}}},"status":{{{status}}},"verdicts":{{{verdicts}}},"reasons":{{{reasons}}},"outcomes":{{{outcomes}}},"recent":{LIMIT},"day":{DAY_HOURS},"threshold":{DAY_THRESHOLD}}}"#
    )
}
fn main() {
    std::fs::write("view/panel.json", compile() + "\n").unwrap();
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn percentage_precision() {
        assert!(Unit::Failure.plan().contains(r#""times":1000"#));
        assert!(Unit::Share.plan().contains(r#""times":100,"#));
    }
    #[test]
    fn panel_contract() {
        let data = compile();
        assert_eq!(data.matches("\"active\":true").count(), 2);
        assert_eq!(data.matches("\"kpi\":true").count(), 4);
        assert_eq!(data.matches("\"hours\":true").count(), 1);
        assert_eq!(data.matches("{0}").count(), TARGETS.len());
        assert_eq!(DAY_THRESHOLD, 48);
    }
}
