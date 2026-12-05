"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
const prompt_spans_1 = require("./shared/prompt-spans");
const prompt_text_1 = require("./shared/prompt-text");
const workflow_prompt_plan_1 = require("./workflow-prompt-plan");
const KINDS = { workflow: 'the prompt every step of a workflow receives', step: "one workflow step's prompt", skill: 'a skill: how to do one kind of work' };
function inspect(plan) {
    return new workflow_prompt_plan_1.PromptPlan(plan).result().skipped.flatMap(row => row.issueId ?? []);
}
async function generate(input, context, controls) {
    try {
        const plan = new workflow_prompt_plan_1.PromptPlan(input);
        const request = (0, workflow_prompt_plan_1.planPrompt)({
            text: plan.work, numbered: plan.numbered(), locale: (0, prompt_text_1.promptLocale)(input.text), kind: KINDS[context.kind],
            items: plan.items, kept: (0, prompt_spans_1.sentenceTexts)(plan.work).filter(input.kept), neighbours: context.neighbours
        });
        await controls.breathe();
        if (!controls.stillRunning())
            return { state: 'dismissed' };
        if (plan.items.length) {
            const reply = await controls.runModel(request);
            if (!controls.stillRunning())
                return { state: 'dismissed' };
            plan.accept(reply);
            await controls.breathe();
        }
        const result = plan.result();
        await controls.breathe();
        return controls.stillRunning() ? { state: 'ready', result } : { state: 'dismissed' };
    }
    catch (error) {
        if (error instanceof workflow_prompt_plan_1.PlanError)
            return { state: 'failed', error: error.message };
        throw error;
    }
}
function activate(context) {
    context.features.register('workflow-optimizer', { generate, inspect, limits: { runsPerDay: 30 } });
}
