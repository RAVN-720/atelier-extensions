import type { PromptDraft, PromptSpan } from './contracts/workflow-prompts'
import { wasm } from './prompt-wasm.json'

/**
 * Sentences of a prompt as UTF-16 ranges in the original text, and the edits
 * made by sentence. Pure and shared: the daemon scores and edits with it, the
 * preview mocks it. A sentence is one bullet, one table row or one sentence of
 * a paragraph; headings, code fences, comments and front matter hold none.
 */
export interface TextRange { start: number; end: number }
export type SentenceForm = 'bullet' | 'prose' | 'row' | 'quote'
export interface PromptSentence extends TextRange { form: SentenceForm; /** The line's bullet marker, with its indentation, sits before `start`. */ lineStart: number }
/** Ordered, non-overlapping replacements against one base text. */
export interface TextEdit extends TextRange { text: string }

const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/
/** Where a paragraph breaks into sentences; the instruction corpus uses the same rule. */
const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9`"'(*[㐀-鿿])|(?<=[。！？；])/g

/** The front matter block at the top, when there is one. */
export function frontMatter(text: string): { end: number; body: string } | null {
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)
  return match ? { end: match[0].length, body: match[1] } : null
}

/** A line that is written in a language and holds no sentence: the words of a heading, or the head of a table. */
export interface PromptLine extends TextRange { kind: 'heading' | 'header'; lineStart: number; lineEnd: number }
export function promptLines(text: string): PromptLine[] {
  const out: PromptLine[] = []
  readPrompt(text, line => out.push(line))
  return out.filter(({ start, end }) => /\p{L}/u.test(text.slice(start, end)))
}
/** The lines of a text that are not read as instructions: front matter, code fences and comments. */
export function hiddenLines(text: string): string[] {
  const out: string[] = (frontMatter(text)?.body ?? '').split('\n')
  readPrompt(text, undefined, line => out.push(line))
  return out.map(line => line.trim()).filter(line => /[\p{L}\p{N}]/u.test(line))
}
export interface HiddenRegion extends TextRange { kind: 'frontmatter' | 'code' | 'comment' }
/** Structural homes of hidden text, including empty fences and their delimiters. */
export function hiddenRegions(text: string): HiddenRegion[] {
  const out: HiddenRegion[] = []
  readPrompt(text, undefined, undefined, region => out.push(region))
  return out
}
export const promptSentences = (text: string): PromptSentence[] => readPrompt(text)
function readPrompt(text: string, onLine?: (line: PromptLine) => void, onHidden?: (line: string) => void, onRegion?: (region: HiddenRegion) => void): PromptSentence[] {
  const out: PromptSentence[] = []
  let fence = false, tableHeader = false
  let fenceStart = 0
  let bullet: PromptSentence | null = null, prose: { start: number; end: number; lineStart: number } | null = null
  const push = (range: PromptSentence) => {
    let { start, end } = range
    while (start < end && /\s/.test(text[start])) start++
    while (end > start && /\s/.test(text[end - 1])) end--
    if (end > start) out.push({ ...range, start, end })
  }
  const flush = () => {
    if (bullet) push(bullet)
    if (prose) {
      const { start, end, lineStart } = prose
      const body = text.slice(start, end)
      let from = 0
      for (const match of body.matchAll(SENTENCE_END)) {
        push({ start: start + from, end: start + match.index, form: 'prose', lineStart })
        from = match.index + match[0].length
      }
      push({ start: start + from, end, form: 'prose', lineStart })
    }
    bullet = null
    prose = null
  }
  let at = frontMatter(text)?.end ?? 0
  if (at) onRegion?.({ kind: 'frontmatter', start: 0, end: at })
  while (at <= text.length) {
    const newline = text.indexOf('\n', at), lineEnd = newline < 0 ? text.length : newline
    const raw = text.slice(at, lineEnd), lineStart = at
    at = lineEnd + 1
    const line = raw.trimEnd(), end = lineStart + line.length
    if (/^\s*(```|~~~)/.test(line)) {
      flush()
      if (fence) onRegion?.({ kind: 'code', start: fenceStart, end })
      else fenceStart = lineStart
      fence = !fence
      continue
    }
    if (fence) { onHidden?.(line); continue }
    if (!line.trim()) { flush(); tableHeader = false; continue }
    const other = /^\s*(?:(#+)\s*|@\S|<!--)/.exec(line)
    if (other) {
      flush()
      if (/^\s*<!--/.test(line)) {
        onHidden?.(line.replace(/^\s*<!--|-->\s*$/g, ''))
        onRegion?.({ kind: 'comment', start: lineStart, end })
      }
      if (other[1]) onLine?.({ kind: 'heading', start: lineStart + other[0].length, end, lineStart, lineEnd: end })
      continue
    }
    if (/^\s*\|/.test(line)) {
      flush()
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue
      if (!tableHeader) {
        tableHeader = true
        onLine?.({ kind: 'header', start: lineStart + line.length - line.trimStart().length, end, lineStart, lineEnd: end })
        continue
      }
      push({ start: lineStart, end, form: 'row', lineStart })
      continue
    }
    const marker = BULLET.exec(line)
    if (marker) { flush(); bullet = { start: lineStart + marker[0].length, end, form: 'bullet', lineStart }; continue }
    const open = bullet as PromptSentence | null
    if (open && /^\s{2,}\S/.test(raw)) { open.end = end; continue }
    // The marker stays outside, so an edit of the words keeps the quote a quote.
    const quoted = /^\s*(?:>\s*)+/.exec(line)
    if (quoted) { flush(); push({ start: lineStart + quoted[0].length, end, form: 'quote', lineStart }); continue }
    if (bullet) flush()
    const paragraph = prose as { start: number; end: number; lineStart: number } | null
    if (paragraph) paragraph.end = end
    else prose = { start: lineStart, end, lineStart }
  }
  flush()
  if (fence) onRegion?.({ kind: 'code', start: fenceStart, end: text.length })
  return out
}

