/**
 * Localized workflow content. The canonical column (a name, an edge label) is
 * the only text the engine compares and the only text an agent reads; a
 * localized text is for display and never reaches a prompt, a digest, a
 * fingerprint or routing. Prompts (goals) are read in the original.
 */

/** One field's texts by BCP 47 tag. */
export type LocaleTexts = Record<string, string>
/** What an entity carries for its readers; absent on older hosts. */
export interface LocalizedTexts {
  texts?: Record<string, LocaleTexts>
}

function maximized(tag: string): Intl.Locale | null {
  try { return new Intl.Locale(tag).maximize() } catch { return null }
}

/** The stored locale for a reader: preferred locales in order, each by exact tag, language and script, then language. */
export function matchLocale(stored: readonly string[], locales: readonly string[]): string | null {
  for (const locale of locales) {
    const exact = stored.find(tag => tag.toLowerCase() === locale.toLowerCase())
    if (exact) return exact
    const wanted = maximized(locale)
    if (!wanted) continue
    const language = stored.filter(tag => maximized(tag)?.language === wanted.language)
    const match = language.find(tag => maximized(tag)!.script === wanted.script) ?? language[0]
    if (match) return match
  }
  return null
}

/** What a reader sees for one field; `locale` is null when that is the canonical text. */
export function resolveText<T extends string | null | undefined>(field: string, canonical: T, texts: LocalizedTexts | null | undefined, locales: readonly string[]):
  { text: T | string; locale: string | null } {
  const stored = texts?.texts && Object.hasOwn(texts.texts, field) ? texts.texts[field] : {}
  const locale = matchLocale(Object.keys(stored).filter(tag => stored[tag]).sort(), locales)
  return locale ? { text: stored[locale], locale } : { text: canonical, locale: null }
}
