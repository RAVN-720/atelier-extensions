/**
 * Localized workflow content. The canonical column (a name, an edge label) is
 * the only text the engine compares and the only text an agent reads; a
 * localized text is for display and never reaches a prompt, a digest, a
 * fingerprint or routing. Prompts (goals) are read in the original.
 */
/** Every localizable field and its longest text. A new entity is one entry here plus its cleanup trigger (db/localized-texts.ts). */
export declare const LOCALIZED_FIELDS: {
    readonly workflow: {
        readonly name: 60;
        readonly description: 600;
    };
    readonly workflow_node: {
        readonly name: 60;
        readonly role: 120;
    };
    readonly workflow_edge: {
        readonly name: 60;
    };
    readonly workflow_skill: {
        readonly name: 60;
    };
};
export type LocalizedEntity = keyof typeof LOCALIZED_FIELDS;
/** `human`: written in the app; `agent`: by an agent; `model`: by a translation run; `seed`: by a migration. */
export type LocalizedOrigin = 'human' | 'agent' | 'model' | 'seed';
export declare const LOCALES_PER_FIELD_MAX = 12;
/** One field's texts by BCP 47 tag. */
export type LocaleTexts = Record<string, string>;
/** What an entity carries for its readers; absent on older hosts. */
export interface LocalizedTexts {
    texts?: Record<string, LocaleTexts>;
}
/** One field's whole set: canonical tags, trimmed texts, empty ones dropped. */
export declare function normalizeLocaleTexts(input: unknown, entity: LocalizedEntity, field: string): LocaleTexts;
/** The fields a write sends; a field it leaves out keeps its texts. */
export declare function normalizeTexts(input: unknown, entity: LocalizedEntity): Record<string, LocaleTexts>;
/** Whether two tags name the same written language, so no translation is needed between them. */
export declare function sameWrittenLanguage(a: string, b: string): boolean;
/** The stored locale for a reader: preferred locales in order, each by exact tag, language and script, then language. */
export declare function matchLocale(stored: readonly string[], locales: readonly string[]): string | null;
/** What a reader sees for one field; `locale` is null when that is the canonical text. */
export declare function resolveText<T extends string | null | undefined>(field: string, canonical: T, texts: LocalizedTexts | null | undefined, locales: readonly string[]): {
    text: T | string;
    locale: string | null;
};
