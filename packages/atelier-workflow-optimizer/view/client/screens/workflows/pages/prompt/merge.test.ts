import { describe, expect, it } from 'vitest'
import type { PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { promptSentences } from '../../../../../shared/prompt-spans'
import { merge3, mergeNewest, mergeOn, settle } from './merge'

const BASE = '---\nname: x\n---\n\n# Rules\n\nAlpha one. Beta two.\n\n- item a\n- item b\n\n```\ncode\n```\n\n| k | v |\n| - | - |\n| a | 1 |\n\nLast.'
const both = (mine: string, theirs: string) => { const merge = merge3(BASE, mine, theirs); return { text: settle(merge, () => 'mine'), conflicts: merge.conflicts } }
describe('two edits of one text', () => {
  it('takes what only one of them changed', () => {
    const mine = BASE.replace('Beta two.', 'Beta mine.').replace('- item b', '- item b\n- item c'), theirs = BASE.replace('Alpha one.', 'Alpha theirs.').replace('# Rules', '# New rules').replace('| a | 1 |', '| a | 2 |')
    expect(both(mine, theirs)).toEqual({ conflicts: [], text: mine.replace('Alpha one.', 'Alpha theirs.').replace('# Rules', '# New rules').replace('| a | 1 |', '| a | 2 |') })
  })
  it.each([
    [BASE, BASE.replace('Alpha one.', 'Alpha mine.'), BASE.replace('Beta two.', 'Beta theirs.'), BASE.replace('Alpha one. Beta two.', 'Alpha mine. Beta theirs.')],
    ...['# Head\n\n', '---\nname: x\n---\n\n'].flatMap(head => ['  ', '\n\n', ''].map(lead => [head + 'Alpha. Beta.', lead + 'Alpha. Beta.', head + 'Alpha. Beta updated.', lead + 'Alpha. Beta updated.'])),
  ])('neighbours are not in each other’s way: %s', (base, mine, theirs, expected) => {
    for (const [a, z] of [[mine, theirs], [theirs, mine]]) {
      const merged = merge3(base, a, z)
      expect(merged.conflicts).toEqual([])
      expect(settle(merged, () => 'mine')).toBe(expected)
    }
  })
  it.each([
    ['Alpha.', 'Alpha.\n', 'Alpha.\n\n', 'Alpha.\n', 'Alpha.\n\n'],
    ['', '  Added.', 'Added.', '  Added.', 'Added.'],
    ['Alpha. Beta.', '  Alpha. Beta.', '\n\nAlpha. Beta updated.', '  Alpha. Beta updated.', '\n\nAlpha. Beta updated.']
  ])('asks when both authors give the same words different whitespace: %j', (base, mine, theirs, keptMine, keptTheirs) => {
    for (const [a, z, expectedA, expectedZ] of [[mine, theirs, keptMine, keptTheirs], [theirs, mine, keptTheirs, keptMine]]) {
      const merged = merge3(base, a, z)
      expect(merged.conflicts).toHaveLength(1)
      expect(settle(merged, () => 'mine')).toBe(expectedA)
      expect(settle(merged, () => 'theirs')).toBe(expectedZ)
    }
  })
  it('asks where both changed the same words, and only there', () => {
    const merge = merge3(BASE, BASE.replace('Beta two.', 'Beta mine.').replace('Last.', 'Last mine.'), BASE.replace('Beta two.', 'Beta theirs.'))
    expect(merge.conflicts).toEqual([{ mine: 'Beta mine.', theirs: 'Beta theirs.' }])
    expect(settle(merge, () => 'theirs')).toBe(BASE.replace('Beta two.', 'Beta theirs.').replace('Last.', 'Last mine.'))
    expect(settle(merge, () => 'mine')).toBe(BASE.replace('Beta two.', 'Beta mine.').replace('Last.', 'Last mine.'))
  })
  it('a removal against a rewrite is a question too', () => {
    const merge = merge3(BASE, BASE.replace('\n- item b', ''), BASE.replace('item b', 'item B!'))
    expect(merge.conflicts).toEqual([{ mine: '', theirs: 'item B!' }])
    expect(settle(merge, () => 'mine')).toBe(BASE.replace('\n- item b', ''))
    expect(settle(merge, () => 'theirs')).toBe(BASE.replace('item b', 'item B!'))
  })
  it.each([['Alpha. Beta.', 'Alpha. Added. Added. Beta.', 'Alpha. Added. Beta.'], ['- Alpha\n- Beta', '- Alpha\n- Added\n- Added\n- Beta', '- Alpha\n- Added\n- Beta']])('keeps the number of repeated additions when another writer added one too: %s', (base, mine, theirs) => {
    const merge = merge3(base, mine, theirs)
    expect(settle(merge, () => 'mine')).toBe(mine)
  })
  it('asks before overwriting newer canonical words while merging drafts from different revisions', () => {
    const base = 'Alpha one. Beta two.', text = 'Alpha canonical. Beta two.'
    const view = { text, sentences: promptSentences(text), translation: null } as unknown as PromptView
    const mine = { text: 'Alpha mine. Beta two.', locale: null, base: { text: base, translated: null } }
    const theirs = { text: 'Alpha canonical. Beta theirs.', locale: null, base: { text, translated: null } }
    const merge = mergeOn(view, mine, theirs)
    expect(merge.conflicts).toEqual([{ mine: 'Alpha mine.', theirs: 'Alpha canonical.' }])
    expect(settle(merge, () => 'theirs')).toBe('Alpha canonical. Beta theirs.')
    expect(settle(merge, () => 'mine')).toBe('Alpha mine. Beta theirs.')
  })
  it.each([
    ['Alpha one. Beta two.', 'Alpha canonical. Beta two.', 'Alpha mine. Beta two.', 'Alpha theirs. Beta two.'],
    ['Alpha. Beta.', '\n \nAlpha. Beta.', '  Alpha. Beta.', ' Alpha. Beta.'],
    ['Alpha.', 'Alpha.\n\n', 'Alpha.\n', 'Alpha.\n']
  ])('keeps all three alternatives where two drafts and canonical words disagree: %j', (original, text, mine, theirs) => {
    const view = { text, sentences: promptSentences(text), translation: null } as unknown as PromptView
    const base = { text: original, translated: null }
    for (const [a, z] of [[mine, theirs], [theirs, mine]]) {
      const merge = mergeOn(view, { text: a, locale: null, base }, { text: z, locale: null, base })
      expect(merge.conflicts).toHaveLength(1)
      expect(merge.conflicts[0].current).toBeDefined()
      expect(settle(merge, () => 'mine')).toBe(a)
      expect(settle(merge, () => 'theirs')).toBe(z)
      expect(settle(merge, () => 'current')).toBe(text)
    }
  })
  it('uses frozen sentence translations even when one contains several sentences', () => {
    const text = 'Alpha. Beta changed.'
    const view = { text, sentences: promptSentences(text), translation: null } as unknown as PromptView
    const edited = { text: '甲。補充。 乙。另加。', locale: 'zh-Hant', base: { text: 'Alpha. Beta.', translated: '甲。補充。 乙。', sentences: ['甲。補充。', '乙。'] } }
    const merge = mergeNewest(view, edited)
    expect(settle(merge, () => 'mine')).toContain('甲。補充。')
    expect(settle(merge, () => 'mine')).not.toContain('Alpha.')
  })
  it('only the person’s changes go on the newest text, also in their language and before it is translated', () => {
    const base = 'Alpha one. Beta two. Gamma three.', text = 'New first. Alpha one. Beta changed. Gamma three.', shown = '甲句一。 乙句二。 丙句三。'
    const view = { text, sentences: promptSentences(text), translation: { locale: 'zh-Hant', state: 'running', sentences: [null, null, null, null], issueRanges: {} } } as unknown as PromptView
    const merge = mergeNewest(view, { text: '甲句一。 乙句二。 丙句改了。', locale: 'zh-Hant', base: { text: base, translated: shown, sentences: ['甲句一。', '乙句二。', '丙句三。'] } })
    expect(merge.conflicts).toEqual([])
    expect(settle(merge, () => 'mine')).toBe('New first. 甲句一。 Beta changed. 丙句改了。')
    expect(mergeNewest(view, { text: '甲句一。 乙句改了。 丙句三。', locale: 'zh-Hant', base: { text: base, translated: shown, sentences: ['甲句一。', '乙句二。', '丙句三。'] } }).conflicts).toEqual([{ mine: '乙句改了。', theirs: 'Beta changed.' }])
  })
})
