// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkflowPromptService } from '../src/workflow-prompt-service'
import Database from 'better-sqlite3'
import { fixtureHost, latestCalibration, markPromptScorePending, migratedMemoryDb, notePromptInstructionWrite, snapshotMemoryDb } from './score-host'
import { CALIBRATION_FIXTURES, calibrationCorpus, calibrationExpectations, calibrationFixtures } from '../src/prompt-calibration'
import { unitsOf, type Corpus, type CorpusBlock } from '../src/prompt-corpus'
import { createPromptScoreService } from '../src/prompt-score'
import { estimateTokens, PROMPT_SCORE_LIMITS, VERDICT_VERSIONS, type ConfirmJudge } from '../src/prompt-scorer'
import type { Decide } from '../src/contracts'

const quota = { state: 'ok' }

const MIN = 60_000
/** 2026-11-13 in the fixture host zone (UTC+8). */
const utc8 = (hhmm: string, day = '2026-11-13') => new Date(`${day}T${hhmm}:00+08:00`).getTime()
const pointers = { exists: () => true, npmScript: () => true, procedures: null }

let db: Database.Database
let globals: Record<string, string>
const corpus = vi.fn(async (): Promise<Corpus> => ({ ...calibrationCorpus(), globalHashes: { ...globals } }))
const deps = () => ({ decide: null, confirm: null, corpus, pointers, bundle: { commit: null } })
const runs = () => db.prepare('SELECT trigger, date FROM prompt_score_runs ORDER BY finished_at, rowid').all() as Array<{ trigger: string; date: string }>

const { calibratePromptScore, claudeConfirm, notePromptBundleCommit, promptScoreTick, runPromptScoreNow, tokenLimit } =
  createPromptScoreService(fixtureHost(() => db, { corpus, pointers, quotaBlocked: () => quota.state === 'over_cap' }))

beforeEach(() => {
  db = migratedMemoryDb()
  globals = { '~/.codex/AGENTS.md': 'h1', '~/.claude/CLAUDE.md': 'h2' }
  corpus.mockClear()
  quota.state = 'ok'
  vi.unstubAllEnvs()
})
afterEach(() => { db.close(); vi.unstubAllEnvs() })

