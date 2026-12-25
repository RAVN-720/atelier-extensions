import { matchLocale } from '../../../../../../../view-ui/localized-text'
import type { PromptChoice, PromptDimensionKey, PromptIssueKind, PromptLayerKey } from '../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import catalog from '../../../../page-labels.compiled.json'

type Locale = keyof typeof catalog
type Part = string | number
const render = (parts: Part[], ...values: Part[]) => {
  let out = ''
  for (const part of parts) out += typeof part === 'number' ? String(values[part]) : part
  return out
}

/** Only the small adapter for a requested locale is initialized. */
function bind(locale: Locale) {
  const { labels, patterns: p, plans } = catalog[locale]
  labels satisfies {
    issue: Record<PromptIssueKind, string>
    dimension: Record<PromptDimensionKey, string>
    dropChoice: Record<PromptChoice['kind'], string>
    layer: Record<PromptLayerKey, string>
  }
  const limit = locale === 'en' ? 48 : 28
  const text = (pattern: Part[]) => (value: string) => render(pattern, value)
  const number = (pattern: Part[]) => (value: number) => render(pattern, value)
  const pair = (pattern: Part[]) => (a: string, b: string) => render(pattern, a, b)
  return {
    ...labels,
    jumpTo: text(p.jumpTo),
    summary: (steps: number, skills: number, low: number) => render(skills ? p.summary : p.summaryShort, steps, skills, low),
    score: number(p.score),
    skillScore: (score: number, low: boolean) => render(low ? p.skillScoreLow : p.skillScore, score),
    skillRow: (score: number, low: boolean) => render(low ? p.skillRowLow : p.skillRow, score),
    skillLabel: (name: string, score: number | null) => score === null ? name : render(p.skillLabel, name, score),
    agentOf: text(p.agentOf), fromChat: text(p.fromChat), added: pair(p.added),
    stepReceives: text(p.stepReceives), extension: text(p.extension), extensionVersion: pair(p.extensionVersion),
    boundBy: (steps: string[]) => render(p.boundBy, steps.join(labels.list)),
    revision: number(p.revision), overrideRevision: number(p.overrideRevision), extensionRevision: text(p.extensionRevision),
    extensionChanged: pair(p.extensionChanged), adopt: text(p.adopt), rowActions: text(p.rowActions),
    moveTo: (layer: string) => render(layer ? p.moveTo : p.move, layer),
    apply: (before: number | null, after: number | null) =>
      before === null || after === null ? render(p.applyShort) : render(p.apply, before, after),
    plan: ({ mine, automatic, waiting }: { mine: number; automatic: number; waiting: number }) =>
      render(plans[(mine ? 1 : 0) | (automatic ? 2 : 0) | (waiting ? 4 : 0)], mine, automatic, waiting),
    skipped: number(p.skipped), promptRefused: text(p.promptRefused), nthSentence: number(p.nthSentence),
    rescue: (quote: string, words: string, part: 'ask' | 'edit') =>
      !quote ? words : render(part === 'edit' ? p.rescueEdit : p.rescueAsk, quote, words),
    unread: number(p.unread),
    dropped: (choice: string, quote: string, reason: string) =>
      render(p.dropped, choice, quote.length > limit ? quote.slice(0, limit) + '…' : quote, reason)
  }
}

export type WorkflowPageMessages = ReturnType<typeof bind>
const readers: Partial<Record<Locale, WorkflowPageMessages>> = {}
export function pageLocale(locales: readonly string[]): Locale {
  return (matchLocale(Object.keys(catalog), locales) ?? 'zh-Hant') as Locale
}
export function pageMessages(locales: readonly string[]): WorkflowPageMessages {
  const locale = pageLocale(locales)
  return readers[locale] ??= bind(locale)
}

const SCRIPTS: Record<string, string> = { zh: '中文', en: 'English', ja: '日本語', ko: '한국어' }
/** A language by its own name, for the switch between the reader's language and the original. */
export function languageName(locale: string | null): string {
  if (!locale) return ''
  const language = locale.split('-')[0].toLowerCase()
  return SCRIPTS[language] ?? new Intl.DisplayNames([locale], { type: 'language' }).of(language) ?? locale
}
