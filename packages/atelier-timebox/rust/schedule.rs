//! Build all project-day choices once. The same policy reaches the daemon and
//! the browser without granting a view permission to instantiate WebAssembly.
mod countdown;
use std::fmt::Write;

const WEEK: [u8; 7] = [1, 2, 3, 4, 5, 6, 0];
const NAMES: [char; 7] = ['日', '一', '二', '三', '四', '五', '六'];

fn days(mask: u8) -> Vec<u8> {
    WEEK.into_iter()
        .filter(|day| mask & (1 << day) != 0)
        .collect()
}

fn label(days: &[u8]) -> String {
    if days.len() == 7 {
        return "每天".to_owned();
    }
    let name = |day: u8| NAMES[day as usize];
    if days.len() >= 3 && WEEK.windows(days.len()).any(|window| window == days) {
        return format!("週{}到週{}", name(days[0]), name(days[days.len() - 1]));
    }
    let mut result = String::from("週");
    for (i, day) in days.iter().enumerate() {
        if i > 0 {
            result.push('、');
        }
        result.push(name(*day));
    }
    result
}

// One source for planning, the composer, the badge and the local preview.
const ESTIMATES: [u16; 5] = [30, 45, 60, 90, 120];
const DEFAULT: u16 = ESTIMATES[2];
const SPLIT: u16 = ESTIMATES[3];
fn defaults() -> String {
    let cuts = countdown::CUTS;
    assert!(cuts
        .iter()
        .enumerate()
        .all(|(i, &cut)| countdown::phase(cut as f64) == i + 1));
    let mut choices = vec![15];
    choices.extend(ESTIMATES);
    choices.push(180);
    let names = NAMES.map(|ch| format!("週{ch}"));
    let mask = |days: &[u8]| days.iter().fold(0u8, |m, d| m | (1 << d));
    format!(
        r#""settings":{{"workStart":570,"workEnd":1110,"lunchStart":730,"lunchEnd":780,"bufferMinutes":10,"splitMinutes":{SPLIT},"restAfterMinutes":120,"restMinutes":15}},
"item":{{"estimateMinutes":{DEFAULT},"priority":"normal","deadline":{{"kind":"today"}},"complexity":"medium","fixedStart":null,"repeat":null}},
"cuts":{cuts:?},"choices":{choices:?},"estimates":{ESTIMATES:?},"fragments":{{"question":5,"review":15,"uat":20,"approval":5}},"names":{names:?},"fullWeek":{},"workWeek":{}"#,
        mask(&WEEK),
        mask(&WEEK[..5])
    )
}

fn main() {
    let mut output = format!(r#"{{{},"maxText":300,"labels":["#, defaults());
    for mask in 0..128 {
        if mask != 0 {
            output.push(',');
        }
        write!(output, "{:?}", label(&days(mask))).unwrap();
    }
    output.push_str(r#"],"days":["#);
    for mask in 0..128 {
        if mask != 0 {
            output.push(',');
        }
        write!(output, "{:?}", days(mask)).unwrap();
    }
    output.push_str(
        r#"],"errors":{"0":"要選至少一天。","127":"七天都排等於沒有限制，請少選幾天。"}}"#,
    );
    println!("{output}");
}

#[test]
fn every_day_set_round_trips_in_calendar_order() {
    for mask in 0..128 {
        let list = days(mask);
        assert_eq!(list.len(), mask.count_ones() as usize);
        assert_eq!(list.iter().fold(0u8, |n, day| n | (1 << day)), mask);
        assert!(list.windows(2).all(|p| (p[0] + 6) % 7 < (p[1] + 6) % 7));
    }
}

#[test]
fn ranges_stop_at_the_monday_boundary() {
    assert_eq!(label(&days(62)), "週一到週五");
    assert_eq!(label(&days(65)), "週六、日");
    assert_eq!(label(&days(97)), "週五到週日");
    assert_eq!(label(&days(67)), "週一、六、日");
    assert_eq!(label(&days(127)), "每天");
}