/** The sentence a range belongs to: the one it equals, or the only one that holds it. */
export const sentenceAt = (sentences: readonly PromptSentence[], range: TextRange): PromptSentence | null =>
  sentences.find(sentence => sentence.start <= range.start && range.end <= sentence.end) ?? null

/**
 * What goes away with a sentence: a bullet, row or quote takes its whole line,
 * a sentence of a paragraph takes the space that separated it.
 */
export function removalRange(text: string, sentence: PromptSentence): TextRange {
  if (sentence.form !== 'prose') {
    const newline = text.indexOf('\n', sentence.end)
    if (newline >= 0) return { start: sentence.lineStart, end: newline + 1 }
    return { start: sentence.lineStart > 0 ? sentence.lineStart - 1 : 0, end: text.length }
  }
  let end = sentence.end
  while (end < text.length && /[^\S\n]/.test(text[end])) end++
  if (end < text.length && text[end] === '\n' && /\S/.test(text[end + 1] ?? '') && !BULLET.test(lineAt(text, end + 1))) {
    // A wrapped paragraph: the next line continues it.
    if (text[sentence.start - 1] === '\n' || sentence.start === 0) return { start: sentence.start, end: end + 1 }
  }
  if (end > sentence.end && text[end] !== '\n' && end < text.length) return { start: sentence.start, end }
  if (end === sentence.end && end < text.length && text[end] !== '\n') return { start: sentence.start, end }
  // The last sentence of its line takes the space before it.
  let start = sentence.start
  while (start > 0 && /[^\S\n]/.test(text[start - 1])) start--
  if (start === 0 || text[start - 1] === '\n') {
    // Alone on its line: the line break goes with it.
    if (text[end] === '\n') return { start, end: end + 1 }
    return { start: start > 0 ? start - 1 : 0, end }
  }
  return { start, end }
}
const lineAt = (text: string, at: number) => { const end = text.indexOf('\n', at); return text.slice(at, end < 0 ? text.length : end) }

