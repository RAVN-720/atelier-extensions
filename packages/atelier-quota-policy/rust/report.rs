//! Render one alarm from a single forward-only cursor. User text stays on the
//! host, including non-BMP titles. Rust owns the queries, ordering and wording.
use super::{changes_since, hourly_peaks, queries::*, HOUR, WINDOW};

const TOP: f64 = 5.;
const SETTINGS: [&str; 2] = ["execution-settings.json", "quota-settings.json"];

struct Coverage {
    ratio: f64,
    pending: bool,
    unread: f64,
    met: bool,
}

// Host operations expose scalar fields on the current row only. A bookmark
// inserts the run count after streaming without a second scan or COUNT window.
trait Host {
    fn query(&mut self, sql: &'static str, args: &[f64]);
    fn advance(&mut self) -> bool;
    fn read(&self, key: &'static str) -> f64;
    fn setting(&self, name: &'static str) -> f64;
    fn text(&mut self, value: &'static str);
    fn field(&mut self, key: &'static str, fallback: &'static str);
    fn number(&mut self, n: f64, format: Format);
    fn bookmark(&mut self);
    fn count(&mut self, n: usize);
}

#[derive(Clone, Copy)]
#[repr(u32)]
enum Format {
    Raw,
    Fixed,
    Round,
    Ceil,
    Clock,
}
use Format::*;

fn ledger(out: &mut impl Host, c: Coverage) {
    if c.ratio.is_nan() {
        out.text("\nToken ledger: no readings in this window; token figures below are unavailable, not zero.");
        return;
    }
    out.text("\nToken ledger: ");
    out.number(c.ratio * 100., Round);
    out.text("% of session tokens attributed to Atelier work");
    let backlog = c.unread > 0.;
    if c.pending || backlog {
        out.text(" (");
        if c.pending {
            out.text("scan still catching up");
        }
        if backlog {
            if c.pending {
                out.text(", ");
            }
            out.number(c.unread / 1_000_000., Ceil);
            out.text(" MB unread");
        }
        out.text(")");
    }
    out.text(if c.pending || backlog || !c.met {
        "; figures below are partial."
    } else {
        "."
    });
}

fn tokens(out: &mut dyn Host) {
    let value = out.read("tokens");
    if value >= 1_000_000. {
        out.number(value / 1_000_000., Fixed);
        out.text("M");
    } else {
        out.number(value / 1_000., Round);
        out.text("k");
    }
}

fn concurrency(out: &mut impl Host, from: f64, to: f64) {
    out.query(EVENTS, &[to, to, from, from, to]);
    let mut peaks = [0; (WINDOW / HOUR) as usize];
    let mut entries = peaks.iter_mut();
    hourly_peaks(
        from,
        core::iter::from_fn(|| {
            out.advance()
                .then(|| (out.read("at"), out.read("delta") as i32))
        })
        .fuse(),
        |_, peak| *entries.next().unwrap() = peak,
    );
    out.text("\nConcurrent stage runs (peak per hour): ");
    for (i, peak) in peaks.into_iter().enumerate() {
        if i > 0 {
            out.text("; ");
        }
        out.number(from + i as f64 * HOUR, Clock);
        out.text(" ");
        out.number(peak.into(), Raw);
    }
}

fn open_runs(out: &mut impl Host, from: f64, to: f64) {
    out.query(OPEN, &[from, to, to, to, to]);
    out.text("\nOpen stage runs at alarm: ");
    out.bookmark();
    let mut runs = 0;
    while out.advance() {
        runs += 1;
        out.text("; \"");
        out.field("title", "");
        out.text("\" ");
        out.field("node", "-");
        out.text(" open since ");
        out.number(out.read("startedAt"), Clock);
        out.text(", ");
        tokens(out);
        out.text(" in window");
        if out.read("formPending") != 0. {
            out.text(", form pending");
        }
    }
    out.count(runs);
}

fn totals(out: &mut impl Host, from: f64, to: f64) {
    out.query(LANES, &[from, to]);
    out.text("\nTokens by lane: ");
    let mut first = true;
    while out.advance() {
        if !first {
            out.text("; ");
        }
        first = false;
        out.field("lane", "-");
        out.text(" ");
        tokens(out);
    }
    if first {
        out.text("none recorded");
    }
    out.query(AGENTS, &[from, to]);
    out.text("\nSub-agents per stage run: ");
    if out.advance() && out.read("runs") > 0. {
        let runs = out.read("runs");
        out.number(runs, Raw);
        out.text(" runs, average ");
        out.number(out.read("total") / runs, Fixed);
        out.text(", max ");
        out.number(out.read("peak"), Raw);
    } else {
        out.text("no stage runs recorded");
    }
}

fn list(
    out: &mut impl Host,
    label: &'static str,
    sql: &'static str,
    args: &[f64],
    row: impl Fn(&mut dyn Host),
) {
    out.query(sql, args);
    out.text(label);
    let mut empty = true;
    while out.advance() {
        empty = false;
        out.text("\n- ");
        row(out);
    }
    if empty {
        out.text("\n- none");
    }
}

fn render(out: &mut impl Host, to: f64, coverage: Coverage) {
    let from = to - WINDOW;
    let since = changes_since(to);
    out.text("Pace alarm ");
    out.field("providerId", "");
    out.text(" (account ");
    out.field("accountKey", "");
    out.text(") fired ");
    out.number(to, Clock);
    out.text(" Taipei. Window ");
    out.number(from, Clock);
    out.text("–");
    out.number(to, Clock);
    out.text(".");
    ledger(out, coverage);
    concurrency(out, from, to);
    open_runs(out, from, to);
    totals(out, from, to);
    list(
        out,
        "\nTop tasks by tokens:",
        TASKS,
        &[from, to, TOP],
        |out| {
            out.field("taskId", "");
            out.text(" \"");
            out.field("title", "");
            out.text("\" ");
            tokens(out);
            out.text(", rework rounds ");
            out.number(out.read("rework"), Raw);
        },
    );
    list(
        out,
        "\nTop stages by tokens:",
        STAGES,
        &[from, to, TOP],
        |out| {
            out.field("name", "");
            out.text(": ");
            tokens(out);
            out.text(" over ");
            out.number(out.read("runs"), Raw);
            out.text(" runs");
        },
    );
    list(
        out,
        "\nChange records, last 24h:",
        CHANGES,
        &[since, to],
        |out| {
            out.number(out.read("at"), Clock);
            out.text(" [");
            out.field("category", "null");
            out.text("] ");
            out.field("title", "null");
        },
    );
    out.text("\nSettings saved, last 24h:");
    let mut empty = true;
    for name in SETTINGS {
        let at = out.setting(name);
        if at > since && at <= to {
            empty = false;
            out.text("\n- ");
            out.text(name);
            out.text(" saved ");
            out.number(at, Clock);
        }
    }
    if empty {
        out.text("\n- none");
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;

    // Pointers below are borrowed until the synchronous call returns.
    #[link(wasm_import_module = "report")]
    extern "C" {
        fn query(sql: *const u8, len: usize, args: *const f64, count: usize);
        fn advance() -> bool;
        fn read(key: *const u8, len: usize) -> f64;
        fn setting(key: *const u8, len: usize) -> f64;
        fn text(value: *const u8, len: usize);
        fn field(key: *const u8, len: usize, fallback: *const u8, size: usize);
        fn number(value: f64, format: u32);
        fn bookmark();
        fn count(n: usize);
    }

    struct Snapshot;
    impl Host for Snapshot {
        fn query(&mut self, sql: &'static str, args: &[f64]) {
            unsafe { query(sql.as_ptr(), sql.len(), args.as_ptr(), args.len()) }
        }
        fn advance(&mut self) -> bool {
            unsafe { advance() }
        }
        fn read(&self, key: &'static str) -> f64 {
            unsafe { read(key.as_ptr(), key.len()) }
        }
        fn setting(&self, name: &'static str) -> f64 {
            unsafe { setting(name.as_ptr(), name.len()) }
        }
        fn text(&mut self, value: &'static str) {
            unsafe { text(value.as_ptr(), value.len()) }
        }
        fn field(&mut self, key: &'static str, fallback: &'static str) {
            unsafe { field(key.as_ptr(), key.len(), fallback.as_ptr(), fallback.len()) }
        }
        fn number(&mut self, n: f64, format: Format) {
            unsafe { number(n, format as u32) }
        }
        fn bookmark(&mut self) {
            unsafe { bookmark() }
        }
        fn count(&mut self, n: usize) {
            unsafe { count(n) }
        }
    }
    #[no_mangle]
    pub extern "C" fn report(to: f64, ratio: f64, pending: bool, unread: f64, met: bool) {
        render(
            &mut Snapshot,
            to,
            Coverage {
                ratio,
                pending,
                unread,
                met,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Mock {
        bytes: String,
        bookmark: usize,
        queries: Vec<(&'static str, Vec<f64>)>,
        rows: usize,
        has_open: bool,
    }
    impl Host for Mock {
        fn query(&mut self, sql: &'static str, args: &[f64]) {
            self.queries.push((sql, args.to_vec()));
            self.rows = if sql == OPEN && self.has_open { 2 } else { 0 };
        }
        fn advance(&mut self) -> bool {
            if self.rows == 0 {
                return false;
            }
            self.rows -= 1;
            true
        }
        fn read(&self, key: &'static str) -> f64 {
            match key {
                "tokens" if self.rows == 0 => 1_000_000.,
                "tokens" => 999_500.,
                "formPending" => self.rows as f64,
                "startedAt" => 3.,
                _ => panic!("unexpected key {key}"),
            }
        }
        fn setting(&self, name: &'static str) -> f64 {
            if name == SETTINGS[0] {
                changes_since(0.)
            } else {
                0.
            }
        }
        fn text(&mut self, value: &'static str) {
            self.bytes.push_str(value)
        }
        fn field(&mut self, _: &'static str, fallback: &'static str) {
            self.text(fallback)
        }
        fn number(&mut self, n: f64, format: Format) {
            self.bytes.push_str(&match format {
                Raw | Clock => n.to_string(),
                Fixed => format!("{n:.1}"),
                Round => n.round().to_string(),
                Ceil => n.ceil().to_string(),
            })
        }
        fn bookmark(&mut self) {
            self.bookmark = self.bytes.len()
        }
        fn count(&mut self, n: usize) {
            self.bytes.insert_str(self.bookmark, &n.to_string())
        }
    }
    #[test]
    fn one_pass_preserves_windows_and_empty_sections() {
        let mut h = Mock::default();
        render(
            &mut h,
            0.,
            Coverage {
                ratio: f64::NAN,
                pending: false,
                unread: 0.,
                met: false,
            },
        );
        assert_eq!(
            h.queries,
            vec![
                (EVENTS, vec![0., 0., -WINDOW, -WINDOW, 0.]),
                (OPEN, vec![-WINDOW, 0., 0., 0., 0.]),
                (LANES, vec![-WINDOW, 0.]),
                (AGENTS, vec![-WINDOW, 0.]),
                (TASKS, vec![-WINDOW, 0., 5.]),
                (STAGES, vec![-WINDOW, 0., 5.]),
                (CHANGES, vec![-24. * HOUR, 0.])
            ]
        );
        assert!(h.bytes.contains("unavailable, not zero."));
        assert!(h
            .bytes
            .contains("at alarm: 0\nTokens by lane: none recorded"));
        assert_eq!(h.bytes.matches("\n- none").count(), 3);
        assert!(h.bytes.ends_with("24h:\n- quota-settings.json saved 0"));
    }
    #[test]
    fn count_precedes_runs_and_partial_ledger_has_both_warnings() {
        let mut h = Mock {
            has_open: true,
            ..Default::default()
        };
        render(
            &mut h,
            0.,
            Coverage {
                ratio: 0.75,
                pending: true,
                unread: 1_000_001.,
                met: true,
            },
        );
        assert!(h.bytes.contains("75% of session tokens attributed to Atelier work (scan still catching up, 2 MB unread); figures below are partial."));
        assert!(h.bytes.contains("at alarm: 2; \"\" - open since 3, 1000k in window, form pending; \"\" - open since 3, 1.0M in window\n"));
    }
}
