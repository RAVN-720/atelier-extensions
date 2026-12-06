"use strict";
/**
 * Localized workflow content. The canonical column (a name, an edge label) is
 * the only text the engine compares and the only text an agent reads; a
 * localized text is for display and never reaches a prompt, a digest, a
 * fingerprint or routing. Prompts (goals) are read in the original.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.LOCALES_PER_FIELD_MAX = exports.LOCALIZED_FIELDS = void 0;
exports.normalizeLocaleTexts = normalizeLocaleTexts;
exports.normalizeTexts = normalizeTexts;
exports.sameWrittenLanguage = sameWrittenLanguage;
exports.matchLocale = matchLocale;
exports.resolveText = resolveText;
/** Every localizable field and its longest text. A new entity is one entry here plus its cleanup trigger (db/localized-texts.ts). */
exports.LOCALIZED_FIELDS = {
    workflow: { name: 60, description: 600 },
    workflow_node: { name: 60, role: 120 },
    workflow_edge: { name: 60 },
    workflow_skill: { name: 60 }
};
exports.LOCALES_PER_FIELD_MAX = 12;
/** One field's whole set: canonical tags, trimmed texts, empty ones dropped. */
function normalizeLocaleTexts(input, entity, field) {
    const fields = exports.LOCALIZED_FIELDS[entity];
    if (!Object.hasOwn(fields, field))
        throw new Error(`${entity} has no localized ${field}`);
    if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error(`Localized ${field} must be an object of locale to text`);
    const texts = new Map();
    for (const [tag, value] of Object.entries(input)) {
        let locale;
        try {
            [locale] = Intl.getCanonicalLocales(tag);
        }
        catch { /* Reported below. */ }
        if (!locale)
            throw new Error(`Invalid locale: ${tag}`);
        if (typeof value !== 'string')
            throw new Error(`${field} for ${locale} must be text`);
        const text = value.trim();
        if (!text)
            continue;
        if ([...text].length > fields[field])
            throw new Error(`${field} for ${locale} must be at most ${fields[field]} characters`);
        if (texts.has(locale))
            throw new Error(`Duplicate locale: ${locale}`);
        texts.set(locale, text);
    }
    if (texts.size > exports.LOCALES_PER_FIELD_MAX)
        throw new Error(`${field} has at most ${exports.LOCALES_PER_FIELD_MAX} locales`);
    // Sorted, so equal sets read back equal whatever order they were written in.
    return Object.fromEntries([...texts].sort(([a], [b]) => a < b ? -1 : 1));
}
/** The fields a write sends; a field it leaves out keeps its texts. */
function normalizeTexts(input, entity) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error('Localized texts must be an object of field to texts');
    return Object.fromEntries(Object.entries(input).map(([field, value]) => [field, normalizeLocaleTexts(value, entity, field)]));
}
function maximized(tag) {
    try {
        return new Intl.Locale(tag).maximize();
    }
    catch {
        return null;
    }
}
/** Whether two tags name the same written language, so no translation is needed between them. */
function sameWrittenLanguage(a, b) {
    const left = maximized(a), right = maximized(b);
    return !!left && !!right && left.language === right.language && left.script === right.script;
}
/** The stored locale for a reader: preferred locales in order, each by exact tag, language and script, then language. */
function matchLocale(stored, locales) {
    for (const locale of locales) {
        const exact = stored.find(tag => tag.toLowerCase() === locale.toLowerCase());
        if (exact)
            return exact;
        const wanted = maximized(locale);
        if (!wanted)
            continue;
        const language = stored.filter(tag => maximized(tag)?.language === wanted.language);
        const match = language.find(tag => maximized(tag).script === wanted.script) ?? language[0];
        if (match)
            return match;
    }
    return null;
}
/** What a reader sees for one field; `locale` is null when that is the canonical text. */
function resolveText(field, canonical, texts, locales) {
    const stored = texts?.texts && Object.hasOwn(texts.texts, field) ? texts.texts[field] : {};
    const locale = matchLocale(Object.keys(stored).filter(tag => stored[tag]).sort(), locales);
    return locale ? { text: stored[locale], locale } : { text: canonical, locale: null };
}