/** Ordered edits whose removals no longer overlap; a run of removals to the end of a line takes the space before it. */
export function orderEdits<T extends TextEdit>(text: string, edits: readonly T[]): T[] {
  const out: T[] = []
  let at = 0, head = 0
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const overlaps = edit.text === '' && edit.start < at
    if (!out.length || edit.text !== '' || edit.start > at) head = out.length
    out.push(overlaps ? { ...edit, start: Math.min(edit.end, at) } : edit)
    if (overlaps && head < out.length - 1) {
      let start = out[head].start
      const floor = head ? out[head - 1].end : 0
      while (start > floor && /[^\S\n]/.test(text[start - 1])) start--
      out[head] = { ...out[head], start }
    }
    at = Math.max(at, edit.end)
  }
  return out
}

export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let out = '', at = 0
  for (const edit of edits) {
    if (edit.start < at || edit.end < edit.start || edit.end > text.length) throw new Error('Edits must be ordered, inside the text and not overlap')
    out += text.slice(at, edit.start) + edit.text
    at = edit.end
  }
  return out + text.slice(at)
}

/** A rule at the end of a prompt: the form its last line uses, or a bullet. */
export const appendSentence = (text: string, sentence: string): string => appendSentences(text, [sentence])
export function appendSentences(text: string, sentences: readonly string[]): string {
  const base = text.trimEnd(), added = sentences.map(sentence => `- ${sentence.trimEnd()}`).join('\n')
  return !sentences.length ? text : base ? `${base}\n${added}` : added
}

/**
 * The same sentence in another version of the text: by its exact words and which
 * occurrence of them it was. Null when it is gone.
 */
export function rebaseRange(before: string, after: string, range: TextRange): TextRange | null {
  if (before === after) return range
  const words = before.slice(range.start, range.end)
  const occurrence = promptSentences(before).filter(sentence => sentence.start < range.start && before.slice(sentence.start, sentence.end) === words).length
  const same = promptSentences(after).filter(sentence => after.slice(sentence.start, sentence.end) === words)
  const match = same[occurrence] ?? null
  return match ? { start: match.start, end: match.end } : null
}

/** The sentence without its closing punctuation: the words underlined when a check names none. */
export function withoutFinalPunctuation(text: string, sentence: TextRange): TextRange {
  let end = sentence.end
  while (end > sentence.start + 1 && /[。．.!?！？；;：:…]/.test(text[end - 1])) end--
  return { start: sentence.start, end }
}

/** One line that says what a skill is for: its front matter description, else its first sentence. */
export function skillSummary(text: string): string {
  const described = frontMatter(text)?.body.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
  const [first] = promptSentences(text)
  const line = (described || (first ? text.slice(first.start, first.end) : '')).replace(/\s+/g, ' ')
  return line.length > 200 ? `${line.slice(0, 199)}…` : line
}

/** The language a prompt is written in, as far as its letters tell. */
export function promptLocale(text: string): string | null {
  const count = (pattern: RegExp) => (text.match(pattern) ?? []).length
  const kana = count(/[\u3040-\u30ff]/g), hangul = count(/[\uac00-\ud7af]/g), han = count(/[\u3400-\u9fff]/g)
  const latin = count(/[A-Za-z]+/g)
  if (kana > 4 && kana * 4 > han) return 'ja'
  if (hangul > latin && hangul > han) return 'ko'
  // A Chinese rule keeps its field names and commands in Latin letters.
  if (han && han * 2 >= latin) return /[们这说时应为对发现实让过还进务]/.test(text) && !/[們這說時應為對發現實讓過還進務]/.test(text) ? 'zh-Hans' : 'zh-Hant'
  return latin ? 'en' : null
}

const squash = (text: string) => text.replace(/\s+/g, '')
/** The sentences of a text as they read. */
export const sentenceTexts = (text: string): string[] => promptSentences(text).map(({ start, end }) => text.slice(start, end))

