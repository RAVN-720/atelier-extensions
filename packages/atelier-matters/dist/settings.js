"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.useMatterContext = useMatterContext;
exports.matterTimeZone = matterTimeZone;
exports.matterUserName = matterUserName;
exports.zonedParts = zonedParts;
exports.zonedInstant = zonedInstant;
let context = null;
function useMatterContext(next) {
    context = next;
}
/** The host's time zone; the process zone on a host older than SDK 1.17. */
function matterTimeZone() {
    try {
        const zone = context?.timeZone?.();
        if (typeof zone === 'string' && zone)
            return zone;
    }
    catch { /* older host */ }
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
/** The user's name from the profile (`userName`), which older log entries may use in place of 使用者. */
function matterUserName() {
    let name;
    try {
        name = context?.profile?.().userName;
    }
    catch {
        return null;
    }
    return typeof name === 'string' && name.trim() ? name.trim() : null;
}
// A log contains many wall-clock entries. Retain only the last formatter,
// never the profile or a map of every time zone a host has used.
let clock;
/** Wall-clock parts of `at` in `timeZone`. */
function zonedParts(at, timeZone) {
    if (clock?.zone !== timeZone)
        clock = { zone: timeZone, formatter: new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }) };
    const parts = Object.fromEntries(clock.formatter.formatToParts(at).map(part => [part.type, part.value]));
    return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second };
}
/** The instant a wall-clock time in `timeZone` names (the earlier one in a repeated hour). */
function zonedInstant(year, month, day, hour, minute, timeZone) {
    const wall = Date.UTC(year, month - 1, day, hour, minute);
    const offset = (at) => {
        const p = zonedParts(at, timeZone);
        return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
    };
    const first = wall - offset(wall);
    const second = wall - offset(first);
    return second === first ? first : Math.min(first, second);
}