describe('triggers', () => {
  it('runs daily from 08:00 in the owner zone, once per day', async () => {
    expect(await promptScoreTick(db, utc8('07:59'), deps())).toBeNull()
    expect(await promptScoreTick(db, utc8('08:00'), deps())).toMatchObject({ trigger: 'daily', date: '2026-11-13' })
    expect(await promptScoreTick(db, utc8('15:00'), deps())).toBeNull()
    await promptScoreTick(db, utc8('08:01', '2026-11-14'), deps())
    expect(runs()).toEqual([{ trigger: 'daily', date: '2026-11-13' }, { trigger: 'daily', date: '2026-11-14' }])
  })

  it('rescores 30 minutes after the last instruction write, and keeps a write seen after the run for the next one', async () => {
    await promptScoreTick(db, utc8('08:00'), deps())
    expect(notePromptInstructionWrite(db, 'workflow.nodeUpdate', { id: 'n', model: 'x' }, utc8('09:00'))).toBe(false)
    expect(notePromptInstructionWrite(db, 'workflow.nodeUpdate', { id: 'n', goal: 'g' }, utc8('09:00'))).toBe(true)
    notePromptInstructionWrite(db, 'project.update', { id: 'p', instructions: 'i' }, utc8('09:20'))
    expect(await promptScoreTick(db, utc8('09:45'), deps())).toBeNull()
    expect(await promptScoreTick(db, utc8('09:50'), deps())).toMatchObject({ trigger: 'instructions_changed' })
    expect(await promptScoreTick(db, utc8('10:30'), deps())).toBeNull()
    notePromptInstructionWrite(db, 'workflow.update', { id: 'w', description: 'd' }, utc8('11:00'))
    expect(await promptScoreTick(db, utc8('11:30'), deps())).toMatchObject({ trigger: 'instructions_changed' })
  })

  it('rescores at once after a self-update whose diff touches a corpus path, and not for other diffs', async () => {
    const changed = vi.fn(async () => ['src/main/owners.ts'])
    await promptScoreTick(db, utc8('08:00'), { ...deps(), bundle: { commit: 'aaaaaaa', repo: '/repo', changedFiles: changed } })
    expect(await promptScoreTick(db, utc8('09:00'), { ...deps(), bundle: { commit: 'bbbbbbb', repo: '/repo', changedFiles: changed } })).toBeNull()
    expect(changed).toHaveBeenCalledWith('/repo', 'aaaaaaa', 'bbbbbbb')
    changed.mockResolvedValueOnce(['src/main/owners.ts', 'src/main/agent-instructions.ts'])
    expect(await promptScoreTick(db, utc8('10:00'), { ...deps(), bundle: { commit: 'ccccccc', repo: '/repo', changedFiles: changed } })).toMatchObject({ trigger: 'self_update' })
    // Unreadable history rescores: unchanged units cost no Jev calls.
    expect(await notePromptBundleCommit(db, utc8('11:00'), { commit: 'ddddddd', repo: '/repo', changedFiles: async () => { throw new Error('bad revision') } })).toBe(true)
  })

  it('records a changed global file on the daily run', async () => {
    await promptScoreTick(db, utc8('08:00'), deps())
    globals['~/.codex/AGENTS.md'] = 'h1-edited'
    expect(await promptScoreTick(db, utc8('08:00', '2026-11-14'), deps())).toMatchObject({ trigger: 'daily,global_files' })
  })

  it('does nothing with ATELIER_PROMPT_SCORE=off', async () => {
    vi.stubEnv('ATELIER_PROMPT_SCORE', 'off')
    markPromptScorePending(db, 'instructions_changed', 0)
    expect(notePromptInstructionWrite(db, 'project.update', { id: 'p', instructions: 'i' }, utc8('08:00'))).toBe(false)
    expect(await promptScoreTick(db, utc8('09:00'), deps())).toBeNull()
    expect(runs()).toEqual([])
  })

  it('pauses ticks for 30 minutes after a failed run', async () => {
    corpus.mockRejectedValueOnce(new Error('checkout unreadable'))
    await expect(promptScoreTick(db, utc8('08:00'), deps())).rejects.toThrow('checkout unreadable')
    expect(await promptScoreTick(db, utc8('08:20'), deps())).toBeNull()
    expect(await promptScoreTick(db, utc8('08:31'), deps())).toMatchObject({ trigger: 'daily' })
  })
})

