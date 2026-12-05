export declare function activate(context: {
    features: {
        register<T extends object>(id: string, feature: T): void;
    };
    onDispose(cleanup: () => void): void;
    /** SDK 1.17: per-host data a profile package contributed for this extension. */
    profile(): Readonly<Record<string, unknown>>;
}): void;
