//! Recurrence days use the proleptic Gregorian calendar, independent of the
//! host time zone. A Monday anchor keeps weekly intervals aligned even when
//! the first occurrence is mid-week.
const HORIZON: i32 = 5 * 366;
#[no_mangle]
pub extern "C" fn horizon() -> i32 {
    HORIZON
}

#[derive(Clone, Copy)]
struct Date {
    year: i32,
    month: i32,
    day: i32,
}
impl Date {
    fn decode(n: i32) -> Option<Self> {
        let date = Self {
            year: n / 10000,
            month: n / 100 % 100,
            day: n % 100,
        };
        (date.year >= 100
            && date.year <= 9999
            && (1..=12).contains(&date.month)
            && (1..=date.last()).contains(&date.day))
        .then_some(date)
    }
    fn leap(self) -> bool {
        self.year % 4 == 0 && (self.year % 100 != 0 || self.year % 400 == 0)
    }
    fn last(self) -> i32 {
        match self.month {
            2 => 28 + self.leap() as i32,
            4 | 6 | 9 | 11 => 30,
            _ => 31,
        }
    }
    fn index(self) -> i32 {
        self.year * 12 + self.month - 1
    }
    fn day_number(self) -> i32 {
        let y = self.year - 1;
        let before =
            [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][(self.month - 1) as usize];
        y * 365 + y / 4 - y / 100
            + y / 400
            + before
            + (self.month > 2 && self.leap()) as i32
            + self.day
            - 1
    }
}
struct Rule {
    kind: i32,
    interval: i32,
    mask: i32,
    day: i32,
    start: Date,
}
impl Rule {
    // Each selected weekday generates a disjoint arithmetic progression.
    fn regular(&self, mut visit: impl FnMut(i32, i32)) {
        if self.kind == 0 {
            visit(0, self.interval);
            return;
        }
        let anchor = self.start.day_number() % 7;
        let period = 7 * self.interval;
        for weekday in 0..7 {
            if self.mask & (1 << ((weekday + 1) % 7)) != 0 {
                visit((weekday - anchor).rem_euclid(period), period);
            }
        }
    }
    fn month(&self, index: i32) -> Option<i32> {
        let date = Date {
            year: index / 12,
            month: index % 12 + 1,
            day: self.day,
        };
        if self.day > date.last() {
            return None;
        }
        let offset = date.day_number() - self.start.day_number();
        (offset >= 0).then_some(offset)
    }
    fn count(&self, end: i32, cap: i32) -> i32 {
        if end < 0 {
            return 0;
        }
        let mut count = 0;
        if self.kind != 2 {
            self.regular(|first, period| {
                if end >= first {
                    count += 1 + (end - first) / period
                }
            });
        } else {
            // Only visit aligned months, skipping short months instead of
            // rolling a 29th, 30th or 31st into the following month.
            let mut index = self.start.index();
            while index <= self.start.index() + end / 28 + 1 && count < cap {
                if let Some(day) = self.month(index) {
                    if day > end {
                        break;
                    }
                    count += 1;
                }
                index += self.interval;
            }
        }
        count
    }
    fn next(&self, from: Date) -> Option<i32> {
        let threshold = (from.day_number() - self.start.day_number()).max(0);
        let mut best = threshold + HORIZON + 1;
        if self.kind != 2 {
            self.regular(|first, period| {
                let diff = (threshold - first).max(0);
                best = best.min(first + (diff + period - 1) / period * period);
            });
        } else {
            let mut index = self.start.index()
                + ((from.index() - self.start.index()).max(0) / self.interval) * self.interval;
            while index <= from.index().max(self.start.index()) + HORIZON / 28 + 1 {
                if let Some(day) = self.month(index) {
                    if day >= threshold {
                        best = best.min(day);
                        break;
                    }
                }
                index += self.interval;
            }
        }
        (best <= threshold + HORIZON).then_some(best)
    }
}

#[no_mangle]
pub extern "C" fn recurrence(
    mode: i32,
    kind: i32,
    interval: i32,
    mask: i32,
    day: i32,
    first: i32,
    target: i32,
    until: i32,
    limit: i32,
) -> i32 {
    let none = if mode == 2 { -1 } else { 0 };
    let (Some(start), Some(date)) = (Date::decode(first), Date::decode(target)) else {
        return none;
    };
    if !(1..=99).contains(&interval) || !(0..=2).contains(&kind) {
        return none;
    }
    let rule = Rule {
        kind,
        interval,
        mask,
        day: if day == 0 { start.day } else { day },
        start,
    };
    let offset = date.day_number() - start.day_number();
    // Historical through/split queries have a five-year counting horizon.
    // Next-occurrence queries instead count from the original start date.
    if mode == 0 || mode == 3 {
        return rule.count((offset - (mode == 3) as i32).min(HORIZON), i32::MAX);
    }
    let Some(next) = rule.next(date) else {
        return none;
    };
    if mode == 1 && next != offset {
        return none;
    }
    if until != 0
        && Date::decode(until).is_none_or(|end| start.day_number() + next > end.day_number())
    {
        return none;
    }
    if limit > 0 && rule.count(if mode == 1 { next.min(HORIZON) } else { next }, limit + 1) > limit
    {
        return none;
    }
    if mode == 1 {
        1
    } else {
        next
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn week_alignment() {
        let next = |date| recurrence(2, 1, 2, 10, 0, 20261111, date, 0, 0);
        assert_eq!(next(20261111), 0);
        assert_eq!(next(20261112), 12);
        assert_eq!(recurrence(0, 1, 2, 10, 0, 20261111, 20261125, 0, 0), 3);
    }
    #[test]
    fn leap_and_short_months() {
        assert!(Date::decode(21000229).is_none());
        assert!(Date::decode(20000229).is_some());
        assert_eq!(recurrence(2, 2, 1, 0, 31, 20240131, 20240201, 0, 0), 60);
        assert_eq!(recurrence(2, 2, 12, 0, 29, 20240229, 20240301, 0, 0), 1461);
    }
    #[test]
    fn historical_count_and_expiry() {
        assert_eq!(
            recurrence(0, 0, 1, 0, 0, 20200101, 21000101, 0, 0),
            HORIZON + 1
        );
        assert_eq!(recurrence(2, 0, 1, 0, 0, 20200101, 21000101, 0, 999), -1);
        assert_eq!(
            recurrence(2, 0, 3, 0, 0, 20200101, 20200102, 20200103, 0),
            -1
        );
    }
}
