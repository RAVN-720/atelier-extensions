//! In-place Base64 decoding for wrapped image uploads and canvas attachments.
//! Bits 31..16 hold the byte count, bit 15 marks padding, and the remaining
//! bits carry the number and value of leftover bits across scratch blocks.
const INVALID: u8 = 255;
const TABLE: [u8; 256] = {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut table = [INVALID; 256];
    let mut n = 0;
    while n < 64 {
        table[alphabet[n] as usize] = n as u8;
        n += 1;
    }
    table[b'-' as usize] = 62;
    table[b'_' as usize] = 63;
    table
};

pub fn sextet(byte: u8) -> Option<u8> {
    let n = TABLE[byte as usize];
    (n != INVALID).then_some(n)
}

// At most one output byte per input byte, including after a partial quartet,
// so output can overwrite consumed input. Carry only the unconsumed bits.
pub fn decode(buf: &mut [u8], carry: u32) -> u32 {
    let mut bits = (carry >> 8) & 7;
    let mut value = carry & 0xff;
    let mut written = 0;
    let mut start = 0;
    if bits == 0 {
        // Common case: the host supplies full quartets with no wrapping.
        while start + 4 <= buf.len() {
            let a = TABLE[buf[start] as usize];
            let b = TABLE[buf[start + 1] as usize];
            let c = TABLE[buf[start + 2] as usize];
            let d = TABLE[buf[start + 3] as usize];
            if a | b | c | d == INVALID {
                break;
            }
            buf[written] = (a << 2) | (b >> 4);
            buf[written + 1] = (b << 4) | (c >> 2);
            buf[written + 2] = (c << 6) | d;
            written += 3;
            start += 4;
        }
    }
    for i in start..buf.len() {
        if buf[i] == b'=' {
            return ((written as u32) << 16) | 0x8000;
        }
        if let Some(n) = sextet(buf[i]) {
            value = (value << 6) | u32::from(n);
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                buf[written] = (value >> bits) as u8;
                written += 1;
                value &= (1 << bits) - 1;
            }
        }
    }
    ((written as u32) << 16) | (bits << 8) | value
}

#[test]
fn partial_quartets_cross_every_chunk_boundary() {
    for size in 1..=13 {
        let mut data = *b"Y WJj\nZGVmZw==";
        let mut carry = 0;
        let mut output = [0; 7];
        let mut pos = 0;
        for chunk in data.chunks_mut(size) {
            let result = decode(chunk, carry);
            let n = (result >> 16) as usize;
            output[pos..pos + n].copy_from_slice(&chunk[..n]);
            pos += n;
            if result & 0x8000 != 0 {
                break;
            }
            carry = result & 0xffff;
        }
        assert_eq!(&output, b"abcdefg");
    }
}