describe('manual runs', () => {
  it.each(['repo', 'global'] as const)('holds %s rules across repeated outages and a reopened database, then compares the return', async key => {
    const source = key === 'repo' ? 'docs/recovery.md' : '~/.codex/AGENTS.md'
    const make = (state: 'available' | 'unavailable' | 'removed', renamed = false): Corpus => {
      const file = renamed && key === 'global' ? `Mac mini:${source}` : source
      const block: CorpusBlock = { id: 'rules', kind: key === 'repo' ? 'doc' : 'global_file', label: file, source: file, file,
        text: `## Recovery\n- Run the regression tests before publishing.\n${state === 'removed' ? '' : '- Save a timestamped backup before changing the configuration.'}`,
        placement: key === 'repo' ? 'doc' : 'global_always', reaches: ['stage'], scope: {} }
      return { blocks: state === 'unavailable' ? [] : [block], units: state === 'unavailable' ? [] : unitsOf([block]), bundles: [],
        globalHashes: key === 'global' ? { [source]: state === 'unavailable' ? 'unavailable' : state === 'removed' ? 'changed' : 'original' } : {},
        unavailable: state === 'unavailable' ? [{ key, label: source, reason: 'host_unreachable' }] : [] }
    }
    let hour = 8
    const run = (value: Corpus) => runPromptScoreNow(db, `run-${hour}`, utc8(`${String(hour++).padStart(2, '0')}:00`), { ...deps(), corpus: async () => value })
    expect((await run(make('available'))).rulesLost).toBe(0)
    for (let cycle = 0; cycle < 2; cycle++) {
      const missing = await run(make('unavailable'))
      expect(missing.rulesLost).toBe(0)
      expect(missing.trigger).toBe('manual')
      expect(missing.findings.filter(row => row.dimension === 'source_unavailable')).toHaveLength(1)
      const row = db.prepare('SELECT units_json FROM prompt_score_runs WHERE id=?').get(missing.id) as { units_json: string }
      expect(JSON.parse(row.units_json)).toEqual(expect.arrayContaining([expect.objectContaining({ s: expect.stringContaining(source), t: expect.stringContaining('timestamped backup') })]))
      const persisted = snapshotMemoryDb(db)
      db.close()
      db = new Database(persisted)
    }
    const returned = await run(make('available', true))
    expect(returned.rulesLost).toBe(0)
    expect(returned.trigger).toBe('manual')
    await run(make('unavailable'))
    const removed = await run(make('removed', true))
    expect(removed.rulesLost).toBe(1)
    expect(removed.findings).toContainEqual(expect.objectContaining({ dimension: 'rules_lost', source: `${key === 'global' ? 'Mac mini:' : ''}${source}:3` }))
    expect((await run(make('removed', true))).rulesLost).toBe(0)
  })

  it('holds an unreadable global file while counting a different file actually removed on the worker', async () => {
    const files = ['~/.codex/AGENTS.md', '~/.claude/CLAUDE.md']
    const blocks: CorpusBlock[] = files.map((file, i) => ({ id: file, kind: 'global_file', label: file, source: file, file,
      text: i ? '- Save a timestamped backup before changing configuration.' : '- Run regression tests before publishing a release.', placement: 'global_always', reaches: ['stage'], scope: {} }))
    await runPromptScoreNow(db, 'files', utc8('08:00'), { ...deps(), corpus: async () => ({ blocks, units: unitsOf(blocks), bundles: [], globalHashes: Object.fromEntries(files.map(file => [file, 'hash'])) }) })
    const result = await runPromptScoreNow(db, 'too-large', utc8('09:00'), { ...deps(), corpus: async () => ({ blocks: [], units: [], bundles: [],
      globalHashes: { [files[0]]: 'unavailable', [files[1]]: 'missing' }, unavailable: [{ key: 'global', label: files[0], reason: 'too_large', sources: [files[0]] }] }) })
    expect(result.rulesLost).toBe(1)
    expect(result.findings.filter(row => row.dimension === 'rules_lost')[0].source).toBe(`${files[1]}:1`)
    expect(result.trigger).toBe('manual,global_files')
  })

  it('compares global files per host, so a run on another worker loses none of the previous worker\'s rules', async () => {
    const source = '~/.codex/AGENTS.md'
    const rules = {
      backup: '- Save a timestamped backup before changing the configuration.',
      tests: '- Run the regression tests before publishing.',
      review: '- Ask for a second review before merging a schema change.',
      logs: '- Attach the failing log excerpt to every incident note.'
    }
    const make = (host: string, lines: string[] | 'missing', reportHost = true): Corpus => {
      const file = `${host}:${source}`
      const blocks: CorpusBlock[] = lines === 'missing' ? [] : [{ id: 'rules', kind: 'global_file', label: file, source: file, file,
        text: `## Release\n${lines.join('\n')}`, placement: 'global_always', reaches: ['stage'], scope: {} }]
      return { blocks, units: unitsOf(blocks), bundles: [], unavailable: [], ...(reportHost ? { globalHost: host } : {}),
        globalHashes: { [source]: lines === 'missing' ? 'missing' : lines.join('|'), '~/.claude/CLAUDE.md': 'missing' } }
    }
    let hour = 8
    const run = (value: Corpus) => runPromptScoreNow(db, `host-${hour}`, utc8(`${String(hour++).padStart(2, '0')}:00`), { ...deps(), corpus: async () => value })
    const lost = (result: Awaited<ReturnType<typeof run>>) => result.findings.filter(row => row.dimension === 'rules_lost').map(row => row.source)
    const stored = (id: string) => JSON.parse((db.prepare('SELECT units_json FROM prompt_score_runs WHERE id=?').get(id) as { units_json: string }).units_json) as Array<{ s: string; t: string }>

    expect((await run(make('Mac mini', [rules.backup, rules.tests]))).rulesLost).toBe(0)
    const otherHost = await run(make('Studio Laptop', [rules.review, rules.logs]))
    expect(otherHost.rulesLost).toBe(0)
    expect(stored(otherHost.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ s: expect.stringMatching(/^Mac mini:~\/\.codex\/AGENTS\.md:/), t: expect.stringContaining('timestamped backup') }),
      expect.objectContaining({ s: expect.stringMatching(/^Mac mini:~\/\.codex\/AGENTS\.md:/), t: expect.stringContaining('regression tests') })]))
    const persisted = snapshotMemoryDb(db)
    db.close()
    db = new Database(persisted)
    // A host that answered without the files loses only its own previous rules.
    expect((await run(make('Desk PC', 'missing'))).rulesLost).toBe(0)
    const emptied = await run(make('Studio Laptop', 'missing'))
    // The whole section is gone, so its heading is the one finding.
    expect(lost(emptied)).toEqual([`Studio Laptop:${source}:1`])
    // The first host is still compared when it is read again, after other hosts were read in between.
    const removed = await run(make('Mac mini', [rules.tests]))
    expect(removed.rulesLost).toBe(1)
    expect(lost(removed)).toEqual([`Mac mini:${source}:2`])
    expect(removed.findings.find(row => row.dimension === 'rules_lost')?.quote).toContain('timestamped backup')
    expect((await run(make('Mac mini', [rules.tests]))).rulesLost).toBe(0)
    // An older core without globalHost: the read host comes from the block prefix.
    expect((await run(make('Studio Laptop', [rules.review], false))).rulesLost).toBe(0)
    expect((await run(make('Mac mini', [], false))).rulesLost).toBe(1)
  })

  it.each([
    { name: 'legacy host identity', workerIds: [undefined], count: 1 },
    { name: 'distinct workers sharing a name', workerIds: ['worker-a', 'worker-b'], count: 2 },
    { name: 'duplicate reports from one worker', workerIds: ['worker-a', 'worker-a'], count: 1 }
  ])('includes unavailable pointer sources added before scoring: $name', async ({ workerIds, count }) => {
    const empty: Corpus = { blocks: [], units: [], bundles: [], globalHashes: {} }
    const host = fixtureHost(() => db, { corpus: async () => empty, pointers, quotaBlocked: () => false })
    host.pointers = async value => {
      expect(value).toBe(empty)
      value!.unavailable = workerIds.map(workerId => ({ key: 'pointers', label: 'Mac mini paths', reason: 'host_unreachable', host: 'Mac mini', workerId }))
      return pointers
    }
    const service = createPromptScoreService(host)
    const result = await service.runPromptScoreNow(db, 'pointer-outage', utc8('08:00'), { decide: null, confirm: null })
    expect(result.findings.filter(row => row.dimension === 'source_unavailable')).toHaveLength(count)
    expect(result.rulesLost).toBe(0)
    expect(result.scores).not.toHaveProperty('source_unavailable')
  })

  it.each(['before', 'during'] as const)('keeps stored scoring history when policy becomes unavailable %s reading the corpus', async mode => {
    if (mode === 'before') vi.stubEnv('ATELIER_PROMPT_SCORE', 'off')
    await expect(runPromptScoreNow(db, 'removed-policy', utc8('08:00'), { ...deps(), corpus: async () => {
      vi.stubEnv('ATELIER_PROMPT_SCORE', 'off')
      return corpus()
    } })).rejects.toThrow()
    expect(runs()).toEqual([])
  })

  it.each(['ordinary run', 'database reopened', 'concurrent requests', 'interrupted read'].flatMap(mode => [false, true].map(moved => ({ mode, moved }))))('retains sections and detects deletion after $mode (extension move: $moved)', async ({ mode, moved }) => {
    const rules = Array.from({ length: 12 }, (_, i) => `Before checkpoint ${i}, record the deployment result and its recovery instructions.`)
    const make = (text: string, extension = false): Corpus => {
      const block: CorpusBlock = { id: 'rules', kind: 'doc', label: 'Rules', source: 'docs/rules.md', file: 'docs/rules.md', text, placement: 'doc', reaches: ['stage'], scope: {} }
      if (extension) { block.previousSources = [block.source]; block.source = 'extension:fixture/package.json#contributes.chatInstructions[0]'; block.file = null }
      return { blocks: [block], units: unitsOf([block]), bundles: [], globalHashes: {} }
    }
    const original = make(`## Recovery\n- ${rules.join(' ')}`)
    await promptScoreTick(db, utc8('08:00'), { ...deps(), corpus: async () => original })
    const row = db.prepare('SELECT units_json FROM prompt_score_runs').get() as { units_json: string }
    expect(JSON.parse(row.units_json)[0].t).toContain(rules.at(-1))
    const split = make(`## Recovery\n${rules.map(rule => `- ${rule}`).join('\n\n')}`, moved)
    if (mode === 'database reopened') {
      const persisted = snapshotMemoryDb(db)
      db.close()
      db = new Database(persisted)
    }
    if (mode === 'interrupted read') {
      await expect(runPromptScoreNow(db, 'split', utc8('09:00'), { ...deps(), corpus: async () => { throw new Error('read interrupted') } })).rejects.toThrow('read interrupted')
      expect(runs()).toHaveLength(1)
    }
    let release!: (value: Corpus) => void
    const ready = new Promise<Corpus>(resolve => { release = resolve })
    const read = vi.fn(() => ready)
    const first = runPromptScoreNow(db, 'split', utc8('09:00'), { ...deps(), corpus: read })
    const parallel = mode === 'concurrent requests' ? runPromptScoreNow(db, 'split-other', utc8('09:00'), { ...deps(), corpus: read }) : null
    release(split)
    const next = await first
    if (parallel) expect((await parallel).id).toBe(next.id)
    expect(read).toHaveBeenCalledTimes(1)
    expect(runs()).toHaveLength(2)
    expect(next.rulesLost).toBe(0)
    const removed = make(`## Recovery\n${rules.slice(0, -1).map(rule => `- ${rule}`).join('\n\n')}`, moved)
    const last = await runPromptScoreNow(db, 'removed', utc8('10:00'), { ...deps(), corpus: async () => removed })
    expect(last.rulesLost).toBeGreaterThan(0)
    expect(last.findings).toContainEqual(expect.objectContaining({ dimension: 'rules_lost', quote: expect.stringContaining('checkpoint 11') }))
  })

  it('are idempotent by requestId and return a run finished within the last minute', async () => {
    const first = await runPromptScoreNow(db, 'r1', utc8('12:00'), deps())
    expect(await runPromptScoreNow(db, 'r1', utc8('13:00'), deps())).toMatchObject({ id: first.id })
    expect(await runPromptScoreNow(db, 'r2', first.finishedAt + 10_000, deps())).toMatchObject({ id: first.id })
    const later = await runPromptScoreNow(db, 'r3', first.finishedAt + 2 * MIN, deps())
    expect(later.id).not.toBe(first.id)
    expect(later.trigger).toBe('manual')
  })
})

