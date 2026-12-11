import type { Corpus } from './prompt-corpus';
import type { PointerChecks } from './prompt-scorer';
interface ChoiceQuestion {
    type: 'choice';
    instructions: string;
    criteria: Record<string, unknown>;
}
export type Decide = (input: {
    state: unknown;
    questions: Record<string, ChoiceQuestion>;
}) => Promise<Record<string, string>>;
export interface CalibrationResult {
    at: number;
    /** Audit contradictions both Jev's pair question and the second judge call `contradicts`. */
    contradictions: {
        found: number;
        total: number;
    };
    /** Audit contradictions both judges confirm and the search picks out among live distractors. */
    recall: {
        found: number;
        total: number;
    };
    layering: {
        found: number;
        total: number;
    };
    duplication: {
        found: number;
        total: number;
    };
    /** Clarity fixtures Jev answers with the expected verdict; `failed` lists the ids. */
    clarity: {
        passed: number;
        total: number;
        failed: string[];
    };
    /** Precision fixtures Jev answers and the cascade does not count as a contradiction; `failed` lists the ids. */
    precision: {
        passed: number;
        total: number;
        failed: string[];
    };
    /** Below 2 of 3 contradictions, contradiction judging moves to the owner's weekly Claude pass (docs/prompts-owner.md). */
    contradictionJudge: 'jev' | 'weekly_claude_pass';
    /** Jev requests. */
    requests: number;
    /** Second judge calls. */
    confirmCalls: number;
}
export interface PromptScoreRun {
    id: string;
    trigger: string;
    scorerVersion: string;
    date: string;
    scores: Record<string, unknown>;
    findings: unknown[];
    globalHashes: Record<string, string>;
    rulesLost: number;
    partial: boolean;
    requests: number;
    startedAt: number;
    finishedAt: number;
}
export interface PromptScoreWrite extends PromptScoreRun {
    unitsJson: string;
    keepUnitsRuns: number;
}
export interface PromptScoreHost<DB extends object> {
    database(): DB;
    ownerTimeZone: string;
    ownerDateOf(now: number): string;
    enabled(): boolean;
    defaultDecide(): Decide | null;
    decide: Decide;
    confirmAllowed(now: number): boolean;
    confirm(prompt: string): Promise<string>;
    corpus(db: DB): Promise<Corpus>;
    pointers(corpus?: Corpus): Promise<PointerChecks>;
    readState<T>(db: DB, key: string): T | null;
    writeState(db: DB, key: string, value: unknown): void;
    getRun(db: DB, id: string): PromptScoreRun | null;
    latestRun(db: DB): PromptScoreRun | null;
    previousUnits(db: DB, runId: string): string | null;
    ranDaily(db: DB, day: string): boolean;
    writeRun(db: DB, run: PromptScoreWrite): void;
    getVerdict(db: DB, kind: string, key: string, version: string): string | undefined;
    putVerdict(db: DB, kind: string, key: string, version: string, verdict: string, at: number): void;
    enqueue(db: DB, reason: string, at: number): void;
    pendingKey: string;
    bundleCommit(): string | null;
    sourceRepo(): Promise<string | null>;
    touchesCorpus(path: string): boolean;
}
export {};
