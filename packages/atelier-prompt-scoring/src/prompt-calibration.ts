import audit from './audit.json'
import {
  buildRequest, largestBundleUnits, clarityQuestions, conflictChunks, conflictQuestion, isInvalidChoice, isMaxTokensExceeded, memoryTokenLimit, pairKey, pairQuestion, PROMPT_SCORE_LIMITS, QUESTIONS, routingClarityQuestion, scopedText,
  type ClarityItem, type ConfirmJudge, type ConfirmVerdict, type LayerChoice, type Question, type TokenLimit
} from './prompt-scorer'
import { hashText, sectionHash, normalizeUnit, runBundles, unitsOf, type BlockKind, type Corpus, type CorpusBlock, type CorpusUnit, type Placement, type RunKind } from './prompt-corpus'
import type { Decide } from './contracts'

/**
 * Calibration fixtures: frozen rule texts with known verdicts, so later fixes to the live instructions
 * leave them unchanged. Unit tests score them with a fake `decide`; `promptScore.calibrate` asks Jev and
 * the second judge the same questions, searching each contradiction against a live bundle, and records
 * the cascade's recall. Contradiction, layering and duplication fixtures are known positives; precision
 * fixtures are rule pairs that can be followed together. Clarity fixtures distinguish one rule with cases
 * or a list from rules on unrelated subjects; section fixtures are judged item by item with the section
 * as context, as a score run asks them.
 *
 * The package ships a synthetic set about example projects. A host calibrates against its own audit set
 * when a profile package contributes `calibrationFixtures` for this extension (same shape as
 * CALIBRATION_FIXTURES); see README.md. Protected measurement code (OWNER_METRIC_PATHS).
 */

/** `label`: the live block's label, so a fixture unit's `where` reads as the live one does. */
export interface FixtureText { block: string; kind: BlockKind; label: string; source: string; placement: Placement; reaches: RunKind[]; text: string }
type Verdict = 'clear' | 'several_rules_in_one'
export interface CalibrationFixtures {
  /** `run`: the kind of live bundle whose units are the distractors. */
  contradictions: ReadonlyArray<{ id: string; run: RunKind; a: FixtureText; b: FixtureText }>
  layering: ReadonlyArray<{ id: string; expected: LayerChoice; unit: FixtureText }>
  duplication: ReadonlyArray<{ id: string; texts: ReadonlyArray<FixtureText> }>
  /** `where` selects the project-routing clarity question. */
  clarity: ReadonlyArray<{ id: string; expected: Verdict; text: string; where?: string }>
  /** A whole section in the global file; `expected` holds one verdict per item, in order. */
  sections: ReadonlyArray<{ id: string; expected: ReadonlyArray<Verdict>; text: string }>
  /** Rules that can be followed together; `a` and `b` with the same `block` sit in one block. */
  precision: ReadonlyArray<{ id: string; expected: 'none'; a: FixtureText; b: FixtureText }>
}

const GLOBAL: Omit<FixtureText, 'block' | 'text'> = { kind: 'global_file', label: '~/.codex/AGENTS.md', source: '~/.codex/AGENTS.md', placement: 'global_always', reaches: ['chat', 'stage', 'owner', 'subagent'] }
/** The default corpus is expanded by rust/audit.rs before packaging. */
export const CALIBRATION_FIXTURES = audit as CalibrationFixtures

const FIXTURE_KEYS = ['contradictions', 'layering', 'duplication', 'clarity', 'sections', 'precision'] as const

/**
 * The set to calibrate against: the profile's `calibrationFixtures` when it holds every fixture list,
 * else the shipped synthetic set. Entries are not validated further; a malformed set fails the run.
 */
export function calibrationFixtures(profile: Readonly<Record<string, unknown>> = {}): CalibrationFixtures {
  const candidate = profile.calibrationFixtures as Record<string, unknown> | undefined
  return candidate && typeof candidate === 'object' && FIXTURE_KEYS.every(key => Array.isArray(candidate[key]))
    ? candidate as unknown as CalibrationFixtures
    : CALIBRATION_FIXTURES
}