describe('Jev request size', () => {
  /** Refuses requests above `max` estimated tokens; otherwise confirms every pair and picks the first of other criteria. */
  const sized = (max: number) => vi.fn<Decide>(async request => {
    if (estimateTokens(JSON.stringify(request)) > max) throw new Error('Jev API 回應失敗（400 max_tokens_exceeded）')
    return Object.fromEntries(Object.entries(request.questions).map(([id, question]) => [id, 'contradicts' in question.criteria ? 'contradicts' : Object.keys(question.criteria)[0]]))
  })

  it('keeps the limit learned from max_tokens_exceeded across passes, and the next pass packs within it', async () => {
    expect(tokenLimit(db).get()).toBe(PROMPT_SCORE_LIMITS.tokenLimitStart)
    await promptScoreTick(db, utc8('08:00'), { ...deps(), decide: sized(1_500) })
    const learned = tokenLimit(db).get()
    expect(learned).toBeLessThan(PROMPT_SCORE_LIMITS.tokenLimitStart)
    db.prepare('DELETE FROM prompt_judgements').run()
    const next = sized(1_500)
    await promptScoreTick(db, utc8('08:00', '2026-11-14'), { ...deps(), decide: next })
    expect(next).toHaveBeenCalled()
    for (const [request] of next.mock.calls) expect(estimateTokens(JSON.stringify(request))).toBeLessThanOrEqual(learned * PROMPT_SCORE_LIMITS.tokenMargin)
    expect(tokenLimit(db).get()).toBeLessThanOrEqual(learned)
  })

  it('calibrates against the live corpus with the learned limit and records the result', async () => {
    const LIVE = 'Keep each release note to one short paragraph.'
    corpus.mockResolvedValueOnce(calibrationCorpus([{ id: 'global:live', kind: 'global_file', label: 'live', source: 'live', file: null, text: `- ${LIVE}`, placement: 'global_always', reaches: ['chat', 'stage', 'owner', 'subagent'], scope: {} }]))
    const decide = sized(1_500)
    // Confirms the recall contradictions and none of the precision pairs this judge flags too.
    const precision = new Set(calibrationExpectations().precision.flatMap(pair => [pair.a, pair.b]))
    const confirm = vi.fn<ConfirmJudge>(async pairs => Object.fromEntries(pairs.map(pair => [pair.id,
      [...precision].some(text => pair.a.endsWith(text)) ? { verdict: 'compatible', step: '' } : { verdict: 'contradicts', step: 'fixture step' }])))
    const result = await calibratePromptScore(db, decide, utc8('09:00'), { corpus, confirm })
    expect(decide.mock.calls.some(([request]) => Object.values(request.questions).some(question => 'none' in question.criteria && Object.values(question.criteria).some(text => String(text).endsWith(LIVE))))).toBe(true)
    expect(result.requests).toBe(decide.mock.calls.length)
    expect(result.confirmCalls).toBe(confirm.mock.calls.length)
    expect(confirm).toHaveBeenCalled()
    expect(result.precision).toMatchObject({ total: 16, passed: 16 })
    expect(result.clarity).toMatchObject({ total: 11, passed: 8 })
    expect(latestCalibration(db)).toEqual(result)
  })

  it('calibrates against the set a profile contributes, and the shipped set when the profile has none', async () => {
    const own = { ...CALIBRATION_FIXTURES, clarity: CALIBRATION_FIXTURES.clarity.slice(0, 2), sections: [], precision: CALIBRATION_FIXTURES.precision.slice(0, 1) }
    expect(calibrationFixtures({})).toBe(CALIBRATION_FIXTURES)
    expect(calibrationFixtures({ calibrationFixtures: { clarity: [] } })).toBe(CALIBRATION_FIXTURES)
    expect(calibrationFixtures({ calibrationFixtures: own })).toBe(own)
    let profile: Record<string, unknown> = { calibrationFixtures: JSON.parse(JSON.stringify(own)) }
    const service = createPromptScoreService(fixtureHost(() => db, { corpus, pointers, quotaBlocked: () => false }), { profile: () => profile })
    const confirm = vi.fn<ConfirmJudge>(async pairs => Object.fromEntries(pairs.map(pair => [pair.id, { verdict: 'compatible', step: '' }])))
    const mine = await service.calibratePromptScore(db, sized(1_500), utc8('09:00'), { corpus, confirm })
    expect(mine.clarity.total).toBe(2)
    expect(mine.precision.total).toBe(1)
    profile = {}
    const shipped = await service.calibratePromptScore(db, sized(1_500), utc8('09:00'), { corpus, confirm })
    expect(shipped.clarity.total).toBe(11)
    expect(shipped.precision.total).toBe(16)
  })

})

