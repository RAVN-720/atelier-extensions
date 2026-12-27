// A choice is exactly "i" followed by one or more ASCII digits. Permit
// arbitrarily many leading zeroes without allocating a capture string.
fn advance(mut value: usize, digits: &[u16], limit: usize) -> Option<usize> {
    for &unit in digits {
        let digit = unit.checked_sub(b'0' as u16)?;
        if digit > 9 {
            return None;
        }
        value = value.checked_mul(10)?.checked_add(digit as usize)?;
        if value >= limit {
            return None;
        }
    }
    Some(value)
}
