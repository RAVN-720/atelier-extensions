//! Reuse the service decoder to unpack the approved, byte-identical reference
//! at build time. This keeps its base64 out of every idle daemon's JS heap.
mod limits;

fn main() {
    use std::io::Read;
    let mut data = String::new();
    std::io::stdin().read_to_string(&mut data).unwrap();
    let input: Vec<_> = data.trim_end().encode_utf16().collect();
    let mut out = vec![0; input.len() / 4 * 3];
    let n = limits::decode(&input, input.len(), true, &mut out).expect("invalid reference");
    let path = std::env::args_os().nth(1).expect("output path");
    std::fs::write(path, &out[..n]).unwrap();
}
