import type { PromptSpan } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'

/** Between the article on screen and the sentences it shows. A sentence's words are in `.pe-words`, and only they count. */

const wordsOf = (article: Element, sentence: number) => article.querySelector(`[data-i="${sentence}"] > .pe-words`)
const point = (words: Element, offset: number): [Node, number] | null => {
  const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT)
  let left = offset, last: Node | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length
    if (left <= length) return [node, left]
    left -= length
    last = node
  }
  return last && [last, last.textContent!.length]
}

export function rangeOf(article: Element, span: Pick<PromptSpan, 'from' | 'to'>): Range | null {
  const first = wordsOf(article, span.from.sentence), last = wordsOf(article, span.to.sentence)
  const from = first && point(first, span.from.offset), to = last && point(last, span.to.offset)
  if (!from || !to) return null
  const range = document.createRange()
  range.setStart(...from)
  range.setEnd(...to)
  return range
}

/** The sentences a range covers, with the offsets at both ends; what lies between sentences is skipped. */
export function pointsOf(article: Element, range: Range): Pick<PromptSpan, 'from' | 'to'> | null {
  let from: PromptSpan['from'] | null = null, to: PromptSpan['to'] | null = null
  for (const words of article.querySelectorAll('[data-i] > .pe-words')) {
    if (!range.intersectsNode(words)) continue
    const sentence = Number((words.parentElement as HTMLElement).dataset.i), length = words.textContent!.length
    const lead = document.createRange()
    lead.selectNodeContents(words)
    let start = 0, end = length
    if (words.contains(range.startContainer)) { lead.setEnd(range.startContainer, range.startOffset); start = lead.toString().length }
    if (words.contains(range.endContainer)) { lead.selectNodeContents(words); lead.setEnd(range.endContainer, range.endOffset); end = lead.toString().length }
    if (start >= end) continue
    from ??= { sentence, offset: start }
    to = { sentence, offset: end }
  }
  return from && to ? { from, to } : null
}

/** Where a click landed, as a place in a sentence. */
export function placeAt(article: Element, x: number, y: number): PromptSpan['from'] | null {
  const caret = document.caretRangeFromPoint?.(x, y)
  const words = caret && (caret.startContainer.parentElement?.closest('.pe-words') ?? null)
  if (!caret || !words || !article.contains(words)) return null
  const lead = document.createRange()
  lead.selectNodeContents(words)
  lead.setEnd(caret.startContainer, caret.startOffset)
  return { sentence: Number((words.parentElement as HTMLElement).dataset.i), offset: lead.toString().length }
}
