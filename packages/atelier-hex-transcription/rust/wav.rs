//! Signed 16-bit little-endian, mono, 24 kHz PCM for the local helper.
//! Only the sample length enters Wasm. A Blob snapshots the header and PCM.
use std::cell::Cell;

const RATE: u32 = 24_000;
const FRAME: u16 = 2;
const BYTES_PER_SECOND: u32 = RATE * FRAME as u32;
const MAX: u32 = 60 * BYTES_PER_SECOND;

fn header(bytes: f64) -> Option<[u8; 44]> {
    let size = bytes as u32;
    if bytes != size as f64 || size == 0 || size > MAX || size % FRAME as u32 != 0 {
        return None;
    }
    let bytes = size;
    let mut out = [0; 44];
    out[..4].copy_from_slice(b"RIFF");
    out[4..8].copy_from_slice(&(bytes + 36).to_le_bytes());
    out[8..16].copy_from_slice(b"WAVEfmt ");
    out[16..20].copy_from_slice(&16u32.to_le_bytes());
    out[20..22].copy_from_slice(&1u16.to_le_bytes());
    out[22..24].copy_from_slice(&1u16.to_le_bytes());
    out[24..28].copy_from_slice(&RATE.to_le_bytes());
    out[28..32].copy_from_slice(&BYTES_PER_SECOND.to_le_bytes());
    out[32..34].copy_from_slice(&FRAME.to_le_bytes());
    out[34..36].copy_from_slice(&(8 * FRAME).to_le_bytes());
    out[36..40].copy_from_slice(b"data");
    out[40..44].copy_from_slice(&bytes.to_le_bytes());
    Some(out)
}

thread_local! {
    static HEADER: Cell<[u8; 44]> = const { Cell::new([0; 44]) };
}

#[no_mangle]
pub extern "C" fn wav_header(bytes: f64) -> *const u8 {
    let Some(value) = header(bytes) else {
        return std::ptr::null();
    };
    HEADER.with(|slot| {
        slot.set(value);
        slot.as_ptr().cast()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_frames_before_size_conversion() {
        for bytes in [-2., 0., 1., 3., 2.5, 2_880_002., 4_294_967_298., f64::NAN] {
            assert!(wav_header(bytes).is_null());
        }
    }
    #[test]
    fn one_frame_and_one_minute_match_wire_lengths() {
        for size in [2u32, 2_880_000] {
            let bytes = header(size as f64).unwrap();
            assert_eq!(&bytes[4..8], &(36 + size).to_le_bytes());
            assert_eq!(&bytes[40..], &size.to_le_bytes());
            assert_eq!(&bytes[28..32], &48_000u32.to_le_bytes());
            assert_eq!(&bytes[32..36], &[2, 0, 16, 0]);
        }
    }
}

// Response chunks stay in a bounded per-request host buffer. Every byte,
// including framing and trailing data after a ready event, counts.
const MAX_REPLY: usize = 64 * 1024;
#[no_mangle]
pub extern "C" fn response_limit() -> usize {
    MAX_REPLY
}
#[no_mangle]
pub extern "C" fn response_step(events: bool, done: bool, used: f64, chunk: f64) -> u32 {
    if done {
        return if events { 0 } else { 1 };
    }
    if !(used >= 0. && chunk >= 0. && used + chunk <= MAX_REPLY as f64) {
        return 0;
    }
    if events {
        3
    } else {
        2
    }
}
#[test]
fn bounded_replies_and_explicit_stream_completion() {
    assert_eq!(response_step(false, false, 65535., 1.), 2);
    assert_eq!(response_step(true, false, 65536., 0.), 3);
    assert_eq!(response_step(false, true, 65536., 0.), 1);
    assert_eq!(response_step(true, true, 22., 0.), 0);
    for size in [65537., 4294967297., -1., f64::NAN] {
        assert_eq!(response_step(true, false, 0., size), 0);
        assert_eq!(response_step(false, false, 0., size), 0);
    }
}

// Grow geometrically for fragmented helper replies. The total framing
// budget is checked separately by response_step before any allocation.
#[no_mangle]
pub extern "C" fn response_capacity(size: usize) -> usize {
    size.clamp(256, MAX_REPLY).next_power_of_two()
}

#[no_mangle]
pub extern "C" fn transcript_valid(units: usize, trimmed_units: usize) -> bool {
    trimmed_units > 0 && trimmed_units <= units && units <= 20_000
}

#[test]
fn bounds_response_buffers_and_transcripts() {
    assert_eq!(response_capacity(0), 256);
    assert_eq!(response_capacity(256), 256);
    assert_eq!(response_capacity(257), 512);
    assert_eq!(response_capacity(65535), MAX_REPLY);
    assert!(transcript_valid(20000, 1));
    assert!(!transcript_valid(20001, 1));
    assert!(!transcript_valid(2, 0));
}