const fixtureTexts = (fixtures: CalibrationFixtures): FixtureText[] => [
  ...fixtures.contradictions.flatMap(pair => [pair.a, pair.b]),
  ...fixtures.layering.map(item => item.unit),
  ...fixtures.duplication.flatMap(group => group.texts)
]

const REVIEW_NODE = { workflow: 'calibration', node: 'calibration-review' }

/** Each fixture text as one bullet in its block. */
const fixtureHash = (text: string) => sectionHash(normalizeUnit(text), `Fixture ${hashText(text)} [1]`)

function fixtureBlocks(texts: FixtureText[]): Map<string, CorpusBlock> {
  const blocks = new Map<string, CorpusBlock>()
  for (const fixture of texts) {
    const existing = blocks.get(fixture.block)
    if (existing) existing.text += `\n## Fixture ${hashText(fixture.text)}\n- ${fixture.text}`
    else blocks.set(fixture.block, { id: fixture.block, kind: fixture.kind, label: fixture.label, source: fixture.source, file: null, text: `## Fixture ${hashText(fixture.text)}\n- ${fixture.text}`, placement: fixture.placement, reaches: [...fixture.reaches], scope: {} })
  }
  return blocks
}

/**
 * The fixtures as a corpus: each frozen fixture is a separate section in its block. A Review node's goal repeats
 * the shared Review texts and gets the review-delta note, as a live Review stage does.
 */
export function calibrationCorpus(extra: CorpusBlock[] = [], fixtures: CalibrationFixtures = CALIBRATION_FIXTURES): Corpus {
  const texts = fixtureTexts(fixtures), blocks = fixtureBlocks(texts)
  const review = texts.filter(fixture => fixture.block === 'shared:REVIEW').map(fixture => `## Fixture ${hashText(fixture.text)}\n- ${fixture.text}`).join('\n')
  blocks.set(`node:${REVIEW_NODE.node}:goal`, { id: `node:${REVIEW_NODE.node}:goal`, kind: 'node_goal', label: `${REVIEW_NODE.workflow} / Review goal`, source: 'calibration', file: null, text: review, placement: 'stage_family', reaches: ['stage'], scope: { ...REVIEW_NODE } })
  const all = [...blocks.values(), ...extra]
  return { blocks: all, units: unitsOf(all), globalHashes: {}, bundles: runBundles(all, [{ ...REVIEW_NODE, notes: ['system:review-delta'] }], []) }
}

/** A section fixture's live clarity questions, one per item; a count other than its verdicts is a fixture bug. */
function sectionQuestions(fixture: CalibrationFixtures['sections'][number]): ClarityItem[] {
  const block: CorpusBlock = { id: `global:calibration:${fixture.id}`, ...GLOBAL, file: null, text: fixture.text, reaches: [...GLOBAL.reaches], scope: {} }
  const questions = unitsOf([block]).flatMap(clarityQuestions)
  if (questions.length !== fixture.expected.length) throw new Error(`calibration section ${fixture.id} has ${questions.length} items, expected ${fixture.expected.length}`)
  return questions
}

/** Each expected positive as a scorer cache key, for fakes and for the live calibration. */
export function calibrationExpectations(fixtures: CalibrationFixtures = CALIBRATION_FIXTURES) {
  const unit = (text: string) => fixtureHash(text)
  return {
    contradictions: fixtures.contradictions.map(pair => ({ id: pair.id, run: pair.run, key: pairKey(unit(pair.a.text), unit(pair.b.text)), a: pair.a.text, b: pair.b.text })),
    layering: fixtures.layering.map(item => ({ id: item.id, key: unit(item.unit.text), text: item.unit.text, expected: item.expected })),
    duplication: fixtures.duplication.flatMap(group => group.texts.flatMap((a, i) => group.texts.slice(i + 1).map(b => ({ id: group.id, key: pairKey(unit(a.text), unit(b.text)), a: a.text, b: b.text })))),
    clarity: [
      ...fixtures.clarity.map(item => ({ id: item.id, text: item.text, expected: item.expected as string, where: item.where, section: undefined as string | undefined })),
      ...fixtures.sections.flatMap(fixture => sectionQuestions(fixture).map(({ question }, index) =>
        ({ id: `${fixture.id}:${index}`, text: question.item.text, expected: fixture.expected[index] as string, where: question.item.where, section: question.item.section })))
    ],
    precision: fixtures.precision.map(pair => ({ id: pair.id, key: pairKey(unit(pair.a.text), unit(pair.b.text)), a: pair.a.text, b: pair.b.text, expected: pair.expected }))
  }
}

