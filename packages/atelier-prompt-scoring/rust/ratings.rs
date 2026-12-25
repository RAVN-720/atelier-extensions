//! Keep prompt page deductions and corpus measurements in one place.
//! Sentence hashes are opaque host slots, in ascending range order.
use std::cell::RefCell;

const WEIGHTS: [f64; 5] = [0.3, 0.2, 0.2, 0.15, 0.15];
#[no_mangle]
pub extern "C" fn dimension_weight(i: usize) -> f64 {
    WEIGHTS[i]
}

#[no_mangle]
pub extern "C" fn length_penalty(size: f64, budget: f64) -> f64 {
    if size <= budget {
        0.
    } else {
        (5. + (20. * (size / budget - 1.)).round()).min(20.)
    }
}
#[no_mangle]
pub extern "C" fn clarity_penalty(
    emphasis: bool,
    long: bool,
    negative: bool,
    vague: bool,
    mixed: bool,
) -> f64 {
    let mut weight: f64 = 0.;
    if emphasis {
        weight += 0.5;
    }
    if long {
        weight += 0.3;
    }
    if negative {
        weight += 0.3;
    }
    weight += if vague {
        0.7
    } else if mixed {
        0.4
    } else {
        0.
    };
    weight.min(1.)
}
#[no_mangle]
pub extern "C" fn clarity_score(penalty: f64, items: f64, broken: f64) -> f64 {
    (100. * (1. - penalty / items.max(1.)) - broken.min(30.))
        .round()
        .clamp(0., 100.)
        .max(0.)
}

#[derive(Default)]
struct Position {
    first: u32,
    last: u32,
    earlier: u32,
    count: u32,
}
thread_local! {static POSITIONS:RefCell<Vec<Position>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn page_position(slot: usize, at: u32) -> u32 {
    POSITIONS.with_borrow_mut(|rows| {
        if slot == rows.len() {
            rows.push(Position {
                first: at,
                ..Position::default()
            });
        }
        let row = &mut rows[slot];
        if at != row.last {
            row.earlier = row.count;
            row.last = at;
        }
        row.count += 1;
        row.earlier
    })
}
// 0: keep, 1: an earlier local occurrence, 2: another source.
// A match in the surrounding corpus takes precedence over a judged pair.
#[no_mangle]
pub extern "C" fn page_duplicate(ordinal: u32, other: bool, inside: usize, at: u32) -> u32 {
    if ordinal > 0 {
        return 1;
    }
    if !other {
        return 0;
    }
    if inside == 0 {
        return 2;
    }
    POSITIONS.with_borrow(|rows| u32::from(rows[inside - 1].first < at))
}

fn dimensions(
    rules: f64,
    conflicts: f64,
    layers: f64,
    copies: f64,
    clarity: f64,
    length: f64,
    points: f64,
    cap: f64,
) -> [f64; 7] {
    let share = |n: f64| (100. - 100. * (n / rules.max(1.)).min(1.)).round();
    let values = [
        (100. - points * conflicts).max(0.),
        share(layers),
        share(copies),
        clarity,
        100. - length,
    ];
    let weighted = values
        .iter()
        .zip(WEIGHTS)
        .fold(0., |sum, (value, w)| sum + value * w)
        .round();
    let total = if conflicts != 0. {
        weighted.min(cap)
    } else {
        weighted
    };
    let optimize = total < 80. || values.iter().any(|&v| v < 70.);
    [
        values[0],
        values[1],
        values[2],
        values[3],
        values[4],
        total,
        u32::from(optimize) as f64,
    ]
}

#[no_mangle]
pub extern "C" fn page_score(
    rules: f64,
    conflicts: f64,
    layers: f64,
    copies: f64,
    penalty: f64,
    broken: f64,
    size: f64,
    budget: f64,
    points: f64,
    cap: f64,
) -> *const f64 {
    let values = dimensions(
        rules,
        conflicts,
        layers,
        copies,
        clarity_score(penalty, rules, broken),
        length_penalty(size, budget),
        points,
        cap,
    );
    super::OUTPUT.with_borrow_mut(|out| {
        out.clear();
        out.extend(values);
        out.as_ptr()
    })
}

#[test]
fn order_keeps_equal_offsets_and_first_cross_reference() {
    assert_eq!(page_position(0, 0), 0);
    assert_eq!(page_position(1, 1), 0);
    assert_eq!(page_position(1, 1), 0);
    assert_eq!(page_position(1, 2), 2);
    assert_eq!(page_duplicate(0, true, 2, 0), 0);
    assert_eq!(page_duplicate(0, true, 1, 1), 1);
    assert_eq!(page_duplicate(0, true, 0, 0), 2);
    assert_eq!(page_duplicate(1, true, 0, 2), 1);
}
#[test]
fn score_boundaries() {
    assert_eq!(clarity_penalty(true, true, true, true, false), 1.);
    assert_eq!(clarity_score(0., 0., 35.), 70.);
    assert_eq!(length_penalty(1500., 1500.), 0.);
    assert_eq!(length_penalty(1501., 1500.), 5.);
    assert_eq!(
        dimensions(0., 0., 0., 0., 100., 0., 50., 69.),
        [100., 100., 100., 100., 100., 100., 0.]
    );
    assert_eq!(
        dimensions(1., 1., 0., 0., 100., 0., 50., 69.),
        [50., 100., 100., 100., 100., 69., 1.]
    );
}
