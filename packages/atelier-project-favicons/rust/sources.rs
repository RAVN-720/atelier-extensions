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