export interface CalibrationResult {
  at: number
  /** Audit contradictions both Jev's pair question and the second judge call `contradicts`. */
  contradictions: { found: number; total: number }
  /** Audit contradictions both judges confirm and the search picks out among live distractors. */
  recall: { found: number; total: number }
  layering: { found: number; total: number }
  duplication: { found: number; total: number }
  /** Clarity fixtures Jev answers with the expected verdict; `failed` lists the ids. */
  clarity: { passed: number; total: number; failed: string[] }
  /** Precision fixtures Jev answers and the cascade does not count as a contradiction; `failed` lists the ids. */
  precision: { passed: number; total: number; failed: string[] }
  /** Below 2 of 3 contradictions, contradiction judging moves to the owner's weekly Claude pass (docs/prompts-owner.md). */
  contradictionJudge: 'jev' | 'weekly_claude_pass'
  /** Jev requests. */
  requests: number
  /** Second judge calls. */
  confirmCalls: number
}

/**
 * Asks Jev every fixture question once, uncached and outside the daily budget, one question per request, then
 * sends every pair Jev calls `contradicts` to the second judge (`confirm`; null confirms nothing), as a score pass
 * does. A contradiction counts toward recall when both judges say `contradicts` and its rule, searched against its
 * partner plus the units of the largest live bundle of its run kind (none without `live`) with the scorer's chunks
 * and remainder chain, picks the partner. A precision fixture passes when Jev answers its pair and the cascade does
 * not count it; the search is not asked, since in a score pass it only nominates pairs for these two judges.
 */