describe('second contradiction judge', () => {
  const PAIRS = [{ id: 'p0', a: 'Always reply in English.', b: 'Always reply in Traditional Chinese.' }]
  const reply = '[{"id":"p0","verdict":"contradicts","step":"Writing the reply"}]'
  const claude = (answer: () => Promise<string>) => vi.fn((_prompt: string) => answer())

  it('passes the contradiction question and reads its verdicts', async () => {
    const run = claude(async () => reply)
    expect(await claudeConfirm(db, utc8('09:00'), run)(PAIRS)).toEqual({ p0: { verdict: 'contradicts', step: 'Writing the reply' } })
    expect(run).toHaveBeenCalledWith(expect.stringContaining('Always reply in English.'))
  })

  it.each([
    ['ATELIER_PROMPT_CONFIRM=off', () => vi.stubEnv('ATELIER_PROMPT_CONFIRM', 'off')],
    ['ATELIER_PROMPT_SCORE=off', () => vi.stubEnv('ATELIER_PROMPT_SCORE', 'off')],
    ['the Claude lane over its quota', () => { quota.state = 'over_cap' }]
  ])('answers nothing and calls nothing with %s', async (_name, arrange) => {
    arrange()
    const run = claude(async () => reply)
    expect(await claudeConfirm(db, utc8('09:00'), run)(PAIRS)).toEqual({})
    expect(run).not.toHaveBeenCalled()
  })

  it('stops after the daily cap of calls, and waits 30 minutes after a failed call', async () => {
    const run = claude(async () => reply)
    const judge = claudeConfirm(db, utc8('09:00'), run)
    for (let i = 0; i < PROMPT_SCORE_LIMITS.confirmCallsPerDay; i++) await judge(PAIRS)
    expect(await judge(PAIRS)).toEqual({})
    expect(run).toHaveBeenCalledTimes(PROMPT_SCORE_LIMITS.confirmCallsPerDay)
    expect(await claudeConfirm(db, utc8('09:00', '2026-11-14'), run)(PAIRS)).toMatchObject({ p0: { verdict: 'contradicts' } })

    const failing = claude(async () => { throw new Error('claude exited 1') })
    expect(await claudeConfirm(db, utc8('10:00', '2026-11-15'), failing)(PAIRS)).toEqual({})
    expect(await claudeConfirm(db, utc8('10:20', '2026-11-15'), run)(PAIRS)).toEqual({})
    expect(await claudeConfirm(db, utc8('10:31', '2026-11-15'), run)(PAIRS)).toMatchObject({ p0: { verdict: 'contradicts' } })
  })
})

