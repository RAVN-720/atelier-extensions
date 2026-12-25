"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ATTENTION_COLUMNS = exports.MATTER_CLOSE_KEY = exports.MATTER_COLUMNS = exports.MATTERS_OFF_FILE = void 0;
exports.matterTimestamp = matterTimestamp;
exports.appendMatterLog = appendMatterLog;
exports.lastMatterLogLine = lastMatterLogLine;
exports.matterMonitorPrompt = matterMonitorPrompt;
exports.createMatterStore = createMatterStore;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const { MATTER_FALLBACK_DELAY_MS, lastLine } = require('../dist/rules.js');
const { matterLogMarker } = require('../dist/matter-log.js');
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
        (0, node_fs_1.appendFileSync)((0, node_path_1.join)(directory, 'log.md'), `\n## ${matterTimestamp(at)}${marker ? ` ${matterLogMarker(marker)}` : ''}\n${lines.map(line => `- ${line}`).join('\n')}\n`);
    }
    catch (error) {
        console.warn('[matters] Could not append to log.md:', error instanceof Error ? error.message : error);
    }
}
/** Preserve the last 8,192 UTF-16 units without loading an entire log.
 * UTF-8 needs at most three bytes per unit, plus a split character at the edge. */
function lastMatterLogLine(directory) {
    if (!directory)
        return null;
    try {
        const fd = (0, node_fs_1.openSync)((0, node_path_1.join)(directory, 'log.md'), 'r');
        try {
            const { size } = (0, node_fs_1.fstatSync)(fd);
            const bytes = Buffer.allocUnsafe(Math.min(size, 8192 * 3 + 4));
            const offset = size - bytes.length;
            let filled = 0;
            while (filled < bytes.length) {
                const count = (0, node_fs_1.readSync)(fd, bytes, filled, bytes.length - filled, offset + filled);
                if (!count)
                    break;
                filled += count;
            }
            return lastLine(bytes.toString('utf8', 0, filled));
        }
        finally {
            (0, node_fs_1.closeSync)(fd);
        }
    }
    catch {
        return null;
    }
}
/** The fixed monitor prompt; every firing reads the current text from code. */
function matterMonitorPrompt(project) {
    return `A scheduled, unattended check for "${project.name}" (projectId \`${project.id}\`) in the matter folder.
Read ${(0, node_path_1.join)(__dirname, '../README.md')} (Monitor policy) for call fields and timing.
1. Read AGENTS.md and recent log.md entries.
2. Check every source read-only. Ask approval for the exact reply, form submission or payment before acting.
3. Append a Traditional Chinese log.md entry: \`## YYYY-MM-DD HH:mm\` (${(0, settings_1.matterTimeZone)()}). Record checks, findings, changes, next check and why. Save sanitized evidence in evidence/; never store secrets.
4. Call \`matter.notify\` only for a real change or a needed user decision/action. Otherwise stay quiet and only log.
5. If the done condition looks met, call \`matter.proposeClose\`. The answer resumes this session. Call \`matter.close\` only after the user chooses 結案.
6. Always finish with \`matter.scheduleNext\`. Omission re-arms at +24 h.
Call with \`curl -s -X POST "$ATELIER_URL/call" -H 'content-type: application/json' -H 'x-atelier-agent-run: 1' -d '{"path":"<procedure>","input":{...}}'\`. Add \`-H "Authorization: Bearer $ATELIER_TOKEN"\` when set.
Reply in 1–2 Traditional Chinese sentences: what you checked and when the next check is.`;
}
/** Full details for a standalone matter read. */
exports.MATTER_COLUMNS = 'id, name, status, directory, description, closed_at AS closedAt, seen_at AS seenAt, created_at AS createdAt';
/** The close question's interaction key; its request key ends in `:matter-close`. */
exports.MATTER_CLOSE_KEY = 'matter-close';
const close = `SELECT i.created_at, i.status FROM agent_interactions i JOIN conversations c ON c.id = i.conversation_id
  WHERE c.project_id = p.id AND i.request_key LIKE '%:${exports.MATTER_CLOSE_KEY}'`;
exports.ATTENTION_COLUMNS = `
  p.status = 'active' AND EXISTS (SELECT 1 FROM (${close}) q WHERE q.status = 'pending') AS closeOpen,
  p.status = 'active' AND EXISTS (SELECT 1 FROM matter_notices n WHERE n.project_id = p.id
    AND (p.seen_at IS NULL OR n.created_at > p.seen_at)) AS noticeUnread,
  p.status = 'active' AND EXISTS (SELECT 1 FROM (${close}) q WHERE p.seen_at IS NULL OR q.created_at > p.seen_at) AS questionUnread`;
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
        const rows = database().prepare(`SELECT p.id, ${exports.ATTENTION_COLUMNS}
      FROM projects p WHERE p.kind = 'matter' AND p.status = 'active' ${projectId ? 'AND p.id = ?' : ''}`)
            .all(...(projectId ? [projectId] : []));
        const states = new Map();
        for (const row of rows)
            states.set(row.id, { closeOpen: row.closeOpen === 1, unread: row.noticeUnread === 1 || row.questionUnread === 1 });
        return states;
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
        const nextRunAt = now + MATTER_FALLBACK_DELAY_MS;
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
