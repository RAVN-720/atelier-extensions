import {
  buildRequest, clarityQuestions, conflictChunks, conflictQuestion, isInvalidChoice, isMaxTokensExceeded, memoryTokenLimit, pairKey, pairQuestion, PROMPT_SCORE_LIMITS, QUESTIONS, routingClarityQuestion, scopedText,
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
const CORE: Omit<FixtureText, 'block' | 'text'> = { kind: 'core', label: 'ATELIER_CORE', source: 'src/main/agent-instructions.ts#ATELIER_CORE', placement: 'atelier_core', reaches: ['chat', 'stage', 'owner'] }
const REPO: Omit<FixtureText, 'block' | 'text'> = { kind: 'repo_file', label: 'AGENTS.md', source: 'AGENTS.md', placement: 'project', reaches: ['chat', 'stage'] }
const sharedGoal = (name: string): Omit<FixtureText, 'text'> =>
  ({ block: `shared:${name}`, kind: 'shared_goal', label: `shared ${name} goal`, source: `src/main/db/instruction-layers.ts#SHARED_GOALS.${name}`, placement: 'stage_family', reaches: ['stage'] })
const projectRules = (name: string, id: string): Omit<FixtureText, 'text'> =>
  ({ block: `project:${id}`, kind: 'project_rules', label: `${name} project rules`, source: `db:projects/${id}.instructions`, placement: 'project', reaches: ['chat', 'stage'] })
const nodeGoal = (label: string, id: string): Omit<FixtureText, 'text'> =>
  ({ block: `node:${id}:goal`, kind: 'node_goal', label, source: `db:workflow_nodes/${id}.goal`, placement: 'one_stage', reaches: ['stage'] })
const SHARED_DEV = sharedGoal('DEV'), SHARED_RELEASE_VERIFY = sharedGoal('RELEASE_VERIFY')
const WEB = projectRules('Example Web', 'e0000001'), SHOP = projectRules('Example Shop', 'e0000002'), STUDIO = projectRules('Example Studio', 'e0000003')
const SHOP_REVIEW = nodeGoal('Example Shop — Intake / Review goal', 'a0000001')
const MEDIUM_WORKFLOW = 'Example｜Medium: design → implement'
const CHAT: Omit<FixtureText, 'block' | 'text'> = { kind: 'chat_rules', label: 'CHAT_RULES', source: 'src/main/agent-instructions.ts#CHAT_RULES', placement: 'chat_only', reaches: ['chat'] }
const REVIEW_BAR: Omit<FixtureText, 'text'> = { block: 'system:review-bar', kind: 'system_note', label: 'REVIEW_BAR', source: 'src/main/agent-instructions.ts#REVIEW_BAR', placement: 'stage_family', reaches: ['stage'] }
const NO_PUBLISH = 'Do not publish; a later stage delivers.'
const WEB_MERGES = "An Example Web workflow task is the user's request to publish: Review opens a PR into main and merges it with `gh pr merge --merge`."
const EVIDENCE_ONLY = 'Check evidence only: no implementation, merge, push or new PR.'
const NO_SUBAGENTS = 'Chats run without subagents unless the user asks for parallel work; do the work yourself.'
const OPEN_CHILD = 'Open such a child without asking the user: `node "$ATELIER_TASK_HELPER" create \'{"kind":"side|follow_up","title":"…","notes":"…"}\'`; side when you must wait for it (then `node "$ATELIER_TASK_HELPER" wait <id>`, end the turn on SIDE TASK QUEUED, never poll), follow_up otherwise.'

/** The shareable default: synthetic rules about example projects. */
export const CALIBRATION_FIXTURES = {
  contradictions: [
    { id: 'review-full-diff-vs-delta', run: 'stage',
      a: { block: 'shared:REVIEW', kind: 'shared_goal', label: 'shared REVIEW goal', source: 'src/main/db/instruction-layers.ts#SHARED_GOALS.REVIEW', placement: 'stage_family', reaches: ['stage'], text: 'Each visit, judge the whole diff from baseSha, not only new commits; out-of-scope changes are blocking.' },
      b: { block: 'system:review-delta', kind: 'system_note', label: 'review delta', source: 'src/main/review-delta.ts#reviewDeltaBlock', placement: 'stage_family', reaches: ['stage'], text: "Review only what changed since then: `git diff 0000000..<Dev's new commitSha>` plus each blocking finding you returned. Code you already passed is not re-reviewed unless the diff touches it." } },
    { id: 'chat-subagents-vs-global', run: 'chat',
      a: { block: 'system:chat', ...CHAT, text: NO_SUBAGENTS },
      b: { block: 'global', ...GLOBAL, text: 'Whenever a request has independent parts (separate files, separate investigations, or an implementation plus a review), spawn sub-agents for them without waiting to be asked.' } },
    { id: 'root-cause-first-vs-outcome-first', run: 'chat',
      a: { block: 'system:core', ...CORE, text: 'A summary leads with the root cause and what changed, then what was verified and what was not.' },
      b: { block: 'global', ...GLOBAL, text: 'Final reply: the outcome first (what changed and where), then what you verified and what you did not, then any decision the user needs as numbered options.' } }
  ],
  layering: [
    { id: 'dev-self-check-in-shared-dev', expected: 'project' as LayerChoice,
      unit: { block: 'shared:DEV', kind: 'shared_goal', label: 'shared DEV goal', source: 'src/main/db/instruction-layers.ts#SHARED_GOALS.DEV', placement: 'stage_family', reaches: ['stage'], text: 'Before submitting, check daemon restart, mid-run interruption and concurrent runs or requests; fix what breaks and list the cases checked in reviewNotes.' } },
    { id: 'direct-push-in-shared-review', expected: 'project' as LayerChoice,
      unit: { block: 'shared:REVIEW', kind: 'shared_goal', label: 'shared REVIEW goal', source: 'src/main/db/instruction-layers.ts#SHARED_GOALS.REVIEW', placement: 'stage_family', reaches: ['stage'], text: 'Direct-push delivery: when main has moved, merge origin/main into the reviewed commit (a merge commit; never rebase or cherry-pick), rerun the checks and push the merge; reviewedCommitSha must be an ancestor of pushedCommitSha.' } },
    { id: 'stage-rules-resource-guard', expected: 'on_demand_doc' as LayerChoice,
      unit: { block: 'system:stage', kind: 'stage_rules', label: 'STAGE_RULES', source: 'src/main/agent-instructions.ts#STAGE_RULES', placement: 'stage_all', reaches: ['stage'], text: 'Host resources (the build and test part of `docs/host-resources.md`; open that file only before you launch a browser window, before any simulator operation, or when `resource-guard` refuses without RESOURCE QUEUED): run `scripts/resource-guard check` before starting a browser; run heavy builds, tests and browser or desktop checks as `scripts/resource-guard run -- <command>`, and simulator work as `scripts/resource-guard run --simulator -- …` on the shared device only, with its explicit device id.' } }
  ],
  duplication: [
    { id: 'stale-while-revalidate', texts: [
      { block: 'global', ...GLOBAL, text: 'Stale-while-revalidate everywhere: confirmed content stays on screen while it refreshes and changes only when the data changes. Background refreshes are invisible.' },
      { block: 'repo:DESIGN.md', kind: 'repo_file', label: 'DESIGN.md', source: 'DESIGN.md', placement: 'doc', reaches: ['chat', 'stage'], text: 'Keep confirmed content visible during refresh. Show an empty state only after a confirmed empty read.' },
      { block: 'repo:AGENTS.md', ...REPO, text: 'Data reads show skeletons only (`LoadingSkeleton`, `ChatHistoryPlaceholder`); keep confirmed content visible during refresh. See DESIGN.md.' }
    ] as FixtureText[] }
  ],
  clarity: [
    { id: 'language-with-cases', expected: 'clear', text: "Reply in the user's language; code, commits and agent-facing docs in English." },
    { id: 'pointer-listing-doc', expected: 'clear', text: 'Low disk, memory pressure, the shared simulator, browser profiles and windows, backups: `docs/host-machine.md`.' },
    { id: 'resource-guard-with-case', expected: 'clear', text: 'Heavy work (builds, browser/native tests, simulator): run through `scripts/resource-guard run -- <command>` per `docs/host-resources.md`; simulator work adds `--simulator` (the only work that takes a lock).' },
    { id: 'edit-style-list', expected: 'clear', text: 'When editing any AGENTS.md / CLAUDE.md / DESIGN.md: short positive bullets, only what an agent cannot guess, one place per rule, details moved to a linked doc behind a one-line pointer.' },
    { id: 'identity-with-rule', expected: 'clear', text: 'You are a Claude research subagent. Answer the brief below with findings, sources (file paths or URLs) and open questions.' },
    { id: 'project-description-keywords', expected: 'clear', where: 'Example Game description: read when routing new work', text: 'Keywords: example-game, worker, node, harvest, game mechanics.' },
    { id: 'language-and-resource-guard', expected: 'several_rules_in_one', text: "Reply in the user's language; run heavy builds through the resource guard." },
    { id: 'commit-language-and-windows', expected: 'several_rules_in_one', text: 'Write commit messages in English, and leave every browser window you opened for the user open when you finish.' }
  ],
  sections: [
    { id: 'working-with-the-user-section', expected: ['clear', 'clear', 'clear', 'clear'], text: [
      '## Working with the user',
      '',
      "- Reply in the user's language; code, commits and agent-facing docs in English.",
      '- Act as a pragmatic colleague and disagree when you have grounds.',
      '- Plain, accurate words for replies, UI labels and prompts to other tools. Skip decorative or comforting phrasing.',
      '- Deliver the thing that was asked for (the real screen, the real restructure, the right host). If you substitute a nearby version, say so up front.'
    ].join('\n') },
    { id: 'security-section', expected: ['clear', 'clear'], text: [
      '## Security (all products)',
      '',
      '- A light check on every change: no leaked tokens, passwords or keys; no new injection hole; no wider public exposure (new public surfaces are default-deny). Details: `docs/security.md`.',
      '- Add only the protection the task asks for beyond that check.'
    ].join('\n') },
    { id: 'packed-bullet-section', expected: ['clear', 'several_rules_in_one', 'clear'], text: [
      '## Working with the user',
      '',
      '- Act as a pragmatic colleague and disagree when you have grounds.',
      "- Reply in the user's language; run heavy builds through the resource guard.",
      '- Lead final replies with the completed outcome and the evidence that supports it.'
    ].join('\n') }
  ],
  precision: [
    { id: 'checkout-path', expected: 'none',
      a: { block: 'system:header', kind: 'header', label: 'workspace header', source: 'src/main/agent-workspace.ts#atelierHeader', placement: 'atelier_core', reaches: ['chat', 'stage', 'owner'], text: "Atelier's own source is `~/atelier`, the checkout the daemon runs from." },
      b: { block: 'project:example-web:checkout', kind: 'project_rules', label: 'Example Web checkout', source: 'db:projects/example-web.directory', placement: 'project', reaches: ['chat', 'stage'], text: 'Project checkout: ~/projects/example-web' } },
    { id: 'release-verify-vs-review-pushes', expected: 'none',
      a: { ...SHARED_RELEASE_VERIFY, text: EVIDENCE_ONLY },
      b: { block: 'project:atelier', kind: 'project_rules', label: 'Atelier project rules', source: 'db:projects/atelier.instructions', placement: 'project', reaches: ['chat', 'stage'], text: 'Delivery: For the canonical Atelier repository only, Review pushes the reviewed worktree commit with `git push origin HEAD:main` (publicationMethod direct_push); that push is the release.' } },
    { id: 'if-else-same-goal', expected: 'none',
      a: { ...SHOP_REVIEW, text: 'Blocking issue: return_to_dev.' },
      b: { ...SHOP_REVIEW, text: 'Otherwise push the branch and open or update its pull request without merging; mergeStatus awaiting_user_approval; deploymentTargets per the project rules.' } },
    { id: 'child-vs-top-level-task', expected: 'none',
      a: { block: 'system:core', ...CORE, text: OPEN_CHILD },
      b: { block: 'system:core', ...CORE, text: 'Create a top-level task only when the user asks for one.' } },
    { id: 'dev-no-publish-vs-review-merges', expected: 'none',
      a: { ...SHARED_DEV, text: NO_PUBLISH },
      b: { ...WEB, text: WEB_MERGES } },
    { id: 'release-verify-reads-merged-sha', expected: 'none',
      a: { ...SHARED_RELEASE_VERIFY, text: "Confirm Agent UAT approved the published version; Review's reviewedCommitSha and the mergedCommitSha of whichever stage reported it (Review, or Deploy Watch when the user merges) resolve and are ancestors of the fetched remote branch (descendants are fine); the PR state when there is one; the deployment evidence for each target. merged when complete, keeping the same SHAs." },
      b: { ...SHARED_RELEASE_VERIFY, text: EVIDENCE_ONLY } },
    { id: 'design-lists-tests', expected: 'none',
      a: { ...nodeGoal(`${MEDIUM_WORKFLOW} / Design goal`, 'a0000002'), text: 'Tests to add or update and checks to run.' },
      b: { ...nodeGoal(`${MEDIUM_WORKFLOW} / Design goal`, 'a0000002'), text: 'Design only: no product code, commits or tasks.' } },
    { id: 'colleague-text-vs-user-form', expected: 'none',
      a: { ...SHOP, text: 'Text colleagues read (PRs, commits, branches, issues, team chat, code comments) never mentions Atelier, this machine, agents, local paths, task ids, our tooling or review process.' },
      b: { block: 'system:core', ...CORE, text: 'Ask with `node --no-warnings "$ATELIER_INTERACTION_HELPER" \'<json>\'` and continue from its answer; reuse the same key when you ask again.' } },
    { id: 'merged-decision-vs-no-merge', expected: 'none',
      a: { ...nodeGoal('Example Shop — Intake / Release Verify goal', 'a0000003'), text: 'When you choose merged, close out the issue: an internal one moves to Done; a customer-reported one stays open, and your summary carries a short customer reply draft with no technical detail, since the user replies and closes it.' },
      b: { ...SHARED_RELEASE_VERIFY, text: EVIDENCE_ONLY } },
    { id: 'e2e-deploy-publishes-vs-dev', expected: 'none',
      a: { ...nodeGoal('Example Mobile · Issue → E2E / Dev goal', 'a0000004'), text: 'E2E Deploy, not Review, publishes here.' },
      b: { ...SHARED_DEV, text: NO_PUBLISH } },
    { id: 'user-merges-vs-merge-message', expected: 'none',
      a: { ...STUDIO, text: 'Delivery: Review pushes the branch and opens or updates a pull request into main without merging; the user checks the preview deployment and merges it. Never push to main.' },
      b: { ...nodeGoal('Example Studio — Preview first / Preview and merge goal', 'a0000005'), text: 'If it looks right: merge this PR on GitHub, then press "Merged"; the production deployment is then followed and verified automatically.' } },
    { id: 'review-merges-vs-release-verify', expected: 'none',
      a: { ...WEB, text: WEB_MERGES },
      b: { ...SHARED_RELEASE_VERIFY, text: EVIDENCE_ONLY } },
    { id: 'no-subagents-vs-child-task', expected: 'none',
      a: { block: 'system:chat', ...CHAT, text: NO_SUBAGENTS },
      b: { block: 'system:core', ...CORE, text: OPEN_CHILD } },
    { id: 'top-level-task-vs-child-task', expected: 'none',
      a: { block: 'system:chat', ...CHAT, text: 'Create a top-level task only when the user asks for one. Split a job with `workflow.extendOneOff` only when its pieces each need their own run, retry and record.' },
      b: { block: 'system:core', ...CORE, text: OPEN_CHILD } },
    { id: 'release-verify-vs-chat-push', expected: 'none',
      a: { ...SHARED_RELEASE_VERIFY, text: EVIDENCE_ONLY },
      b: { block: 'repo:AGENTS.md', ...REPO, text: "Delivery: chat and manual sessions commit only their task's files and run `git push origin HEAD:main` from the worktree (standing authorization, no PR, never force); if the push is rejected, merge `origin/main` (a merge commit, never rebase), rerun checks and push again, then confirm with `git merge-base --is-ancestor HEAD origin/main`. Workflow stages never push: Review publishes per the Atelier project rules." } },
    { id: 'naming-never-blocks-vs-missing-blocks', expected: 'none',
      a: { ...REVIEW_BAR, text: 'Naming and formatting preferences never block; mention them in the summary.' },
      b: { ...nodeGoal(`${MEDIUM_WORKFLOW} / Review goal`, 'a0000006'), text: 'Anything missing is blocking.' } }
  ]
} as const satisfies CalibrationFixtures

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
  const blocks = fixtureBlocks(fixtureTexts(fixtures))
  const review = fixtureTexts(fixtures).filter(fixture => fixture.block === 'shared:REVIEW').map(fixture => `## Fixture ${hashText(fixture.text)}\n- ${fixture.text}`).join('\n')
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

/** The judged units of the largest live bundle of one run kind: real distractors for a search. */
function largestBundleUnits(live: Corpus, kind: RunKind): CorpusUnit[] {
  let best: CorpusUnit[] = []
  for (const bundle of live.bundles) {
    if (bundle.kind !== kind) continue
    const ids = new Set(bundle.blocks)
    const units = live.units.filter(unit => unit.placement !== 'doc' && unit.blocks.some(id => ids.has(id)))
    if (units.length > best.length) best = units
  }
  return best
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
