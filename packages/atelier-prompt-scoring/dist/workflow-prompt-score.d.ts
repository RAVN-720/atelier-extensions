import type Database from 'better-sqlite3';
import type { PromptIssue, PromptLayerKey, PromptScoreView } from './shared/contracts/workflow-prompts';
import type { Decide } from './contracts';
import type { WorkflowPromptReadHost, StepRow, StoredPrompt } from './workflow-contracts';
import { type Corpus } from './prompt-corpus';
import { type ConfirmJudge, type PointerChecks, type Question, type RequestBudget, type TokenLimit } from './prompt-scorer';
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