/** What a span selects of the given sentences, as its quote is written; null when it does not fit them. */
export function spanQuote(sentences: ReadonlyArray<string | null>, span: Pick<PromptSpan, 'from' | 'to'>): string | null {
  const { from, to } = span
  if (![from.sentence, from.offset, to.sentence, to.offset].every(Number.isInteger)) return null
  if (from.sentence < 0 || to.sentence >= sentences.length || from.sentence > to.sentence || (from.sentence === to.sentence && from.offset >= to.offset)) return null
  const parts: string[] = []
  for (let index = from.sentence; index <= to.sentence; index++) {
    const sentence = sentences[index]
    if (sentence === null) return null
    const start = index === from.sentence ? from.offset : 0, end = index === to.sentence ? to.offset : sentence.length
    if (start < 0 || end > sentence.length || start > end) return null
    parts.push(sentence.slice(start, end))
  }
  return parts.join(' ')
}
export const spanMatches = (sentences: ReadonlyArray<string | null>, span: PromptSpan): boolean => {
  const quote = spanQuote(sentences, span)
  return quote !== null && squash(quote) !== '' && squash(quote) === squash(span.quote)
}

/** The span over whole sentences of the original. */
export function sentenceSpan(text: string, first: number, last = first): PromptSpan | null {
  const sentences = sentenceTexts(text)
  if (first < 0 || last >= sentences.length || first > last) return null
  const span = { from: { sentence: first, offset: 0 }, to: { sentence: last, offset: sentences[last].length } }
  return { ...span, locale: null, quote: spanQuote(sentences, span)! }
}
/** Whether a span covers each of its sentences whole. */
export const wholeSentences = (sentences: ReadonlyArray<string | null>, span: PromptSpan): boolean =>
  span.from.offset === 0 && span.to.offset === (sentences[span.to.sentence]?.length ?? -1)

/** Where an original-language span lies in the text. */
export function spanRange(text: string, span: Pick<PromptSpan, 'from' | 'to'>): TextRange | null {
  const sentences = promptSentences(text), first = sentences[span.from.sentence], last = sentences[span.to.sentence]
  return first && last ? { start: first.start + span.from.offset, end: last.start + span.to.offset } : null
}

const before = (a: PromptSpan['from'], b: PromptSpan['from']) => a.sentence < b.sentence || (a.sentence === b.sentence && a.offset < b.offset)
/** Two decisions meet when their words do; across languages, when they share a sentence. */
export function spansOverlap(a: PromptSpan | null, b: PromptSpan | null): boolean {
  if (!a || !b) return !a && !b
  if (a.locale !== b.locale) return a.from.sentence <= b.to.sentence && b.from.sentence <= a.to.sentence
  return before(a.from, b.to) && before(b.from, a.to)
}


