//! Store read vocabulary and monitor scheduling. Database handles and human
//! text stay in the host. Read plans contain only static SQL and policy text.
macro_rules! columns { () => { r#"id, name, status, directory, description, closed_at AS closedAt, seen_at AS seenAt, created_at AS createdAt"# }; }
macro_rules! attention_columns { () => { r#"
  p.status = 'active' AND EXISTS (SELECT 1 FROM (SELECT i.created_at, i.status FROM agent_interactions i JOIN conversations c ON c.id = i.conversation_id
  WHERE c.project_id = p.id AND i.request_key LIKE '%:matter-close') q WHERE q.status = 'pending') AS closeOpen,
  p.status = 'active' AND EXISTS (SELECT 1 FROM matter_notices n WHERE n.project_id = p.id
    AND (p.seen_at IS NULL OR n.created_at > p.seen_at)) AS noticeUnread,
  p.status = 'active' AND EXISTS (SELECT 1 FROM (SELECT i.created_at, i.status FROM agent_interactions i JOIN conversations c ON c.id = i.conversation_id
  WHERE c.project_id = p.id AND i.request_key LIKE '%:matter-close') q WHERE p.seen_at IS NULL OR q.created_at > p.seen_at) AS questionUnread"# }; }
macro_rules! summary { () => { concat!(r#"SELECT p.id AS projectId, p.name AS title, p.directory, p.status,
    p.closed_at AS closedAt, p.created_at AS createdAt, s.id AS scheduleId, s.enabled,
    s.last_conversation_id AS conversationId, s.next_run_at AS nextCheckAt, s.next_reason AS nextReason,
    "#, attention_columns!(), r#"
    FROM projects p LEFT JOIN agent_schedules s ON s.id = (
      SELECT id FROM agent_schedules WHERE project_id = p.id AND workflow_id IS NULL ORDER BY created_at LIMIT 1
    ) WHERE p.kind = 'matter'"#) }; }
const TEXT: &[&str] = &[
    columns!(),
    attention_columns!(),
    concat!(
        r#"SELECT "#,
        columns!(),
        r#" FROM projects WHERE id = ? AND kind = 'matter'"#
    ),
    concat!(
        r#"SELECT p.id, "#,
        attention_columns!(),
        r#"
      FROM projects p WHERE p.kind = 'matter' AND p.status = 'active' "#
    ),
    r#"SELECT p.id, (SELECT s.next_run_at FROM agent_schedules s WHERE s.project_id = p.id AND s.workflow_id IS NULL
        AND s.enabled = 1 ORDER BY s.created_at LIMIT 1) AS nextRunAt
      FROM projects p WHERE p.kind = 'matter' AND p.status = 'active'"#,
    r#"SELECT n.title, n.message FROM matter_notices n
      WHERE n.turn_id = ? OR n.turn_id = (SELECT continuation_of FROM chat_turns WHERE id = ?)
      ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1"#,
    r#"SELECT 1 FROM chat_turns t JOIN agent_schedules s ON s.id = t.schedule_id
      JOIN projects p ON p.id = s.project_id WHERE t.id = ? AND t.conversation_id = ? AND p.kind = 'matter'"#,
    r#"A scheduled, unattended check for "{}" (projectId `{}`) in the matter folder.
Read {} (Monitor policy) for call fields and timing.
1. Read AGENTS.md and recent log.md entries.
2. Check every source read-only. Ask approval for the exact reply, form submission or payment before acting.
3. Append a Traditional Chinese log.md entry: `## YYYY-MM-DD HH:mm` ({}). Record checks, findings, changes, next check and why. Save sanitized evidence in evidence/; never store secrets.
4. Call `matter.notify` only for a real change or a needed user decision/action. Otherwise stay quiet and only log.
5. If the done condition looks met, call `matter.proposeClose`. The answer resumes this session. Call `matter.close` only after the user chooses 結案.
6. Always finish with `matter.scheduleNext`. Omission re-arms at +24 h.
Call with `curl -s -X POST "$ATELIER_URL/call" -H 'content-type: application/json' -H 'x-atelier-agent-run: 1' -d '{"path":"<procedure>","input":{...}}'`. Add `-H "Authorization: Bearer $ATELIER_TOKEN"` when set.
Reply in 1–2 Traditional Chinese sentences: what you checked and when the next check is."#,
    r#"fallback: the monitor run ended without matter.scheduleNext; re-armed at +24 h"#,
    r#"matter-close"#,
    r#"matters-off"#,
    r#"CREATE TABLE IF NOT EXISTS matter_notices (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    title TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_matter_notices_turn ON matter_notices(turn_id, created_at)"#,
    concat!(summary!(), " AND p.id = ?"),
    concat!(summary!(), "  ORDER BY p.created_at DESC"),
    concat!(summary!(), " AND p.status = ? ORDER BY p.created_at DESC"),
    r##"# Matter: {}

  Atelier matter `{}`: a temporary project its monitor checks on its own schedule until the user confirms it is done (docs/matters.md in the Atelier repo).

  ## What this is
  {}

  ## Identifiers
  {}

  ## Sources to check
  {}

  ## Done condition
  {}

  ## Rules
  - Read-only. Sending a reply, submitting a form or paying needs the user's approval of that exact action first.
  - Notify the user only on a real change (approval, closure, deadline, amount change, reply received) or when they must decide or act; a quiet run only appends to log.md.
  - Records: log.md (dated entries in {}, newest last) and evidence/ (sanitized screenshots and exports). Secrets never go in this folder.
  "##,
];
#[no_mangle]
pub extern "C" fn text_ptr(index: usize) -> *const u8 {
    TEXT[index].as_ptr()
}
#[no_mangle]
pub extern "C" fn text_len(index: usize) -> usize {
    TEXT[index].len()
}

#[no_mangle]
pub extern "C" fn attention(open: bool, notice: bool, question: bool) -> u32 {
    (open as u32) | (((notice || question) as u32) << 1)
}
#[no_mangle]
pub extern "C" fn schedule(enabled: bool, active: bool, chosen: bool) -> u32 {
    if !enabled {
        0
    } else if !active {
        1
    } else if chosen {
        2
    } else {
        3
    }
}

#[no_mangle]
pub extern "C" fn next_check(chosen: bool, proposed: f64, now: f64) -> f64 {
    if !chosen {
        return now + super::FALLBACK;
    }
    if now.is_nan() || proposed.is_nan() {
        return f64::NAN;
    }
    proposed.max(now)
}

fn resolve(wall: f64, mut local: impl FnMut(f64) -> f64) -> f64 {
    let mut correct = |t: f64| wall - (local(t) - (t / 1000.).floor() * 1000.);
    let first = correct(wall);
    // A repeated wall time resolves to the earlier instant.
    let second = correct(first);
    first.min(second)
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn local_time(at: f64) -> f64;
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn instant(wall: f64) -> f64 {
    resolve(wall, |at| unsafe { local_time(at) })
}

#[test]
fn policy_cases() {
    assert_eq!(attention(true, false, false), 1);
    assert_eq!(attention(false, true, false), 2);
    assert_eq!(attention(true, false, true), 3);
    assert_eq!(schedule(false, true, true), 0);
    assert_eq!(schedule(true, false, true), 1);
    assert_eq!(schedule(true, true, true), 2);
    assert_eq!(schedule(true, true, false), 3);
    assert_eq!(next_check(true, 11., 20.), 20.);
    assert_eq!(next_check(false, 0., 1.), 86400001.);
    assert!(next_check(true, f64::NAN, 1.).is_nan());
    assert_eq!(resolve(-1000., |t| t + 3600000.), -3601000.);
    assert_eq!(
        resolve(7200000., |t| t + if t >= 3600000. {
            7200000.
        } else {
            3600000.
        }),
        0.
    );
}
