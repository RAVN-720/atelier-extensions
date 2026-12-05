import type { PromptLayerKey } from './shared/contracts/workflow-prompts';
import type { Decide } from './contracts';
import { type PlaceJudge } from './workflow-prompt-score';
/**
 * Sentences whose place is known, for the ten-place layering question
 * (docs/workflow-prompts.md). `workflowPrompt.calibrate` asks Jev and the second
 * judge about them once; more than one sentence wrongly moved keeps judged
 * layering findings out of the score, so they are only shown. Unit tests use a fake judge.
 */
export declare const PLACE_STEPS = "Dev: Implement the task in your own git worktree and report the commit.\nReview: Review the reported commit, then merge and push it when it passes.\nAgent UAT: Verify the published commit against the original request on the running app.";
export declare const PLACE_SKILLS = "apple-design: gestures and interruptible motion\nverify-and-ship: check quality before handing over";
declare const SITS: {
    readonly workflow: "the prompt of workflow \"Feature delivery\", sent to each of its steps";
    readonly step: "the prompt of step \"Dev\" of workflow \"Feature delivery\"";
    readonly skill: "a skill bound to step \"Dev\" of workflow \"Feature delivery\"";
};
interface PlaceFixture {
    text: string;
    in: keyof typeof SITS;
    belongs: PromptLayerKey;
}
export declare const PLACE_FIXTURES: readonly PlaceFixture[];
export interface PlaceCalibration {
    version: string;
    at: number;
    asked: number;
    caught: number;
    misplaced: number;
    falsePositives: number;
    placed: number;
    missing: number;
}
export declare const MAX_FALSE_POSITIVES = 1;
/** Ask once, outside the daily budget, and count. A sentence counts as moved only when both judges name the same other place. */
export declare function runPlaceCalibration(decide: Decide, judge: PlaceJudge, version: string, now?: number): Promise<PlaceCalibration>;
export {};
