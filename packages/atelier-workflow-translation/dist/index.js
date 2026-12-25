"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
const scheduler_js_1 = require("../dist/scheduler.js");
const translation_1 = require("./translation");
function activate(context) {
    const stops = new Set();
    context.onDispose(() => { for (const stop of stops)
        stop(); stops.clear(); });
    context.features.register('workflow-translation-scheduler', { start(host) {
            const stop = (0, scheduler_js_1.startTranslationScheduler)(host);
            stops.add(stop);
            return () => { if (stops.delete(stop))
                stop(); };
        } });
    context.features.register('workflow-translation', { createTranslationService: translation_1.createTranslationService });
}
