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