export async function runCalibration(decide: Decide, now = Date.now(), live?: Corpus, tokens: TokenLimit = memoryTokenLimit(), confirm: ConfirmJudge | null = null, fixtures: CalibrationFixtures = CALIBRATION_FIXTURES): Promise<CalibrationResult> {
  const expected = calibrationExpectations(fixtures)
  let requests = 0
  /** The cached-form verdict, null on failure, or `retry` when the learned limit just shrank. */
  const askOne = async (question: Question): Promise<string | null | 'retry'> => {
    const { request, size } = buildRequest([question])
    requests++
    try {
      const verdict = (await decide(request)).q0
      return typeof verdict === 'string' && Object.hasOwn(question.criteria ?? QUESTIONS[question.kind].criteria, verdict) ? question.verdicts?.[verdict] ?? verdict : null
    } catch (error) {
      // An invalid answer is a miss; any other failure aborts the run, so a dropped connection never records low recall.
      if (isInvalidChoice(error)) return null
      if (!isMaxTokensExceeded(error)) throw error
      const before = tokens.get()
      tokens.exceeded(size)
      return tokens.get() < before ? 'retry' : null
    }
  }
  const askUntilSent = async (question: Question) => {
    for (;;) { const verdict = await askOne(question); if (verdict !== 'retry') return verdict }
  }
  const fixtureUnits = new Map(calibrationCorpus([], fixtures).units.map(unit => [unit.hash, unit]))
  const unitOf = (text: string) => fixtureUnits.get(fixtureHash(text)) as CorpusUnit
  // The same pair question a score run asks, scope included.
  const askPair = (a: string, b: string) => askUntilSent(pairQuestion(unitOf(a), unitOf(b)))
  const search = async (rule: CorpusUnit, candidates: CorpusUnit[]): Promise<Set<string>> => {
    const hits = new Set<string>()
    for (let restart = true; restart;) {
      restart = false
      for (const chunk of conflictChunks(rule, candidates, tokens.get())) {
        let found = chunk.filter(unit => hits.has(unit.hash)).length
        for (let remainder = chunk.filter(unit => !hits.has(unit.hash)); remainder.length && found < PROMPT_SCORE_LIMITS.conflictHits;) {
          const verdict = await askOne(conflictQuestion(rule, remainder))
          if (verdict === 'retry') { restart = true; break }
          if (!verdict || !remainder.some(unit => unit.hash === verdict)) break
          hits.add(verdict); found++
          remainder = remainder.filter(unit => unit.hash !== verdict)
        }
        if (restart) break
      }
    }
    return hits
  }
  const recallPairs = []
  for (const pair of expected.contradictions) recallPairs.push({ pair, a: unitOf(pair.a), b: unitOf(pair.b), jev: await askPair(pair.a, pair.b) })
  let layering = 0, duplication = 0
  for (const item of expected.layering) if (await askUntilSent({ kind: 'layer', key: '', item: { text: item.text } }) === item.expected) layering++
  for (const pair of expected.duplication) if (await askPair(pair.a, pair.b) === 'duplicate') duplication++
  const clarityFailed: string[] = []
  for (const item of fixtures.clarity) {
    const question: Question = item.where !== undefined ? routingClarityQuestion('', item.where, item.text) : { kind: 'clarity', key: '', item: { text: item.text } }
    if (await askUntilSent(question) !== item.expected) clarityFailed.push(item.id)
  }
  // A section passes only when every item gets its verdict; a miss names the item.
  let clarityPassed = fixtures.clarity.length - clarityFailed.length
  for (const fixture of fixtures.sections) {
    const missed: string[] = []
    for (const [index, { question }] of sectionQuestions(fixture).entries()) if (await askUntilSent(question) !== fixture.expected[index]) missed.push(`${fixture.id}:${index}`)
    clarityFailed.push(...missed)
    if (!missed.length) clarityPassed++
  }
  const precisionPairs = []
  for (const fixture of fixtures.precision) {
    const units = unitsOf([...fixtureBlocks([fixture.a, fixture.b]).values()])
    const [a, b] = [fixture.a, fixture.b].map(text => units.find(unit => unit.hash === fixtureHash(text.text)) as CorpusUnit)
    precisionPairs.push({ fixture, a, b, jev: await askUntilSent(pairQuestion(a, b)) })
  }

  // The second judge sees each pair Jev flagged, `confirmBatch` at a time; an empty answer aborts the run like a failed request.
  const flagged = [...recallPairs, ...precisionPairs].filter(pair => pair.jev === 'contradicts')
  const confirmed = new Map<object, ConfirmVerdict>()
  let confirmCalls = 0
  for (let start = 0; confirm && start < flagged.length; start += PROMPT_SCORE_LIMITS.confirmBatch) {
    const batch = flagged.slice(start, start + PROMPT_SCORE_LIMITS.confirmBatch)
    confirmCalls++
    const verdicts = await confirm(batch.map((pair, index) => ({ id: `p${index}`, a: scopedText(pair.a), b: scopedText(pair.b) })))
    if (!Object.keys(verdicts).length) throw new Error('second contradiction judge unavailable')
    batch.forEach((pair, index) => { const verdict = verdicts[`p${index}`]; if (verdict) confirmed.set(pair, verdict) })
  }
  const counted = (pair: object) => confirmed.get(pair)?.verdict === 'contradicts'

  let contradictions = 0, recall = 0
  for (const { pair, a, b } of recallPairs.filter(counted)) {
    contradictions++
    const distractors = live ? largestBundleUnits(live, pair.run).filter(unit => unit.hash !== a.hash && unit.hash !== b.hash) : []
    const candidates = [b, ...distractors].sort((x, y) => x.hash.localeCompare(y.hash))
    if ((await search(a, candidates)).has(b.hash)) recall++
  }
  const failed = precisionPairs.filter(pair => pair.jev === null || counted(pair)).map(pair => pair.fixture.id)
  return {
    at: now,
    contradictions: { found: contradictions, total: expected.contradictions.length },
    recall: { found: recall, total: expected.contradictions.length },
    layering: { found: layering, total: expected.layering.length },
    duplication: { found: duplication, total: expected.duplication.length },
    clarity: { passed: clarityPassed, total: fixtures.clarity.length + fixtures.sections.length, failed: clarityFailed },
    precision: { passed: expected.precision.length - failed.length, total: expected.precision.length, failed },
    contradictionJudge: recall >= 2 ? 'jev' : 'weekly_claude_pass',
    requests,
    confirmCalls
  }
}
