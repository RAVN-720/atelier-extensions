import type { DraftBase } from './stored'
import type { PromptDecision, PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { softWrapped, toBody, type SourceBlock } from '@atelier/prompt-editor'
import { draftSentences, isCjk, segments, sentenceDecision, sentenceText, type PromptLanguage } from './document'
import { bodyOf, documentText, openDocument, type EditBlock, type EditDoc, type Run } from '@atelier/prompt-editor'

/**
 * A prompt opened to be written on. What it was opened from — the revision, its
 * sentences, the language — is fixed here: every save of the page is about that,
 * whatever else is written meanwhile.
 */
export interface EditPage {
  language: PromptLanguage
  locale: string | null
  rev: number
  /** The whole text with nothing edited: what it must differ from to be a draft. */
  base: string
  /** The text it was made on, and as it was shown: for putting it together with another edit. */
  source: DraftBase
  /** The draft this page goes on from, by when the host kept it; null: from none. */
  draftAt: number | null
  opened: EditDoc
  doc: EditDoc
  /** Sentences a card decided, as they came onto the page. */
  decided: Map<number, { decision: PromptDecision; shown: string; runs: readonly Run[] }>
}

/** A draft goes on in the language it was written in; without that translation it cannot be read, let alone written on. */
export function editLanguage(view: PromptView, reading: PromptLanguage): PromptLanguage | null {
  if (!view.draft) return reading
  if (!view.draft.locale) return 'o'
  return view.translation?.locale === view.draft.locale && view.translation.sentences.some(Boolean) ? 'p' : null
}

interface Piece { start: number; end: number; sentence: number | null; same: boolean }
/** The text of the page and where its sentences are in it. */
function textOf(view: PromptView, language: PromptLanguage, drafted: boolean): { text: string; pieces: Piece[] } {
  if (drafted) return { text: view.draft!.text, pieces: draftSentences(view).pieces }
  let text = '', at = 0
  const pieces = view.sentences.map(({ start, end }, sentence): Piece => {
    text += view.text.slice(at, start)
    const words = sentenceText(view, sentence, language), from = text.length
    text += words
    at = end
    return { start: from, end: text.length, sentence, same: true }
  })
  return { text: text + view.text.slice(at), pieces }
}

export function openPage(view: PromptView, reading: PromptLanguage): EditPage | null {
  const language = editLanguage(view, reading)
  if (!language) return null
  const { text, pieces } = textOf(view, language, !!view.draft), whole = textOf(view, language, false).text
  const source: DraftBase = view.draft ? { ...view.draft.base } : { text: view.text, translated: language === 'p' ? whole : null, ...(language === 'p' && view.translation ? { sentences: [...view.translation.sentences] } : {}) }
  let next = 0
  const runsOf = (block: SourceBlock): Run[] => {
    const runs: Run[] = [], soft = softWrapped(block.body)
    let at = 0, before = ''
    while (next < pieces.length && pieces[next].start < block.start) next++
    for (; next < pieces.length && pieces[next].start < block.end; next++) {
      const { start, end, sentence, same } = pieces[next], from = toBody(block, start), to = toBody(block, end), words = block.body.slice(from, to), gap = block.body.slice(at, from)
      // Sentences of the reader's language stand together the way they are read.
      // Adjacent CJK sentences have no source gap. The translation may need one,
      // just as in Article. Preserve explicit spacing when reopening a draft.
      if (!gap && before && !view.draft && language === 'p' && !isCjk(before)) runs.push({ t: ' ', s: null, m: null })
      if (gap) runs.push({ t: language === 'p' && !gap.trim() && (soft || !gap.includes('\n')) ? isCjk(before) ? '' : ' ' : gap, s: null, m: null })
      before = words
      const parts = sentence !== null && same && words === sentenceText(view, sentence, language) ? segments(view, sentence, language) : null
      if (parts) for (const part of parts) runs.push({ t: part.text, s: sentence, m: part.mark ? part.issue?.kind ?? 'plain' : null })
      else if (words) runs.push({ t: words, s: sentence, m: null })
      at = to
    }
    if (at < block.body.length) runs.push({ t: block.body.slice(at), s: null, m: null })
    return runs.filter(run => run.t)
  }
  const opened = openDocument(text, runsOf), decided: EditPage['decided'] = new Map(), edited = view.draft ? draftSentences(view) : null
  let doc = opened
  view.sentences.forEach((_, sentence) => {
    const decision = sentenceDecision(view, sentence), kind = decision?.choice.kind
    if (!decision || (kind !== 'edit' && kind !== 'delete') || edited?.changed.has(sentence) || edited?.removed.has(sentence)) return
    const b = opened.blocks.findIndex(block => block.runs.some(run => run.s === sentence))
    if (b < 0) return
    const runs = opened.blocks[b].runs.filter(run => run.s === sentence), shown = decision.choice.kind === 'edit' ? decision.choice.text : runs.map(run => run.t).join('')
    decided.set(sentence, { decision, shown, runs })
    if (decision.choice.kind === 'edit') doc = withRuns(doc, b, sentence, [{ t: shown, s: sentence, m: null }])
  })
  return { language, locale: language === 'p' ? view.translation!.locale : null, rev: view.draft ? view.draft.baseRev : view.rev, base: source.translated ?? source.text, source, draftAt: view.draft?.savedAt ?? null, opened, doc, decided }
}
function withRuns(doc: EditDoc, b: number, sentence: number, runs: readonly Run[]): EditDoc {
  const block = doc.blocks[b], at = block.runs.findIndex(run => run.s === sentence)
  const next = block.runs.flatMap((run, index) => run.s !== sentence ? [run] : index === at ? runs : [])
  return { ...doc, blocks: doc.blocks.map((item, index): EditBlock => index === b ? { ...block, runs: next, source: null } : item) }
}

/** The words of each sentence on the page, wherever they are now. */
function wordsBySentence(doc: EditDoc): Map<number, string> {
  const words = new Map<number, string>()
  for (const block of doc.blocks) for (const run of block.runs) if (run.s !== null) words.set(run.s, (words.get(run.s) ?? '') + run.t)
  return words
}

/**
 * What the page is saved as. A sentence a card rewrote or struck came onto the
 * page that way and counts only once it was touched again; `reopened` are the
 * decisions the page now speaks for. Null: nothing differs from the prompt.
 */
export function savePage(page: EditPage, doc: EditDoc): { text: string | null; reopened: PromptDecision[] } {
  const words = wordsBySentence(doc), reopened: PromptDecision[] = []
  let out = doc
  for (const [sentence, entry] of page.decided) {
    if (words.get(sentence) !== entry.shown) { reopened.push(entry.decision); continue }
    const b = out.blocks.findIndex(block => block.runs.some(run => run.s === sentence))
    if (entry.decision.choice.kind === 'edit') out = withRuns(out, b, sentence, entry.runs)
  }
  const before = new Map(page.opened.blocks.map(block => [block.id, block]))
  // Typed back to what it was is untouched.
  out = { ...out, blocks: out.blocks.map(block => {
    const was = before.get(block.id)
    return was && !block.source && was.source && was.kind === block.kind && was.prefix === block.prefix && bodyOf(was) === bodyOf(block) ? { ...block, source: was.source, cont: was.cont } : block
  }) }
  const text = documentText(out), same = page.language === 'p' ? (value: string) => value.replace(/([。！？；」』）])[^\S\n]+/g, '$1') : (value: string) => value
  return { text: same(text) === same(page.base) ? null : text, reopened }
}