describe('verdict cache', () => {
  const kindOf = (criteria: Record<string, unknown>) => 'none' in criteria ? 'conflict' : 'contradicts' in criteria ? 'pair' : 'vague' in criteria ? 'clarity' : 'layer'
  const judge = () => vi.fn<Decide>(async request => Object.fromEntries(Object.entries(request.questions).map(([id, question]) => {
    const kind = kindOf(question.criteria)
    return [id, kind === 'conflict' ? 'none' : kind === 'pair' ? 'consistent' : Object.keys(question.criteria)[0]]
  })))
  const asked = (decide: ReturnType<typeof judge>) => new Set(decide.mock.calls.flatMap(([request]) => Object.values(request.questions).map(question => kindOf(question.criteria))))

  it.each([
    ['clarity rewording', { ...VERDICT_VERSIONS, clarity: 'prompt-scorer-v4' }, ['clarity']],
    ['scope change', { ...VERDICT_VERSIONS, conflict: 'prompt-scorer-v5', conflict_covered: 'prompt-scorer-v5', pair: 'prompt-scorer-v4' }, ['conflict', 'pair']]
  ])('a version bump re-asks only the kinds whose version moved: %s', async (_name, before, kinds) => {
    const first = judge()
    await promptScoreTick(db, utc8('08:00'), { ...deps(), decide: first })
    expect(asked(first)).toEqual(new Set(['conflict', 'pair', 'clarity', 'layer']))
    // Rows written before the bump carry the previous version.
    for (const [kind, version] of Object.entries(before)) db.prepare('UPDATE prompt_judgements SET scorer_version=? WHERE question_kind=?').run(version, kind)
    const next = judge()
    await promptScoreTick(db, utc8('08:00', '2026-11-14'), { ...deps(), decide: next })
    expect(asked(next)).toEqual(new Set(kinds))
  })
})

