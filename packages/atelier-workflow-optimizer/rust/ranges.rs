//! Prompt coordinates are UTF-16 offsets. Equal boundaries in the same locale
//! merely touch. Different locales compare inclusive sentence ranges instead.
#[no_mangle]
pub extern "C" fn overlap(
    same: bool,
    a: f64,
    x: f64,
    b: f64,
    y: f64,
    c: f64,
    u: f64,
    d: f64,
    v: f64,
) -> bool {
    if same {
        (a, x) < (d, v) && (c, u) < (b, y)
    } else {
        a <= d && c <= b
    }
}

const WINDOW: usize = 2048;
fn scan(
    mut a: usize,
    mut b: usize,
    limit: usize,
    back: bool,
    mut read: impl FnMut(usize, usize, usize, &mut [u16]),
) -> usize {
    let mut buf = [0u16; 2 * WINDOW];
    let mut seen = 0;
    while seen < limit {
        let n = (limit - seen).min(WINDOW);
        if back {
            a -= n;
            b -= n;
        }
        read(a, b, n, &mut buf[..2 * n]);
        let mismatch = (0..n).find(|&i| {
            let at = if back { n - 1 - i } else { i };
            buf[at] != buf[at + n]
        });
        buf[..2 * n].fill(0);
        if let Some(i) = mismatch {
            return seen + i;
        }
        seen += n;
        if !back {
            a += n;
            b += n;
        }
    }
    seen
}

pub fn shared(a: usize, b: usize, limit: usize, back: bool) -> usize {
    scan(a, b, limit, back, |i, j, n, buf| {
        #[cfg(target_arch = "wasm32")]
        {
            #[link(wasm_import_module = "env")]
            extern "C" {
                fn copy_pair(a: usize, b: usize, n: usize, ptr: *mut u16);
            }
            // The import fills exactly two adjacent n-unit slices before returning.
            unsafe { copy_pair(i, j, n, buf.as_mut_ptr()) }
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = (i, j, n, buf);
            unreachable!()
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scan_both_directions() {
        for cut in [0, 1, WINDOW - 1, WINDOW, WINDOW + 1, 3 * WINDOW - 1] {
            let len = 3 * WINDOW;
            let mut right = vec![0u16; len];
            right[cut] = 1;
            let read = |_: usize, j: usize, n: usize, buf: &mut [u16]| {
                buf[n..].copy_from_slice(&right[j..j + n])
            };
            assert_eq!(scan(0, 0, len, false, read), cut);
            assert_eq!(scan(len, len, len, true, read), len - cut - 1);
        }
    }
    #[test]
    fn touching_ranges_require_distinct_locales() {
        assert!(!overlap(true, 1., 0., 1., 3., 1., 3., 1., 5.));
        assert!(overlap(false, 1., 0., 1., 3., 1., 3., 1., 5.));
    }
}
