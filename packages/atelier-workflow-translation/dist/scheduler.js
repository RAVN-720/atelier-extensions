"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startTranslationScheduler = startTranslationScheduler;
function startTranslationScheduler(host) {
    let stopped = false, running = false;
    let timer, due;
    const pass = async () => {
        if (stopped || running || !host.active())
            return;
        running = true;
        try {
            while (!stopped && host.active() && host.next()) {
                const more = await host.translate();
                host.changed();
                if (!more)
                    break;
            }
        }
        catch (error) {
            console.error('[workflow-prompts] translating failed:', error);
        }
        finally {
            running = false;
        }
    };
    const wake = () => {
        if (stopped || due)
            return;
        due = setTimeout(() => { due = undefined; void pass(); }, 1_500);
        due.unref();
    };
    host.wake.translate = wake;
    const tick = () => { timer = setTimeout(() => { if (stopped)
        return; void pass(); tick(); }, 60_000); timer.unref(); };
    tick();
    return () => { stopped = true; clearTimeout(timer); clearTimeout(due); if (host.wake.translate === wake)
        host.wake.translate = () => undefined; };
}