it('tracks one timer per service and ignores duplicate stops, stale handles and starts after disposal', async () => {
  const { activate } = await import('../src/index')
  const impl: Record<string, any> = {}
  let dispose = () => {}
  vi.useFakeTimers()
  try {
    activate({ features: { register(id, feature) { impl[id] = feature } }, onDispose(fn) { dispose = fn }, profile: () => ({}) })
    const wake = { score() {} }
    const starts = [
      impl['prompt-scoring'].createPromptScoreService({}).startPromptScoreService,
      impl['workflow-prompt-scoring'].createWorkflowPromptService({ promptServiceWake: wake }).startWorkflowPromptService
    ]
    const baseline = vi.getTimerCount()
    for (const start of starts) {
      const stop = start(), duplicate = start()
      expect(start()).toBe(duplicate)
      duplicate()
      expect(vi.getTimerCount()).toBe(baseline + 1)
      stop()
      const current = start()
      stop()
      expect(vi.getTimerCount()).toBe(baseline + 1)
      current()
      expect(vi.getTimerCount()).toBe(baseline)
    }
    for (const start of starts) start()
    wake.score()
    wake.score()
    expect(vi.getTimerCount()).toBe(baseline + 3)
    dispose()
    for (const start of starts) start()
    expect(vi.getTimerCount()).toBe(baseline)
  } finally { dispose(); vi.useRealTimers() }
})

