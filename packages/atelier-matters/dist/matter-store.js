"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MATTER_CLOSE_KEY = exports.MATTER_COLUMNS = exports.MATTERS_OFF_FILE = void 0;
exports.matterTimestamp = matterTimestamp;
exports.appendMatterLog = appendMatterLog;
exports.lastMatterLogLine = lastMatterLogLine;
exports.matterMonitorPrompt = matterMonitorPrompt;
exports.createMatterStore = createMatterStore;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const rules_1 = require("./rules");
const matter_log_1 = require("./matter-log");
const settings_1 = require("./settings");
/**
 * Matter storage and projections used by the host scheduler and its chat rail.
 */
exports.MATTERS_OFF_FILE = 'matters-off';
const pad = (value) => String(value).padStart(2, '0');
/** `YYYY-MM-DD HH:mm` in the host's time zone, the heading every log.md entry uses. */
function matterTimestamp(at, timeZone = (0, settings_1.matterTimeZone)()) {
    const p = (0, settings_1.zonedParts)(at, timeZone);
    return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}
/** Append one dated entry (Atelier's own entries carry their kind's marker); a matter whose folder is gone keeps its DB state. */
function appendMatterLog(directory, at, lines, marker) {
    if (!directory)
        return;
    try {
        if (!(0, node_fs_1.statSync)(directory).isDirectory())
            return;
        (0, node_fs_1.appendFileSync)((0, node_path_1.join)(directory, 'log.md'), `\n## ${matterTimestamp(at)}${marker ? ` ${(0, matter_log_1.matterLogMarker)(marker)}` : ''}\n${lines.map(line => `- ${line}`).join('\n')}\n`);
    }
    catch (error) {
        console.warn('[matters] Could not append to log.md:', error instanceof Error ? error.message : error);
    }
}
/** The newest non-empty line of log.md, read from its last 8 KB. */
function lastMatterLogLine(directory) {
    if (!directory)
        return null;
    try {
        const text = (0, node_fs_1.readFileSync)((0, node_path_1.join)(directory, 'log.md'), 'utf8').slice(-8192);
        return text.split('\n').map(line => line.trim()).filter(Boolean).at(-1) ?? null;
    }
    catch {
        return null;
    }
}
/** The fixed monitor prompt; every firing reads the current text from code. */
function matterMonitorPrompt(project) {
    return `Matter monitor run: "${project.name}" (projectId \`${project.id}\`). This is a scheduled, unattended check; your working directory is the matter folder.
1. Read AGENTS.md (the matter, its identifiers, sources, done condition and notify rule) and the last entries of log.md.
2. Check every source, read-only. Sending a reply, submitting a form or paying needs the user's approval of that exact action first: ask instead of acting.
3. Append one entry to log.md in Traditional Chinese under a \`## YYYY-MM-DD HH:mm\` heading in ${(0, settings_1.matterTimeZone)()} time: what you checked, what you found, what changed, and the next check and why. Sanitized evidence goes under evidence/; never store secrets.
4. Notify only on a real change (approval, closure, deadline, amount change, reply received) or when the user must decide or act: call \`matter.notify\` {"projectId","title","message"} with a short title and what changed or what they must do. Otherwise stay quiet: a quiet run only writes the log.
5. When the done condition looks met, call \`matter.proposeClose\` {"projectId","reason"}. The user's answer resumes this session; if they pick 結案, call \`matter.close\` {"projectId","interactionId"}. Never close without their answer.
6. Always finish with \`matter.scheduleNext\` {"projectId","runAt","reason"} (runAt in epoch ms, clamped to 15 minutes … 7 days): 1–4 h right after an action that expects a reply or near a stated deadline, 12–24 h while waiting on a slow party, 3–7 days when the other side gave a far date; follow what you read (for example "within 15 days"). Without it Atelier re-arms the check at +24 h.
Call procedures with \`curl -s -X POST "$ATELIER_URL/call" -H 'content-type: application/json' -H 'x-atelier-agent-run: 1' -d '{"path":"<procedure>","input":{...}}'\` (add \`-H "Authorization: Bearer $ATELIER_TOKEN"\` when it is set).
Reply in one or two sentences of Traditional Chinese: what you checked and when the next check is.`;
}
/** Every matter read selects the same columns. */
exports.MATTER_COLUMNS = 'id, name, status, directory, description, closed_at AS closedAt, seen_at AS seenAt, created_at AS createdAt';
/** The close question's interaction key; its request key ends in `:matter-close`. */
exports.MATTER_CLOSE_KEY = 'matter-close';
function createMatterStore({ database, dataDir }) {
    /** Global off switch: while `<dataDir>/matters-off` exists no matter monitor runs. */
    const mattersOff = () => { try {
        return (0, node_fs_1.existsSync)((0, node_path_1.join)(dataDir(), exports.MATTERS_OFF_FILE));
    }
    catch {
        return false;
    } };
    /** The matter a schedule monitors, or null for every other schedule. */
    function matterForSchedule(projectId) {
        if (!projectId)
            return null;
        return database().prepare(`SELECT ${exports.MATTER_COLUMNS} FROM projects WHERE id = ? AND kind = 'matter'`).get(projectId) ?? null;
    }
    /**
     * What waits on the user per active matter. Unread is time-based: a notice or close
     * question newer than `projects.seen_at` (never opened: any). Closed matters
     * are left out. One query, no file reads.
     */
    function matterAttention(projectId) {
        const close = `SELECT i.created_at, i.status FROM agent_interactions i JOIN conversations c ON c.id = i.conversation_id
      WHERE c.project_id = p.id AND i.request_key LIKE '%:${exports.MATTER_CLOSE_KEY}'`;
        const rows = database().prepare(`SELECT p.id,
        EXISTS (SELECT 1 FROM (${close}) q WHERE q.status = 'pending') AS closeOpen,
        (EXISTS (SELECT 1 FROM matter_notices n WHERE n.project_id = p.id AND (p.seen_at IS NULL OR n.created_at > p.seen_at))
          OR EXISTS (SELECT 1 FROM (${close}) q WHERE p.seen_at IS NULL OR q.created_at > p.seen_at)) AS unread
      FROM projects p WHERE p.kind = 'matter' AND p.status = 'active' ${projectId ? 'AND p.id = ?' : ''}`)
            .all(...(projectId ? [projectId] : []));
        return new Map(rows.map(row => [row.id, { closeOpen: row.closeOpen === 1, unread: row.unread === 1 }]));
    }
    /**
     * Where an active matter's monitor points once a run is over. A run that chose
     * its next check (`matter.scheduleNext` writes `next_run_at` while the row is
     * claimed) keeps it; one that did not is re-armed at +24 h and says so in
     * log.md, so a matter never silently stops being watched. Every other schedule
     * keeps `armed`, the runner's own answer.
     */
    function matterRearm(current, armed, now) {
        if (current.enabled !== 1)
            return { nextRunAt: armed };
        const matter = matterForSchedule(current.projectId);
        if (!matter || matter.status !== 'active')
            return { nextRunAt: armed };
        if (current.nextRunAt != null)
            return { nextRunAt: Math.max(current.nextRunAt, now) };
        const nextRunAt = now + rules_1.MATTER_FALLBACK_DELAY_MS;
        appendMatterLog(matter.directory, now, [`Atelier：這次監看沒有排下次檢查，已自動排在 24 小時後（${matterTimestamp(nextRunAt)}）。`], 'fallback');
        return { nextRunAt, nextReason: 'fallback: the monitor run ended without matter.scheduleNext; re-armed at +24 h' };
    }
    /** Next check per active matter (null when none is armed), for the project list. One query, no file reads. */
    function matterNextChecks() {
        const rows = database().prepare(`SELECT p.id, (SELECT s.next_run_at FROM agent_schedules s WHERE s.project_id = p.id AND s.workflow_id IS NULL
        AND s.enabled = 1 ORDER BY s.created_at LIMIT 1) AS nextRunAt
      FROM projects p WHERE p.kind = 'matter' AND p.status = 'active'`).all();
        return new Map(rows.map(row => [row.id, row.nextRunAt]));
    }
    /** The notice a monitor turn (or the continuation it resumed from) recorded, as rail text. */
    function matterTurnNotice(turnId) {
        if (!turnId)
            return null;
        const row = database().prepare(`SELECT n.title, n.message FROM matter_notices n
      WHERE n.turn_id = ? OR n.turn_id = (SELECT continuation_of FROM chat_turns WHERE id = ?)
      ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1`).get(turnId, turnId);
        return row ? `${row.title}：${row.message}` : null;
    }
    /** A matter monitor turn that called no `matter.notify`: it settles without attention. */
    function quietMatterMonitorTurn(conversationId, turnId) {
        if (!turnId)
            return false;
        const monitor = database().prepare(`SELECT 1 FROM chat_turns t JOIN agent_schedules s ON s.id = t.schedule_id
      JOIN projects p ON p.id = s.project_id WHERE t.id = ? AND t.conversation_id = ? AND p.kind = 'matter'`).get(turnId, conversationId);
        return !!monitor && matterTurnNotice(turnId) === null;
    }
    return { matterForSchedule, matterMonitorPrompt, matterRearm, mattersOff, matterNextChecks, matterAttention, matterTurnNotice, quietMatterMonitorTurn };
}
