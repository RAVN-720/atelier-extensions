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
