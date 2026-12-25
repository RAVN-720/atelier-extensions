/** Scheduling policy is optional; the host retains jobs, caches and model admission. */
export interface TranslationSchedulerHost {
    active(): boolean;
    next(): boolean;
    translate(): Promise<boolean>;
    changed(): void;
    wake: {
        translate(): void;
    };
}
export declare function startTranslationScheduler(host: TranslationSchedulerHost): () => void;
export declare const policy: {
    batch(): number
    daily(): number
    locales(): number
    recent(): number
    cap(): number
    attempts(error: number, previous: number, blocked: number): number
    retry(attempts: number, failed: number, asked: number, now: number): number
}
export declare function replyIndex(input: string): number
export declare function replyText(input: string): string
