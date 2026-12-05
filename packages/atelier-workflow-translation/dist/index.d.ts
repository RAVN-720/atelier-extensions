export declare function activate(context: {
    features: {
        register<T extends object>(id: string, feature: T): void;
    };
    onDispose(cleanup: () => void): void;
}): void;
