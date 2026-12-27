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

// No response contents enter this shared module. Count complete transport
// chunks, including bytes after a terminal event. The host compacts only
// completed lines and never resets the cumulative byte budget.
const JSON: u32 = 0;
const EVENTS: u32 = 1;
const READY: u32 = 2;
#[no_mangle]
pub extern "C" fn response_limit(mode: u32) -> usize {
    match mode {
        READY => 8192,
        JSON | EVENTS => 65536,
        _ => 0,
    }
}

#[no_mangle]
pub extern "C" fn response_step(
    mode: u32,
    done: bool,
    used: f64,
    pending: f64,
    chunk: f64,
) -> usize {
    let limit = response_limit(mode);
    if limit == 0
        || !(pending >= 0. && pending <= used && chunk >= 0. && used + chunk <= limit as f64)
        || (mode != EVENTS && pending != used)
    {
        return 0;
    }
    // A complete JSON body ends at EOF. The ready handshake and the
    // preparation stream require explicit terminal lines.
    if done {
        return (mode == JSON) as usize;
    }
    // Only event streams discard completed lines. Size the backing store
    // for the pending prefix plus this chunk, not cumulative traffic.
    ((pending + chunk) as usize).max(256).next_power_of_two()
}

#[test]
fn bounded_replies_and_explicit_stream_completion() {
    for mode in [JSON, EVENTS, READY] {
        let limit = response_limit(mode) as f64;
        assert_eq!(
            response_step(mode, false, limit - 1., limit - 1., 1.),
            limit as usize
        );
        assert_eq!(response_step(mode, false, limit, limit, 0.), limit as usize);
        assert_eq!(response_step(mode, false, limit, limit, 1.), 0);
        assert_eq!(
            response_step(mode, true, limit, limit, 0.),
            (mode == JSON) as usize
        );
        for size in [limit + 1., 4294967297., -1., f64::NAN] {
            assert_eq!(response_step(mode, false, 0., 0., size), 0);
        }
    }
    assert_eq!(response_step(3, false, 0., 0., 0.), 0);
}

#[no_mangle]
pub extern "C" fn transcript_valid(units: usize, trimmed_units: usize) -> bool {
    trimmed_units > 0 && trimmed_units <= units && units <= 20_000
}

#[test]
fn bounds_response_buffers_and_transcripts() {
    assert_eq!(response_step(EVENTS, false, 65535., 0., 1.), 256);
    assert_eq!(response_step(EVENTS, false, 65535., 256., 1.), 512);
    assert_eq!(response_step(EVENTS, false, 65535., 0., 2.), 0);
    assert_eq!(response_step(READY, false, 100., 0., 1.), 0);
    assert_eq!(response_step(JSON, false, 100., 0., 1.), 0);
    assert_eq!(response_step(EVENTS, false, 100., 101., 1.), 0);
    assert!(transcript_valid(20000, 1));
    assert!(!transcript_valid(20001, 1));
    assert!(!transcript_valid(2, 0));
}
