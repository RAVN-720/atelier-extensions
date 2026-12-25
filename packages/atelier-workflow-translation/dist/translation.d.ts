import type { MissingTranslation, TranslateWithModel, TranslationAnswer, TranslationHost, TranslationTarget } from './contracts';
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
