//! Source policy. Keep URL parsing, hostname canonicalization, DNS and socket
//! ownership in the host. Only normalized host suffixes reach this module.
const VENDORS: &str = concat!(
    "github.com,githubassets.com,gitlab.com,bitbucket.org,codeberg.org,",
    "sourceforge.net,sr.ht,dev.azure.com,visualstudio.com,",
    "atlassian.net,atlassian.com,jira.com,linear.app,notion.so,",
    "trello.com,asana.com,figma.com,vercel.com,netlify.com,render.com"
);
const MIME: &str = "image/png,image/x-icon,image/vnd.microsoft.icon,image/ico,image/icon,image/svg+xml,image/jpeg,image/webp,image/gif";
const PRIORITY: &str = "website,deploy,docs,design,tracker,other,repo";
fn list(which: u32) -> &'static str {
    match which {
        0 => VENDORS,
        1 => MIME,
        2 => PRIORITY,
        _ => "",
    }
}
#[no_mangle]
pub extern "C" fn catalog(which: u32) -> *const u8 {
    list(which).as_ptr()
}
#[no_mangle]
pub extern "C" fn catalog_size(which: u32) -> usize {
    list(which).len()
}
#[no_mangle]
pub extern "C" fn image_limit() -> usize {
    128 * 1024
}
#[no_mangle]
pub extern "C" fn redirect_limit() -> u32 {
    4
}

fn ends(host: &[u16], name: &str) -> bool {
    host.len() >= name.len()
        && host[host.len() - name.len()..]
            .iter()
            .copied()
            .eq(name.encode_utf16())
}
fn flags(host: &[u16]) -> u32 {
    let blocked = host.is_empty()
        || (host.len() == 9 && ends(host, "localhost"))
        || [".localhost", ".local", ".internal", ".arpa"]
            .iter()
            .any(|s| ends(host, s));
    let vendor = VENDORS.split(',').any(|name| {
        ends(host, name) && (host.len() == name.len() || host[host.len() - name.len() - 1] == 46)
    });
    (vendor as u32) | ((blocked as u32) << 1)
}
#[no_mangle]
pub extern "C" fn host_flags() -> u32 {
    super::INPUT.with_borrow(|host| flags(host))
}
// The best site wins by kind, then by persisted sort order. Equal ranks
// retain the first input. Unknown kinds are not eligible.
#[no_mangle]
pub extern "C" fn precedes(rank: i32, order: f64, previous: i32, previous_order: f64) -> bool {
    rank >= 0 && (previous < 0 || rank < previous || (rank == previous && order < previous_order))
}

#[test]
fn exact_and_subdomain() {
    let check = |s: &str| flags(&s.encode_utf16().collect::<Vec<_>>());
    for name in VENDORS.split(',') {
        assert!(name.len() < 64);
        assert_eq!(check(name), 1);
        assert_eq!(check(&format!("sub.{name}")), 1);
        assert_eq!(check(&format!("x{name}")), 0);
    }
    for name in [
        "",
        "localhost",
        "x.localhost",
        "a.local",
        "a.arpa",
        "home.arpa",
        "x.internal",
    ] {
        assert_eq!(check(name), 2);
    }
    assert_eq!(check("localhost.example"), 0);
    assert!(!precedes(-1, 0., 0, 1.));
    assert!(precedes(0, 9., 1, 3.));
    assert!(precedes(1, 1., 1, 3.));
    assert!(!precedes(1, 3., 1, 3.));
}

// No image, path or address enters the cache decision. A cache hit lives
// for seven days, a miss for one. Equality at a boundary is still fresh.
const DAY: f64 = 86_400_000.;
#[no_mangle]
pub extern "C" fn transfer_limit(which: usize) -> usize {
    [6_000, 512 * 1024, 30 * 60_000, 5000][which]
}
#[no_mangle]
pub extern "C" fn refresh(
    sprite: bool,
    pinned: bool,
    has_url: bool,
    source: bool,
    fetched: bool,
    vendor: bool,
    changed: bool,
    age: f64,
) -> bool {
    if sprite && !pinned {
        return has_url || source;
    }
    !fetched || vendor || changed || age > if has_url { 7. * DAY } else { DAY }
}

#[no_mangle]
pub extern "C" fn grow(total: usize, previous: usize, cap: usize) -> usize {
    cap.min(4096.max(total).max(previous.saturating_mul(2)))
}
#[test]
fn sweep_and_growth() {
    assert!(!refresh(
        true,
        false,
        false,
        false,
        false,
        true,
        true,
        99. * DAY
    ));
    assert!(refresh(true, false, false, true, false, false, false, 0.));
    assert!(refresh(true, true, false, false, false, false, false, 0.));
    for hit in [false, true] {
        let age = if hit { 7. * DAY } else { DAY };
        assert!(!refresh(false, false, hit, true, true, false, false, age));
        assert!(refresh(
            false,
            false,
            hit,
            true,
            true,
            false,
            false,
            age + 1.
        ));
        assert!(refresh(false, false, hit, true, true, true, false, 0.));
        assert!(refresh(false, false, hit, true, true, false, true, 0.));
    }
    assert_eq!(grow(200, 0, 128 * 1024), 4096);
    assert_eq!(grow(14000, 10000, 128 * 1024), 20000);
    assert_eq!(grow(501000, 300000, 512 * 1024), 512 * 1024);
}

// Response framing only. The host checks addresses, URLs, MIME and decoder
// acceptance independently for every hop. A page can keep its bounded prefix,
// while even a one-byte overflow invalidates an image.
#[no_mangle]
pub extern "C" fn body_end(page: bool, total: usize, chunk: f64) -> i32 {
    let cap = if page {
        transfer_limit(1)
    } else {
        image_limit()
    };
    if total > cap || !(chunk >= 0.) {
        return -1;
    }
    if chunk > (cap - total) as f64 {
        return if page { -(cap as i32) } else { -1 };
    }
    (total + chunk as usize) as i32
}

#[test]
fn only_pages_may_keep_a_truncated_prefix() {
    for page in [false, true] {
        let cap = if page {
            transfer_limit(1)
        } else {
            image_limit()
        };
        assert_eq!(body_end(page, 0, 0.), 0);
        assert_eq!(body_end(page, cap - 1, 1.), cap as i32);
        assert_eq!(body_end(page, cap, 0.), cap as i32);
        for n in [1., 4_294_967_296., f64::INFINITY] {
            assert_eq!(
                body_end(page, cap, n),
                if page { -(cap as i32) } else { -1 }
            );
        }
        assert_eq!(body_end(page, cap + 1, 1.), -1);
        assert_eq!(body_end(page, 0, f64::NAN), -1);
    }
}
