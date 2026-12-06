"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
const instruction_policy_1 = require("./instruction-policy");
const workflow_prompt_policy_1 = require("./workflow-prompt-policy");
const workflow_prompt_rules_1 = require("./workflow-prompt-rules");
const workflow_prompt_service_1 = require("./workflow-prompt-service");
const prompt_score_1 = require("./prompt-score");
function activate(context) {
    const timers = new Set();
    context.onDispose(() => {
        for (const stop of timers)
            stop();
        timers.clear();
    });
    context.features.register('workflow-prompt-scoring', { policy: workflow_prompt_policy_1.policy, skillRules: workflow_prompt_rules_1.skillRules,
        createWorkflowPromptService(host) {
            const service = (0, workflow_prompt_service_1.createWorkflowPromptService)(host);
            return { ...service, startWorkflowPromptService() {
                    const stop = service.startWorkflowPromptService();
                    timers.add(stop);
                    return () => { if (timers.delete(stop))
                        stop(); };
                } };
        }
    });
    context.features.register('prompt-scoring', {
        contractVersion: 2, instructionWriteReason: instruction_policy_1.instructionWriteReason,
        createPromptScoreService(host) {
            const service = (0, prompt_score_1.createPromptScoreService)(host, { profile: () => context.profile() });
            return {
                ...service,
                startPromptScoreService() {
                    const stop = service.startPromptScoreService();
                    timers.add(stop);
                    return () => { if (timers.delete(stop))
                        stop(); };
                }
            };
        }
    });
}
