"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MATTER_CONTINUE_CHOICE = exports.MATTER_CLOSE_CHOICE = exports.MATTER_FALLBACK_DELAY_MS = exports.MATTER_MAX_DELAY_MS = exports.MATTER_MIN_DELAY_MS = void 0;
exports.clampMatterRunAt = clampMatterRunAt;
/** Pure matter rules shared by the daemon and both clients (docs/matters.md). */
exports.MATTER_MIN_DELAY_MS = 15 * 60_000;
exports.MATTER_MAX_DELAY_MS = 7 * 24 * 60 * 60_000;
/** A monitor run that ends without choosing its next check is re-armed this far ahead. */
exports.MATTER_FALLBACK_DELAY_MS = 24 * 60 * 60_000;
/** The close question's options, as the user answers them. */
exports.MATTER_CLOSE_CHOICE = '結案';
exports.MATTER_CONTINUE_CHOICE = '繼續追蹤';
/** A next check lands 15 minutes … 7 days from now. */
function clampMatterRunAt(runAt, now = Date.now()) {
    return Math.min(Math.max(runAt, now + exports.MATTER_MIN_DELAY_MS), now + exports.MATTER_MAX_DELAY_MS);
}
