"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
const prompt_scorer_1 = require("./prompt-scorer");
const workflow_prompt_score_1 = require("./workflow-prompt-score");
const workflow_prompt_service_1 = require("./workflow-prompt-service");
const prompt_score_1 = require("./prompt-score");
function activate(context) {
    const timers = new Set();
    let disposed = false;
    const inactive = () => { };
    // Repeated starts do not own the live timer and must never stop it.
    // Register only the original stop, not an unbounded set of no-op closures.
    const manage = (start) => {
        let running = false;
        return () => {
            if (disposed || running)
                return inactive;
            const stop = start();
            running = true;
            timers.add(stop);
            return () => {
                if (!timers.delete(stop))
                    return;
                running = false;
                stop();
            };
        };
    };
    context.onDispose(() => {
        disposed = true;
        for (const stop of timers)
            stop();
        timers.clear();
    });
    context.features.register('workflow-prompt-scoring', { policy: workflow_prompt_service_1.policy, skillRules: workflow_prompt_score_1.skillRules,
        createWorkflowPromptService(host) {
            const service = (0, workflow_prompt_service_1.createWorkflowPromptService)(host);
            return { ...service, startWorkflowPromptService: manage(service.startWorkflowPromptService) };
        }
    });
    context.features.register('prompt-scoring', {
        contractVersion: 2, instructionWriteReason: prompt_scorer_1.instructionWriteReason,
        createPromptScoreService(host) {
            const service = (0, prompt_score_1.createPromptScoreService)(host, { profile: () => context.profile() });
            return { ...service, startPromptScoreService: manage(service.startPromptScoreService) };
        }
    });
}
