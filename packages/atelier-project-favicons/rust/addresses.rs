//! Exact literal policy for the existing host URL and resolver pipeline.
//! Use fixed-size arrays, with no split collections or normalized string copies.
const LITERAL: u32 = 1;
const BLOCKED: u32 = 2;

fn quad(host: &[u8]) -> Option<[u8; 4]> {
    let mut octets = [0; 4];
    let mut parts = host.split(|&b| b == b'.');
    for slot in &mut octets {
        let part = parts.next()?;
        if !(1..=3).contains(&part.len()) {
            return None;
        }
        let mut value = 0u16;
        for &digit in part {
            if !digit.is_ascii_digit() {
                return None;
            }
            value = value * 10 + (digit - b'0') as u16;
        }
        *slot = u8::try_from(value).ok()?;
    }
    parts.next().is_none().then_some(octets)
}
fn private4(ip: &[u8]) -> bool {
    matches!(
        ip,
        [0 | 10 | 127 | 224..=255, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 168, ..]
            | [192, 0, 0, _]
            | [100, 64..=127, ..]
            | [198, 18 | 19, ..]
    )
}

fn groups(text: &[u8], out: &mut [u8], trailing_quad: bool) -> Option<usize> {
    if text.is_empty() {
        return Some(0);
    }
    let mut n = 0;
    let mut parts = text.split(|&b| b == b':').peekable();
    while let Some(part) = parts.next() {
        if trailing_quad && parts.peek().is_none() && part.contains(&b'.') {
            out.get_mut(n..n + 4)?.copy_from_slice(&quad(part)?);
            return Some(n + 4);
        }
        if !(1..=4).contains(&part.len()) {
            return None;
        }
        let mut group = 0u16;
        for &digit in part {
            group = (group << 4) | (digit as char).to_digit(16)? as u16;
        }
        out.get_mut(n..n + 2)?.copy_from_slice(&group.to_be_bytes());
        n += 2;
    }
    Some(n)
}
fn ipv6(host: &[u8]) -> Option<[u8; 16]> {
    let mut bytes = [0; 16];
    if !host.contains(&b':') {
        return None;
    }
    if let Some(split) = host.windows(2).position(|p| p == b"::") {
        let n = groups(&host[..split], &mut bytes, false)?;
        let tail = groups(&host[split + 2..], &mut bytes[n..], true)?;
        bytes.copy_within(n..n + tail, 16 - tail);
        bytes[n..16 - tail].fill(0);
    } else if groups(host, &mut bytes, true)? != 16 {
        return None;
    }
    Some(bytes)
}
fn private6(ip: &[u8; 16]) -> bool {
    if ip[..10] == [0; 10] && ip[10..12] == [255, 255] {
        return private4(&ip[12..]);
    }
    if ip[..12] == [0; 12] {
        return true;
    }
    if ip[..4] == [0, 0x64, 0xff, 0x9b] {
        return private4(&ip[12..]);
    }
    if ip[..2] == [0x20, 0x02] {
        return private4(&ip[2..6]);
    }
    matches!(ip, [0xfc | 0xfd | 0xff, ..] | [0xfe, 0x80..=0xbf, ..])
}
fn classify(host: &[u8], colon: bool) -> u32 {
    if colon {
        return if ipv6(host).is_some_and(|ip| !private6(&ip)) {
            LITERAL
        } else {
            LITERAL | BLOCKED
        };
    }
    if host.is_empty() {
        return BLOCKED;
    }
    quad(host).map_or(0, |ip| LITERAL | if private4(&ip) { BLOCKED } else { 0 })
}

// The host removes a zone suffix only for the IPv6 path. Its colon flag
// preserves rejection of malformed addresses even when that suffix was long.
#[no_mangle]
pub extern "C" fn literal(colon: bool) -> u32 {
    super::INPUT.with(|cell| {
        let input = cell.borrow();
        let mut ascii = [0u8; 64];
        if input.len() > ascii.len() {
            return if colon { LITERAL | BLOCKED } else { 0 };
        }
        for (&unit, byte) in input.iter().zip(&mut ascii) {
            *byte = u8::try_from(unit).unwrap_or(255);
        }
        classify(&ascii[..input.len()], colon)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn classification() {
        for (label, expected) in [
            ("example.test", 0),
            ("", BLOCKED),
            ("127.0.0.1", 3),
            ("8.8.8.8", 1),
            ("::ffff:127.0.0.1", 3),
            ("64:ff9b::808:808", 1),
            ("::ffff:7f00:1", 3),
            ("2001:db8::1", 1),
            ("fe80::1", 3),
            ("2002:0a00:0001::1", 3),
            ("1:2:3:4:5:6:7:8:9", 3),
        ] {
            assert_eq!(
                classify(label.as_bytes(), label.contains(':')),
                expected,
                "{label}"
            );
        }
    }
    #[test]
    fn group_and_quad_boundaries() {
        assert_eq!(quad(b"010.001.002.003"), Some([10, 1, 2, 3]));
        assert_eq!(quad(b"256.0.0.0"), None);
        assert_eq!(ipv6(b"2001:::1"), None);
        assert_eq!(ipv6(b"::1:2:3:4:5:6:7:8:9"), None);
        assert_eq!(&ipv6(b"::ffff:192.0.2.1").unwrap()[12..], &[192, 0, 2, 1]);
    }
}
