import type { CalibrationResult, Decide, PromptScoreHost, PromptScoreRun } from './contracts';
import type { Corpus } from './prompt-corpus';
import { type ConfirmJudge, type PointerChecks, type TokenLimit } from './prompt-scorer';
export interface PromptScoreDeps<DB> {
    decide?: Decide | null;
    corpus?: (db: DB) => Promise<Corpus>;
    pointers?: PointerChecks;
    confirm?: ConfirmJudge | null;
}
export declare const PROMPT_SCORE_TIMING: {
    readonly debounceMs: number;
    readonly tickMs: 60000;
    readonly firstTickMs: 45000;
    readonly dailyMinuteOfDay: number;
    readonly failureBackoffMs: number;
    readonly keepUnitsRuns: 3;
    readonly manualDebounceMs: 60000;
};
export interface BundleOptions {
    commit?: string | null;
    repo?: string | null;
    changedFiles?: (repo: string, from: string, to: string) => Promise<string[]>;
}
/** `profile`: this extension's profile (context.profile()); `calibrationFixtures` there replaces the shipped calibration set. */
export interface PromptScoreOptions {
    profile?: () => Readonly<Record<string, unknown>>;
}
export declare function createPromptScoreService<DB extends object>(host: PromptScoreHost<DB>, options?: PromptScoreOptions): {
    calibratePromptScore: (db: DB, decide?: Decide, now?: number, deps?: Pick<PromptScoreDeps<DB>, "corpus" | "confirm">) => Promise<CalibrationResult>;
    claudeConfirm: (db: DB, now: number, run?: (prompt: string) => Promise<string>) => ConfirmJudge;
    notePromptBundleCommit: (db: DB, now: number, options?: BundleOptions) => Promise<boolean>;
    promptScoreTick: (db: DB, now?: number, deps?: PromptScoreDeps<DB> & {
        bundle?: BundleOptions;
    }) => Promise<PromptScoreRun | null>;
    runPromptScoreNow: (db: DB, requestId: string, now?: number, deps?: PromptScoreDeps<DB>) => Promise<PromptScoreRun>;
    startPromptScoreService: () => () => void;
    tokenLimit: (db: DB) => TokenLimit;
};
