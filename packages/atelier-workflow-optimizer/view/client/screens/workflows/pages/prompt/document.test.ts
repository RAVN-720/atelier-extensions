import { createElement } from 'react'
import { fireEvent, render } from '@testing-library/react'
import { Editor } from './Editor'
import { describe, expect, it, vi } from 'vitest'
import type { PromptIssue, PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { promptSentences } from '../../../../../shared/prompt-spans'
import { draftSentences, planCount, promptBlocks, proposalChanges, segments, spanFrom, withDecision, withDraft } from './document'
import { bodyOf, deleteRange, insertText, type EditDoc } from '@atelier/prompt-editor'
import { follow, sentencesOf, type Place } from './align'
import { openPage, savePage, type EditPage } from './page'

const TEXT = '---\nname: ship\n---\n\n# Ship\n\nFirst do the work. Then check it.\n\n- Run ALL tests.\n- Push it.\n\n```\nnpm test\n```\n\n## After\n\n- Tell the reviewer.'
const ZH = ['先把事做完。', '再檢查。', '執行「所有」測試。', '推送。', '告訴審查者。']
function view(extra: Partial<PromptView> = {}, text = TEXT): PromptView {
  const sentences = promptSentences(text).map(({ start, end }) => ({ start, end }))
  const issue = (id: string, index: number, words: string, kind: PromptIssue['kind'], action: PromptIssue['action']): PromptIssue => {
    const { start, end } = sentences[index], at = text.indexOf(words, start)
    return { id, kind, start: at, end: at + words.length, sentenceStart: start, sentenceEnd: end, reason: '', target: null, action, auto: true }
  }
  return {
    target: { kind: 'skill', id: 's' }, text, rev: 4, editable: true, score: null, scoreState: 'fresh', sentences, originalLocale: 'en', usedBy: [], decisions: [], dropped: [], draft: null, destinations: [], proposal: null,
    issues: text === TEXT ? [issue('i2', 2, 'ALL', 'clarity', 'rewrite'), issue('i3', 3, 'Push it', 'contradiction', 'move')] : [],
    translation: { locale: 'zh-TW', state: 'fresh', sentences: ZH, issueRanges: { i2: { start: 2, end: 6 } } }, ...extra
  }
}
describe('the article', () => {
  it('keeps headings, code, paragraphs and lists in reading order, without the front matter', () => {
    expect(promptBlocks(view()).map(block => 'items' in block ? `${block.type}:${block.items}` : block.type === 'table' ? 'table' : `${block.type}:${block.text}`)).toEqual(['heading:Ship', 'p:0,1', 'ul:2,3', 'code:```\nnpm test\n```', 'heading:After', 'ul:4'])
  })
  it('marks the words at fault in both languages, the whole sentence when the translation names none', () => {
    expect(segments(view(), 2, 'o').map(part => [part.text, part.issue?.id ?? null])).toEqual([['Run ', null], ['ALL', 'i2'], [' tests.', null]])
    expect(segments(view(), 2, 'p').map(part => part.text)).toEqual(['執行', '「所有」', '測試。'])
    expect(segments(view(), 3, 'p').map(part => [part.text, part.issue?.id])).toEqual([['推送。', 'i3']])
    expect(segments(view(), 0, 'o')).toEqual([{ text: 'First do the work.', issue: null, mark: true }])
  })
  it('reads an untranslated sentence in the original, with its own offsets', () => {
    const half = view({ translation: { locale: 'zh-TW', state: 'running', sentences: [ZH[0], null, null, null, null], issueRanges: { i2: { start: 0, end: 1 } } } })
    expect(segments(half, 2, 'p').map(part => part.text)).toEqual(['Run ', 'ALL', ' tests.'])
  })
})

describe('decisions', () => {
  it('a place that waits for the person is neither theirs nor automatic until they decide', () => {
    const issues = view().issues.map(issue => ({ ...issue, auto: issue.id !== 'i3' }))
    expect(planCount(view({ issues }))).toEqual({ mine: 0, automatic: 1, waiting: 1 })
    expect(planCount(withDecision(view({ issues }), { issueId: 'i3', span: null, choice: { kind: 'move' } }))).toEqual({ mine: 1, automatic: 1, waiting: 0 })
  })
})

describe('the change 優化 wrote', () => {
  it('reads a removal that takes the bullet and the line break, a rewrite in both languages, and a new sentence', () => {
    const base = view(), third = base.sentences[2], last = base.sentences[4]
    const proposal = { id: 'p', baseRev: 4, state: 'ready' as const, error: null, handovers: [], skipped: [], scoreBefore: 60, scoreAfter: 90, createdAt: 0, edits: [
      { ...third, text: 'Run the affected tests.', decisionId: null, issueId: 'i2', movedTo: null, translated: '只跑受影響的測試。' },
      { start: third.end + 1, end: base.sentences[3].end + 1, text: '', decisionId: null, issueId: 'i3', movedTo: null, translated: null },
      { start: last.end, end: last.end, text: '\n- Note it.', decisionId: null, issueId: null, movedTo: null, translated: null }
    ] }
    const changes = proposalChanges({ ...base, proposal }, 'p')
    expect([...changes.sentences]).toEqual([[2, { kind: 'swap', text: '只跑受影響的測試。' }], [3, { kind: 'cut', text: '' }]])
    expect(changes.added).toEqual([{ after: 4, text: 'Note it.' }])
    expect(proposalChanges({ ...base, proposal }, 'o').sentences.get(2)).toEqual({ kind: 'swap', text: 'Run the affected tests.' })
  })
})

describe('the free edit', () => {
  const open = (from: PromptView, language: 'o' | 'p') => openPage(from, language)!
  /** Types over the words of a sentence, as the page does. */
  const rewrite = (page: EditPage, sentence: number, words: string): EditDoc => {
    const b = page.doc.blocks.findIndex(block => block.runs.some(run => run.s === sentence)), runs = page.doc.blocks[b].runs, at = runs.findIndex(run => run.s === sentence)
    const start = runs.slice(0, at).reduce((sum, run) => sum + run.t.length, 0), size = runs.filter(run => run.s === sentence).reduce((sum, run) => sum + run.t.length, 0)
    const { doc, caret } = deleteRange(page.doc, { b, o: start }, { b, o: start + size })
    return words ? insertText(doc, caret, words).doc : doc
  }
  const draft = (from: PromptView, page: EditPage, doc: EditDoc) => withDraft(from, { text: savePage(page, doc).text!, locale: page.locale, baseRev: page.rev })
  it('writes the whole text back and leaves front matter, headings and code as they were', () => {
    const page = open(view(), 'o')
    expect(savePage(page, page.doc).text).toBeNull()
    expect(savePage(page, rewrite(page, 3, 'Push it once.')).text).toBe(TEXT.replace('Push it.', 'Push it once.'))
    expect(savePage(page, rewrite(page, 2, '')).text).toBe(TEXT.replace('- Run ALL tests.\n', ''))
  })
  it('retains the reading space between translated sentences with no source gap', () => {
    const page = open(view({ originalLocale: 'zh-TW', translation: { locale: 'en-US', state: 'fresh', sentences: ['Build it.', 'Check it.'], issueRanges: {} } }, '建置。檢查。'), 'p')
    expect(bodyOf(page.doc.blocks[0])).toBe('Build it. Check it.')
    expect(savePage(page, page.doc).text).toBeNull()
    expect(savePage(page, rewrite(page, 1, 'Run the tests.')).text).toBe('Build it. Run the tests.')
  })
  it('holds an edit in the reader’s language against the same sentences', () => {
    const page = open(view(), 'p'), edited = draft(view(), page, rewrite({ ...page, doc: rewrite(page, 3, '推送。 記下來。') }, 4, ''))
    expect(edited.draft).toMatchObject({ locale: 'zh-TW', changed: [{ sentence: 3, kind: 'changed' }, { sentence: 4, kind: 'removed' }], added: 0 })
    expect(edited.draft!.text).toBe('---\nname: ship\n---\n\n# Ship\n\n先把事做完。 再檢查。\n\n- 執行「所有」測試。\n- 推送。 記下來。\n\n```\nnpm test\n```\n\n## After')
    const read = draftSentences(edited)
    expect([...read.changed]).toEqual([[3, '推送。 記下來。']])
    expect([...read.removed]).toEqual([4])
    expect(planCount(edited)).toEqual({ mine: 2, automatic: 1, waiting: 0 })
  })
  it('a changed, removed or new heading or code block is read and counted, and opens again', () => {
    const page = open(view(), 'o'), heading = page.doc.blocks.findIndex(block => bodyOf(block) === 'After'), code = page.doc.blocks.findIndex(block => block.kind === 'code')
    let doc = insertText(page.doc, { b: heading, o: 5 }, ' that').doc
    doc = deleteRange(doc, { b: code, o: 0 }, { b: code, o: bodyOf(doc.blocks[code]).length }).doc
    const edited = draft(view(), page, doc), read = draftSentences(edited)
    expect(edited.draft!.text).toBe(TEXT.replace('## After', '## After that').replace('```\nnpm test\n```\n\n', ''))
    expect([...read.raw.values()]).toEqual([{ kind: 'swap', text: 'After that' }, { kind: 'cut', text: '' }])
    expect(planCount(edited).mine).toBe(2)
    const again = open(edited, 'o')
    expect(savePage(again, again.doc).text).toBe(edited.draft!.text)
    expect(again.doc.blocks.map(bodyOf)).toContain('After that')
  })
  it('keeps the revision, the language and the sentences it was opened on', () => {
    const behind = view({ rev: 9, draft: { text: TEXT.replace('Push it.', 'Push it once.'), locale: null, savedAt: 1, baseRev: 4, base: { rev: 4, text: TEXT, translated: null }, changed: [], added: 0 } })
    expect(open(behind, 'p')).toMatchObject({ language: 'o', locale: null, rev: 4 })
    expect(savePage(open(behind, 'p'), open(behind, 'p').doc).text).toContain('Push it once.')
    const translated = view({ draft: { text: 'x', locale: 'zh-TW', savedAt: 1, baseRev: 4, base: { rev: 4, text: TEXT, translated: null }, changed: [], added: 0 } })
    expect(open(translated, 'o')).toMatchObject({ language: 'p', locale: 'zh-TW' })
    expect(openPage({ ...translated, translation: null }, 'o')).toBeNull()
  })
})

describe('words, wherever the text around them moves them', () => {
  const moved = () => view({}, TEXT.replace('First do', 'Read first. First do'))
  const at = (from: PromptView, place: Place, to: PromptView) => follow(place, sentencesOf(from), to)
  it('a card follows its sentence, and no other one', () => {
    expect(at(view(), { kind: 'sentence', sentence: 0, issue: null }, moved())).toEqual({ place: { kind: 'sentence', sentence: 1, issue: null } })
    expect(at(view(), { kind: 'sentence', sentence: 0, issue: null }, view({}, TEXT.replace('First do', 'First, do')))).toBe('gone')
    const twice = view({}, '- Same.\n- Other.'), three = view({}, '- Same.\n- Same.\n- Other.')
    expect(at(twice, { kind: 'sentence', sentence: 0, issue: null }, three)).toBe('unsure')
    expect(at(view({}, '- Other.\n- Same.'), { kind: 'sentence', sentence: 1, issue: null }, view({}, '- Same.\n- Other.\n- Same.'))).toEqual({ place: { kind: 'sentence', sentence: 2, issue: null } })
  })
  it('a selection goes with its sentences, never to the same words elsewhere', () => {
    const span = spanFrom(view(), 'o', { sentence: 0, offset: 6 }, { sentence: 1, offset: 4 })!
    expect(at(view(), { kind: 'span', span }, view({ translation: null }, TEXT.replace('First do', 'Read first. First do')))).toEqual({ place: { kind: 'span', span: { ...span, from: { sentence: 1, offset: 6 }, to: { sentence: 2, offset: 4 } } } })
    const text = 'Run the tests before a push. Write a summary. Report the tests that failed.', words = spanFrom(view({}, text), 'o', { sentence: 0, offset: 8 }, { sentence: 0, offset: 13 })!
    expect(words.quote).toBe('tests')
    expect(at(view({}, text), { kind: 'span', span: words }, view({}, text.replace('Run the tests', 'Check everything')))).toBe('gone')
  })
})

it.each([
  ['inserted prefix', 'Prefix. First. Second.', [[1, true], [2, true]]],
  ['removed prefix', 'Second.', [[null, false], [0, true]]],
  ['reordered originals', 'Second. First.', [[null, false], [0, true]]]
] as const)('keeps translated draft sentence identity when canonical is %s and translation refreshes', (_label, canonical, expected) => {
  const original = 'First. Second.', shown = ['第一句。接著。', '第二句。'], text = shown.join(' ')
  const current = view({ translation: { locale: 'zh-TW', state: 'fresh', sentences: ['新第一句。', '新第二句。'], issueRanges: {} } }, canonical)
  const base = { text: original, translated: text, sentences: shown }
  const edited = withDraft(current, { text, locale: 'zh-TW', baseRev: current.rev - 1, base })
  expect(draftSentences(edited).pieces.map(piece => [piece.sentence, piece.same])).toEqual(expected)
})

describe('shared editor wiring', () => {
  it.each([false, true])('edits and saves annotated prompts across a layout change with flat=%s', flat => {
    const base = view(), sentence = base.sentences[0]
    const decided = withDecision(base, { issueId: null, span: spanFrom(base, 'o', { sentence: 0, offset: 0 }, { sentence: 0, offset: sentence.end - sentence.start }), choice: { kind: 'delete' } })
    const page = openPage(decided, 'o')!, onSave = vi.fn()
    const ui = render(createElement(Editor, { page, title: 'Ship', label: 'Prompt', flat, article: () => null, onSave }))
    const editor = ui.getByRole('textbox'), struck = editor.querySelector('[data-decision="delete"]')!
    expect(editor.querySelector('[data-title]')).toHaveTextContent('Ship')
    expect(struck).toHaveTextContent('First do the work.')
    const words = struck.querySelector('span')?.firstChild ?? struck.firstChild!
    const caret = document.createRange(); caret.setStart(words, 0); caret.collapse(true)
    getSelection()!.removeAllRanges(); getSelection()!.addRange(caret)
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'Now ', bubbles: true, cancelable: true }))
    ui.rerender(createElement(Editor, { page, title: 'Ship updated', label: 'Prompt', flat: !flat, article: () => null, onSave }))
    expect(editor).toHaveTextContent('Now First do the work.')
    fireEvent.blur(editor)
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toBe(page)
    expect(onSave.mock.calls[0][1]).toMatchObject({ text: expect.stringContaining('Now First do the work.'), reopened: [expect.objectContaining({ choice: { kind: 'delete' } })] })
    ui.unmount()
  })
})
