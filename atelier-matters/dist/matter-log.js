"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.matterLogMarker = void 0;
exports.parseMatterLog = parseMatterLog;
exports.buildMatterTimeline = buildMatterTimeline;
exports.parseMatterAgents = parseMatterAgents;
const settings_1 = require("./settings");
const MARKERS = ['start', 'fallback', 'close-asked', 'closed', 'reopened'];
const matterLogMarker = (kind) => `<!-- matter:${kind} -->`;
exports.matterLogMarker = matterLogMarker;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Entries written before markers existed, recognized by the fixed text Atelier wrote. A close
 * confirmation names 使用者, or the profile's `userName` that older entries used instead.
 */
function legacyMarkers(userName) {
    const who = userName ? `(?:使用者|${escapeRegExp(userName)})` : '使用者';
    return [
        [/^Atelier：這次監看沒有排下次檢查/, 'fallback'],
        [new RegExp(`^${who}\\s*確認結案`), 'closed'],
        [/^重新追蹤：/, 'reopened']
    ];
}
const HEADING = /^##\s+(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\b(.*)$/;
/** `log.md` → its dated entries in file order (oldest first). Text before the first heading is ignored. */
function parseMatterLog(text, options = {}) {
    const timeZone = options.timeZone ?? (0, settings_1.matterTimeZone)();
    const legacy = legacyMarkers(options.userName === undefined ? (0, settings_1.matterUserName)() : options.userName);
    const entries = [];
    let current = null;
    for (const raw of text.split(/\r?\n/)) {
        const heading = HEADING.exec(raw.trim());
        if (heading) {
            const [, year, month, day, hour, minute, rest] = heading;
            const at = (0, settings_1.zonedInstant)(+year, +month, +day, +hour, +minute, timeZone);
            const marker = MARKERS.find(kind => rest.includes((0, exports.matterLogMarker)(kind))) ?? null;
            current = { at, marker, lines: [] };
            entries.push(current);
            continue;
        }
        if (!current)
            continue;
        if (/^#{1,2}\s/.test(raw.trim())) {
            current = null;
            continue;
        }
        const line = raw.trim().replace(/^[-*+]\s+/, '').trim();
        if (line)
            current.lines.push(line);
    }
    for (const entry of entries)
        entry.marker ??= legacy.find(([pattern]) => pattern.test(entry.lines[0] ?? ''))?.[1] ?? null;
    return entries;
}
const { createTimelineIndex } = require('../dist/rules.js');
/**
 * The matter's timeline, newest first. Kinds: Atelier's markers, else the first
 * entry is `start`, else `check`; a check matched to a `matter_notices` row is
 * `notified`. Notices and close questions without a log entry still appear.
 * A notified or close-asked entry is `unread` while the matter is active and
 * the user has not opened it since (`seenAt`).
 */
function buildMatterTimeline(log, input) {
    const entries = log.map((entry, index) => {
        const kind = entry.marker ?? (index === 0 ? 'start' : 'check');
        return { at: entry.at, kind, lines: entry.lines, order: index };
    });
    const matches = input.notices.length || input.closeQuestions.length ? createTimelineIndex() : null;
    if (matches)
        for (const entry of entries) {
            if (input.notices.length && entry.kind === 'check')
                matches.add(false, entry.at, entry.order);
            if (input.closeQuestions.length && entry.kind === 'close-asked')
                matches.add(true, entry.at, entry.order);
        }
    for (const notice of [...input.notices].sort((a, b) => a.at - b.at)) {
        const index = matches.claim(false, notice.at);
        const value = { title: notice.title, message: notice.message };
        if (index < 0)
            entries.push({ at: notice.at, kind: 'notified', lines: [notice.message], notice: value, order: entries.length, event: notice.at });
        else
            Object.assign(entries[index], { kind: 'notified', notice: value, event: notice.at });
    }
    for (const question of [...input.closeQuestions].sort((a, b) => a.at - b.at)) {
        const index = matches.claim(true, question.at);
        if (index < 0) {
            // An unmatched question creates a new row that a later question can claim.
            matches.add(true, question.at, entries.length);
            entries.push({ at: question.at, kind: 'close-asked', lines: question.reason ? [question.reason] : [], order: entries.length, event: question.at });
        }
        else
            entries[index].event = question.at;
    }
    return entries
        .sort((a, b) => b.at - a.at || b.order - a.order)
        .map(({ order: _order, event, ...entry }) => {
        const needsUser = entry.kind === 'notified' || entry.kind === 'close-asked';
        const unread = needsUser && input.active && (input.seenAt === null || (event ?? entry.at) > input.seenAt);
        return unread ? { ...entry, unread: true } : entry;
    });
}
/** The facts `matter.create` wrote into the generated AGENTS.md; a missing section reads as empty. */
function parseMatterAgents(text) {
    const sections = new Map();
    let current = null;
    for (const raw of text.split(/\r?\n/)) {
        const heading = /^##\s+(.+?)\s*$/.exec(raw);
        if (heading) {
            current = [];
            sections.set(heading[1].toLowerCase(), current);
            continue;
        }
        if (/^#\s/.test(raw)) {
            current = null;
            continue;
        }
        current?.push(raw);
    }
    const block = (name) => (sections.get(name) ?? []).join('\n').trim();
    const identifiers = {};
    for (const raw of sections.get('identifiers') ?? []) {
        const item = /^\s*[-*]\s+(.+)$/.exec(raw)?.[1];
        if (!item)
            continue;
        const colon = item.indexOf(': ');
        if (colon <= 0)
            continue;
        identifiers[item.slice(0, colon).trim()] = item.slice(colon + 2).trim();
    }
    return { summary: block('what this is'), doneCondition: block('done condition'), identifiers };
}