it('expires an idle workflow corpus and cancels pending work on stop', async () => {
  vi.useFakeTimers()
  const corpus = vi.fn(async () => ({}))
  const wake = { score() {} }
  const fixture = {
    instructionCorpus: corpus, ownerDateOf: () => '', active: () => true,
    workflowPromptScoring: () => true, defaultDecide: () => null, promptServiceWake: wake,
    tokenLimit: () => { throw Error('stop after cache') }
  } as unknown as Parameters<typeof createWorkflowPromptService>[0]
  const service = createWorkflowPromptService(fixture)
  const db = { prepare: () => ({ get: () => 1 }) } as unknown as Database.Database
  const pass = (now: number) => expect(service.scorePass(db, now, undefined, [{} as never])).rejects.toThrow('stop after cache')
  const ttl = service.PROMPT_SERVICE.corpusMs
  const baseline = vi.getTimerCount()
  try {
    await pass(0)
    await pass(ttl - 1)
    expect(corpus).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(baseline + 1)
    vi.advanceTimersByTime(ttl)
    expect(vi.getTimerCount()).toBe(baseline)
    await pass(ttl)
    const stop = service.startWorkflowPromptService()
    wake.score()
    wake.score()
    expect(vi.getTimerCount()).toBe(baseline + 3)
    stop()
    expect(vi.getTimerCount()).toBe(baseline)
    const end = service.startWorkflowPromptService()
    await pass(ttl + 1)
    stop()
    await pass(ttl + 2)
    expect(corpus).toHaveBeenCalledTimes(3)
    end()
    expect(vi.getTimerCount()).toBe(baseline)
  } finally { vi.useRealTimers() }
})

it('keeps layer order, first lines and destination fallbacks stable', async () => {
  const { placement } = await import('../src/prompt-scorer')
  const { PROMPT_LAYER_KEYS } = await import('../src/shared/contracts/workflow-prompts')
  for (const [tag, key] of PROMPT_LAYER_KEYS.entries()) {
    for (const picked of [true, false]) for (const workflow of [true, false]) {
      const route = key === 'step' ? (picked ? 1 : workflow ? 0 : 3) : key === 'skill' ? (picked ? 1 : 2)
        : key === 'workflow' ? 3 : key === 'routing' ? 4 : 5
      expect(placement.target(tag, picked, workflow)).toBe(route)
    }
  }
  for (const compact of [true, false]) {
    const limit = compact ? 80 : 160
    for (const first of ['', '文\r', 'x'.repeat(limit), 'y'.repeat(limit - 1) + '🚀']) {
      const expected = first.length > limit ? first.slice(0, limit) + '…' : first
      expect(placement.firstLine(first + '\nignored', compact)).toBe(expected)
      expect(placement.firstLine(first, compact)).toBe(expected)
    }
  }
})
