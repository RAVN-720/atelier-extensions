"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.timeZone = exports.DAY_MS = void 0;
exports.setTimeZone = setTimeZone;
exports.isTimeboxDate = isTimeboxDate;
exports.localDate = localDate;
exports.minuteOfDay = minuteOfDay;
exports.formatMinute = formatMinute;
exports.addDays = addDays;
exports.weekdayOf = weekdayOf;
exports.daysBetween = daysBetween;
/**
 * Local-date helpers shared by routine scheduling and recurrence. "Local" is the host's time zone:
 * the daemon sets it from the extension context (setTimeZone), and without one it is the process's own zone.
 */
exports.DAY_MS = 86_400_000;
const pad = (value) => String(value).padStart(2, '0');
let zoneFormat = null;
/** Sets the IANA zone `localDate` and `minuteOfDay` use; unset or unknown falls back to the process's zone. */
function setTimeZone(timeZone) {
    zoneFormat = null;
    if (!timeZone)
        return;
    try {
        zoneFormat = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    }
    catch {
        zoneFormat = null;
    }
}
/** The zone set with setTimeZone, or null for the process's zone. */
const timeZone = () => zoneFormat?.resolvedOptions().timeZone ?? null;
exports.timeZone = timeZone;
function wallClock(at) {
    if (!zoneFormat) {
        const date = new Date(at);
        return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes() };
    }
    const parts = {};
    for (const part of zoneFormat.formatToParts(at))
        if (part.type !== 'literal')
            parts[part.type] = Number(part.value);
    return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute };
}
function isTimeboxDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
        return false;
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}
function localDate(at) {
    const { year, month, day } = wallClock(at);
    return `${year}-${pad(month)}-${pad(day)}`;
}
/** The minute on the host's local clock. */
function minuteOfDay(at) {
    const { hour, minute } = wallClock(at);
    return hour * 60 + minute;
}
function formatMinute(minute) {
    const clamped = Math.max(0, Math.round(minute));
    return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}
function addDays(date, days) {
    const [y, m, d] = date.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + days));
    return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}
/** Sunday = 0 … Saturday = 6, for a local date. */
function weekdayOf(date) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
/** Whole days from `from` to `to` (negative when `to` is earlier). */
function daysBetween(from, to) {
    const at = (date) => { const [y, m, d] = date.split('-').map(Number); return Date.UTC(y, m - 1, d); };
    return Math.round((at(to) - at(from)) / exports.DAY_MS);
}
