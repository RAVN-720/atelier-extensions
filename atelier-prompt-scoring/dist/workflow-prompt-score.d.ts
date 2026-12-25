import type Database from 'better-sqlite3';
import { type PromptIssue, type PromptLayerKey, type PromptScoreView } from './shared/contracts/workflow-prompts';
import { type SentenceForm } from '../dist/shared/prompt-text';
import type { Decide } from './contracts';
import type { WorkflowPromptReadHost, StepRow, StoredPrompt } from './contracts';
import { type Corpus } from './prompt-corpus';
import { type ConfirmJudge, type PointerChecks, type Question, type RequestBudget, type TokenLimit } from './prompt-scorer';
/**
 * Which sentences of a skill are rules: the one classification the page score, the
 * daily corpus and the judges use, so an explanation or an example is judged nowhere.
 */
export declare const WORKFLOW_PROMPT_SCORER_VERSION = "workflow-prompt-v1";
/** Characters of the corpus blocks a workflow page writes (prompt-scorer.ts BLOCK_BUDGETS). */
export declare const WORKFLOW_PROMPT_BUDGETS: {
    readonly workflow_prompt: 1500;
    readonly skill: 6000;
};
export type SentenceKind = 'rule' | 'explanation' | 'example' | 'quote' | 'pointer';
export declare const SENTENCE_KINDS: Record<SentenceKind, string>;
/** The corpus scorer's emphasis words (prompt-scorer.ts EMPHASIS), for the words at fault. */
export declare const EMPHASIS: RegExp;
export declare function shapeOf(text: string, form: SentenceForm): SentenceKind | null;
/** A judged kind that counts as a rule; what the judge could not say counts too. */
export declare const countsAsRule: (verdict: string | undefined) => verdict is "unjudgeable" | "rule" | undefined;
/**
 * A skill's rule sentences, one a line, the way the page reads them. One the judge has not classified
 * stays out: binding a skill asks the corpus nothing before this service asked about it.
 */
export declare function skillRules(db: Database.Database, text: string, hash: (sentence: string) => string): string;
/** A rule that moves into a skill is one there too: it keeps its place in the daily score without being asked about again. */
export declare function noteSkillRules(db: Database.Database, sentences: readonly string[], hash: (sentence: string) => string, now?: number): void;
/**
 * The score of one prompt: the corpus scorer's dimensions, weights and judges, as
 * ratios over this prompt's own rules, with the ten-place layering question
 * (docs/workflow-prompts.md). It reads the corpus' cached verdicts and writes its
 * own, so the corpus score is the same with or without it.
 */
export declare const PROMPT_LENGTH: {
    readonly workflow: 1500;
    readonly step: 2000;
    readonly skill: 6000;
};
export declare const CONTRADICTION_CAP = 69;
export declare const CONTRADICTION_POINTS = 50;
export declare const PLACES: Record<PromptLayerKey, string>;
export interface PromptScoreDeps {
    db: Database.Database;
    corpus: Corpus;
    decide: Decide | null;
    confirm: ConfirmJudge | null;
    /** The second layer judge; null agrees with nothing, so the score waits. */
    placeJudge: PlaceJudge | null;
    budget: RequestBudget;
    tokens: TokenLimit;
    pointers: PointerChecks;
    /** Whether judged layering findings count in the score (a passed calibration), or are only shown. */
    layeringCounts: boolean;
    /** Why the last unfinished prompt is unfinished, for the service: the day's requests, the second judges' lane, or a refused request. */
    stop?: PassStop;
}
/** Why a prompt is unfinished, and whether the second judges' lane was found closed in this pass. */
export interface PassStop {
    reason: 'budget' | 'lane' | 'failed' | null;
    closed: boolean; /** When that lane answers again, as far as it can tell. */
    until?: number;
}
export interface PlaceVerdict {
    layer: PromptLayerKey;
    skillName: string | null;
}
export interface PlaceRow {
    id: string;
    text: string;
    sitsIn: string;
    steps: string;
    skills: string;
}
/** Answers a batch; a row missing from the result stays unjudged. */
export type PlaceJudge = (rows: PlaceRow[], stop?: PassStop) => Promise<Record<string, PlaceVerdict>>;
export interface PromptScoreResult {
    score: PromptScoreView;
    issues: PromptIssue[];
}
export declare const placePrompt: (rows: readonly PlaceRow[]) => string;
export declare function parsePlaceReply(reply: string, ids: readonly string[]): Record<string, PlaceVerdict>;
/** Own verdicts, and the corpus' for the questions both ask; nothing here writes a corpus row. */
export declare function promptVerdicts(db: Database.Database): {
    get: (kind: string, key: string) => string | undefined;
    set: (kind: string, key: string, verdict: string) => void;
};
/** The ten-place question, as scoring and its calibration both ask it. */
export declare const placeQuestion: (key: string, item: Omit<PlaceRow, "id">) => Question;
/** Every value a step's output may take, and its exits' conditions. */
export declare function exitValues(db: Database.Database, step: Pick<StepRow, 'id' | 'output_schema'>): Set<string>;
/** The one other step whose exit a sentence names. Ordinary words count only as code. */
export declare function exitOwner(text: string, values: ReadonlyMap<string, ReadonlySet<string>>, current: string | null): {
    step: string;
    value: string;
} | null;
/**
 * Score one prompt (or the text it would have). Null when a verdict is still
 * missing: an unfinished score is no score.
 */
export declare function scorePrompt(prompt: StoredPrompt, nodeId: string | null, deps: PromptScoreDeps, text: string | undefined, now: number | undefined, host: WorkflowPromptReadHost): Promise<PromptScoreResult | null>;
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