type Alias = ReadonlyArray<string | null> | ((index: number, other: string) => boolean)
type Comparison = { base: string; next: string; a: PromptSentence[]; b: PromptSentence[] }
interface Kernel {
  memory: WebAssembly.Memory
  reserve(words: number): number
  evaluate(mode: number): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const instantiate = (equal: (i: number, j: number) => boolean) =>
  new WebAssembly.Instance(compiled, { env: { equal } }).exports as unknown as Kernel
let cached: Kernel | undefined

// IDs preserve exact JS equality. Only edit construction needs UTF-16 code
// units and sentence offsets. Custom comparisons may call the planner again,
// so give them a private instance that cannot retain their closure.
function compare(left: readonly string[], right: readonly string[], alias: Alias, diff?: Comparison) {
  const custom = typeof alias === 'function'
  const kernel = custom ? instantiate((i, j) => alias(i, right[j])) : (cached ??= instantiate(() => false))
  const buffer = (n: number) => {
    if (n > 0x1fffffff) throw new RangeError('Comparison exceeds Wasm address space')
    const ptr = kernel.reserve(n)
    return new Uint32Array(kernel.memory.buffer, ptr, n)
  }
  try {
    const extra = diff ? 2 * (left.length + right.length) + diff.base.length + diff.next.length : 0
    const words = buffer(3 + 2 * left.length + right.length + extra)
    words.set([left.length, right.length, diff?.base.length ?? 0])
    let pos = 3
    if (!custom) {
      const ids = new Map<string, number>()
      const intern = (value?: string | null) => {
        if (value == null) return 0
        if (!ids.has(value)) ids.set(value, ids.size + 1)
        return ids.get(value)!
      }
      for (let i = 0; i < left.length; i++) {
        words[pos++] = intern(left[i])
        words[pos++] = intern(alias[i])
      }
      for (const value of right) words[pos++] = intern(value)
    }
    if (diff) {
      for (const rows of [diff.a, diff.b]) for (const row of rows) {
        words[pos++] = row.start
        words[pos++] = row.end
      }
      for (const text of [diff.base, diff.next]) {
        for (let i = 0; i < text.length; i++) words[pos++] = text.charCodeAt(i)
      }
    }
    const n = kernel.evaluate(diff ? 2 : custom ? 1 : 0)
    if (!n) throw new Error('Invalid comparison input')
    return buffer(n).subarray(1)
  } catch (error) {
    if (!custom) cached = undefined
    throw error
  } finally {
    if (!custom && kernel.memory.buffer.byteLength > 4 * 1024 * 1024) cached = undefined
  }
}

export interface SentencePairing {
  /** For each sentence of the base: the sentence of the new text that stands for it, or null when it is gone. */
  toNew: Array<{ index: number; same: boolean } | null>
  /** Sentences of the new text that stand for none of the base. */
  added: number[]
}
/** Which sentence became which: equal ones by order, the rest in the gaps between them, one to one. */
export function pairSentences(base: readonly string[], next: readonly string[], alias: Alias = []): SentencePairing {
  const out = compare(base, next, alias)
  const toNew: SentencePairing['toNew'] = []
  for (let i = 0; i < base.length; i++) {
    const code = out[i]
    toNew.push(code ? { index: (code & 0x7fffffff) - 1, same: !!(code >>> 31) } : null)
  }
  return { toNew, added: Array.from(out.subarray(base.length)) }
}

/**
 * The sentences of an edited text, cut where the prompt cuts them: a translation that itself reads as
 * several sentences stays one while the person left it as it was.
 */
export function draftSentences(text: string, shown: ReadonlyArray<string | null>): PromptSentence[] {
  const known = new Set(shown.flatMap(row => row ?? [])), ranges = promptSentences(text), out: PromptSentence[] = []
  for (let at = 0; at < ranges.length; at++) {
    let last = at
    for (let end = at + 1; end < Math.min(ranges.length, at + 8); end++) if (known.has(text.slice(ranges[at].start, ranges[end].end))) last = end
    out.push({ ...ranges[at], end: ranges[last].end })
    at = last
  }
  return out
}

/** What a draft did to each sentence of its base. */
export function draftChanges(pairing: SentencePairing): Pick<PromptDraft, 'changed' | 'added'> {
  return {
    changed: pairing.toNew.flatMap((to, sentence) => to?.same ? [] : [{ sentence, kind: to ? 'changed' as const : 'removed' as const }]),
    added: pairing.added.length
  }
}

/** The whole text in a translation: every sentence in place, untranslated ones in the original. */
export function renderTranslation(text: string, sentences: ReadonlyArray<string | null>): string {
  let out = '', at = 0
  promptSentences(text).forEach((range, index) => {
    out += text.slice(at, range.start) + (sentences[index] ?? text.slice(range.start, range.end))
    at = range.end
  })
  return out + text.slice(at)
}

/**
 * The smallest ordered edits that turn one text into the other, cut at sentences:
 * everything between two kept sentences that differs is one edit.
 */
export function diffText(base: string, next: string): TextEdit[] {
  const a = promptSentences(base), b = promptSentences(next)
  const out = compare(a.map(s => base.slice(s.start, s.end)), b.map(s => next.slice(s.start, s.end)), [], { base, next, a, b })
  const edits: TextEdit[] = []
  for (let i = 0; i < out.length; i += 4) {
    edits.push({ start: out[i], end: out[i + 1], text: next.slice(out[i + 2], out[i + 3]) })
  }
  return edits
}
