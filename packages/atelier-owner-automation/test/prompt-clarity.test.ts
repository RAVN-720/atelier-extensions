// @vitest-environment node
// Moved from atelier-prompt-scoring's prompt-scorer-compat test (core: src/main/prompt-scorer.test.ts):
// the owner charters and the prompts owner's loop text live in this package now.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { instructionCorpus, unitsOf } from '@atelier-main/prompt-corpus'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { clarityQuestions, repoPointerChecks, roleOnly, unitClarity } from '../../atelier-prompt-scoring/src/prompt-scorer'
import { registerOwnerMetrics } from '../../atelier-owner-metrics/test/extension'
import { registerOwnerAutomation } from './extension'
import { PROMPTS_LOOP } from './policy'

const root = resolve(process.env.ATELIER_CHECKOUT ?? process.env.ATELIER_CORE_ROOT ?? '../../core')
beforeEach(() => { resetExtensionsForTest(); registerOwnerMetrics(); registerOwnerAutomation() })
afterEach(resetExtensionsForTest)

it('keeps real charter instructions on the generic question', async () => {
  const db = migratedMemoryDb()
  try {
    const live = await instructionCorpus(db, { repoRoot: null, home: '/nonexistent' })
    const rules = live.units.filter(unit => unit.sources.some(source => source.startsWith('extension:atelier-owner-automation@')) && !roleOnly(unit))
    // The loop, user and Atelier Owner charters all reach the corpus.
    expect(new Set(rules.flatMap(unit => unit.sources.map(source => source.split('#')[1])))).toEqual(new Set(['loop', 'user', 'atelier']))
    for (const unit of rules) for (const { question } of clarityQuestions(unit)) expect(question).toMatchObject({ kind: 'clarity', key: expect.not.stringMatching(/^routing:/), item: { text: expect.any(String) } })
  } finally { db.close() }
})

it('holds the prompts owner loop text to the scorer\'s own rules', () => {
  const pointers = repoPointerChecks(root, { scripts: {}, procedures: null, exists: existsSync })
  for (const piece of unitsOf([{ id: 'own', kind: 'charter', label: 'own', source: 'src/prompts-owner.ts', file: 'src/prompts-owner.ts', text: PROMPTS_LOOP, placement: 'run_kind', reaches: ['owner'], scope: {} }])) {
    for (const rule of piece.rules ?? [{ text: piece.text }]) expect(unitClarity({ ...piece, text: rule.text }, pointers), rule.text).toEqual({ emphatic: 0, long: false, negativeOnly: false, broken: [] })
  }
  expect(PROMPTS_LOOP.length).toBeLessThan(1500)
})
