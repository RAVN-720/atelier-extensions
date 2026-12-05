"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.policy = exports.viewedPrompts = exports.VIEWED_MS = void 0;
exports.VIEWED_MS = 30 * 60_000;
exports.viewedPrompts = new Map();
exports.policy = {
    judge: { available: true }, scoringNow: new Set(),
    noteViewed(key, now = Date.now()) {
        const last = exports.viewedPrompts.get(key) ?? 0;
        exports.viewedPrompts.delete(key);
        exports.viewedPrompts.set(key, now);
        for (const [old, at] of exports.viewedPrompts) {
            if (now - at <= exports.VIEWED_MS && exports.viewedPrompts.size <= 200)
                break;
            exports.viewedPrompts.delete(old);
        }
        return now - last > 10 * 60_000;
    },
    scorable(db, prompt, { workflowId, nodeId }) {
        if (!workflowId || !prompt.text.trim() || (prompt.kind === 'skill' && !nodeId))
            return false;
        if (!db.prepare("SELECT 1 FROM workflows WHERE id = ? AND status = 'active' AND origin = 'library'").get(workflowId))
            return false;
        return prompt.kind !== 'step' || !!db.prepare("SELECT 1 FROM workflow_nodes WHERE id = ? AND assignee_type IN ('claude', 'codex')").get(prompt.id);
    }
};
