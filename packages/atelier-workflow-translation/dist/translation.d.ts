export interface PromptRef {
    kind: 'workflow' | 'step' | 'skill';
    id: string;
}
export interface TranslationTarget extends PromptRef {
    locale: string;
}
export interface MissingTranslation {
    sentence: string;
    text: string | null;
    words: string[];
}
export interface TranslationJob {
    error: string | null;
    failed_at: number | null;
    asked_at: number;
    attempts: number;
    missing_sha: string | null;
}
export interface TranslationAnswer {
    sentence: string;
    text: string | null;
    words: Array<{
        part: string;
        found: string | null;
    }>;
}
export type TranslateWithModel = (prompt: string) => Promise<string>;
/** Storage and accounting for the workflow translation tables only. */
export interface TranslationHost<DB extends object> {
    ask(db: DB, job: TranslationTarget, now: number): void;
    localesByRecency(db: DB, preferred: string): readonly string[];
    removeLocale(db: DB, locale: string): void;
    recentJobs(db: DB, after: number, limit: number): readonly TranslationTarget[];
    job(db: DB, target: TranslationTarget): TranslationJob | undefined;
    missing(db: DB, target: TranslationTarget): readonly MissingTranslation[];
    save(db: DB, locale: string, answers: readonly TranslationAnswer[], now: number): void;
    settle(db: DB, target: TranslationTarget, result: Pick<TranslationJob, 'error' | 'failed_at' | 'attempts' | 'missing_sha'>): void;
    dailyLeft(db: DB, limit: number, now: number): boolean;
    takeDaily(db: DB, limit: number, now: number): boolean;
    returnDaily(db: DB, now: number): void;
    isBlocked(error: unknown): boolean;
}
export declare const TRANSLATION_BATCH: number;
export declare const TRANSLATION_LIMITS: {
    readonly runsPerDay: number;
    readonly locales: number;
    readonly longestWaitMs: number;
};
export declare const translationPrompt: (locale: string, rows: readonly MissingTranslation[]) => string;
/** Ignore unanswered rows. Keep existing translations, taking only the new word marks. */
export declare function translationAnswers(rows: readonly MissingTranslation[], reply: string): TranslationAnswer[];
export declare function createTranslationService<DB extends object>(host: TranslationHost<DB>): {
    ask: (db: DB, job: TranslationTarget, now: number) => void;
    hasBudget: (db: DB, now: number) => boolean;
    translate: (db: DB, job: TranslationTarget, run: TranslateWithModel, now: number) => Promise<boolean>;
    next: (db: DB, now: number) => TranslationTarget | null;
};
