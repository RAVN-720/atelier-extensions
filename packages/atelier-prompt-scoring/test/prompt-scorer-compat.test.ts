import { expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { instructionCorpus, PLACEMENT_LAYER, PROMPT_LAYERS, unitsOf } from '@atelier-main/prompt-corpus'
import { clarityQuestions, LAYER_CHOICES, NARROWER, QUESTIONS, repoPointerChecks, roleOnly, unitClarity, type QuestionKind } from '../src/prompt-scorer'
import { pointerPaths as corePointerPaths } from '@atelier-main/prompt-scorer'
import { pointerPaths } from '../src/prompt-scorer'
import { migratedMemoryDb } from '@atelier-test/migrated-db'

const root = resolve(process.env.ATELIER_CHECKOUT ?? process.env.ATELIER_CORE_CHECKOUT ?? '../../core')

// Owner charters and the prompts owner's loop text moved to atelier-owner-automation;
// the core corpus only lists them while that extension is enabled.
it('keeps real shared-stage instructions on the generic question', async () => {
  const db = migratedMemoryDb()
  try {
    const live = await instructionCorpus(db, { repoRoot: null, home: '/nonexistent' })
    for (const file of ['src/main/db/instruction-layers.ts']) {
      const rules = live.units.filter(unit => unit.sources.some(source => source.startsWith(file)) && !roleOnly(unit))
      expect(rules.length).toBeGreaterThan(0)
      for (const unit of rules) for (const { question } of clarityQuestions(unit)) expect(question).toMatchObject({ kind: 'clarity', key: expect.not.stringMatching(/^routing:/), item: { text: expect.any(String) } })
    }
  } finally { db.close() }
})

it('mirrors the rows of the layer map in docs/agent-instructions.md', () => {
  const map = readFileSync(join(root, 'docs/agent-instructions.md'), 'utf8')
  const table = map.slice(map.indexOf('| Layer |')).split('\n\n')[0].split('\n').slice(2)
  expect(table.map(row => row.split('|')[1].trim())).toEqual(PROMPT_LAYERS.map(layer => layer.name))
  const keys: string[] = PROMPT_LAYERS.map(layer => layer.key)
  for (const layer of Object.values(PLACEMENT_LAYER)) expect(keys).toContain(layer)
  expect(Object.keys(NARROWER).sort()).toEqual(Object.keys(PLACEMENT_LAYER).sort())
})

it('names every Jev layer choice in the operating doc', () => {
  const doc = readFileSync(join(root, 'docs/prompts-owner.md'), 'utf8')
  for (const choice of Object.keys(LAYER_CHOICES)) expect(doc).toContain(`\`${choice}\``)
})

it('holds the Jev question instructions to the scorer\'s own rules', () => {
const pointers = repoPointerChecks(root, { scripts: {}, procedures: null, exists: existsSync })
const texts = (Object.keys(QUESTIONS) as QuestionKind[]).map(kind => `- ${QUESTIONS[kind].instructions}`)
for (const text of texts) {
  for (const piece of unitsOf([{ id: 'own', kind: 'charter', label: 'own', source: 'src/main/prompts-owner.ts', file: 'src/main/prompts-owner.ts', text, placement: 'run_kind', reaches: ['owner'], scope: {} }])) {
    for (const rule of piece.rules ?? [{ text: piece.text }]) expect(unitClarity({ ...piece, text: rule.text }, pointers), rule.text).toEqual({ emphatic: 0, long: false, negativeOnly: false, broken: [] })
  }
}
})

// Both sides must prepare all paths the extension can ask about, including rule copies.
it.each([
  'Read docs/sources.md before planning.',
  'Read [guide](docs/guide.md#checks) and `scripts/check.ts`.',
  'Read `~/Application Support/guide.md#checks` before planning.',
  'Read </Users/worker/Application Support/guide.md#checks> before planning.'
])('prefetches the same pointer set in core and extension: %s', text => {
  const unit = unitsOf([{ id: 'p', kind: 'project_rules', label: 'project', source: 'db:projects/p.rules', file: null, text, placement: 'project', reaches: ['stage'], scope: { project: 'p' } }])[0]
  expect(corePointerPaths(unit)).toEqual(pointerPaths(unit))
  expect(corePointerPaths({ ...unit, text: 'Section summary.' })).toEqual(pointerPaths(unit))
})
