import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { audit, failureSignals, daemonRead, run, detourSteps } from '../scripts/workflow-friction-audit.mjs'

const now = 1_800_000_000_000
const task = { id: 't', workflowId: 'w', updatedAt: now }
const record = { id: 'r', nodeId: 'n', createdAt: now - 1000, completedAt: now, status: 'done' }
const syntax = (id, executionId = id) => ({ id, executionId, kind: 'command', text: 'python', output: 'SyntaxError: unterminated string literal', exitCode: 1 })
function fixture({ records = [record], tasks = [task], page, steps = [] } = {}) {
  return vi.fn(async (path, input) => {
    if (path === 'efficiency.tokens') return { steps }
    if (path === 'task.list') return tasks
    if (path === 'task.stageRecords') return records
    if (path === 'task.runTranscript') return page?.(input) ?? { messages: [syntax('1'), syntax('2')], startOffset: 0, size: 100 }
    throw Error(`Unexpected mutation: ${path}`)
  })
}

describe('workflow friction evidence', () => {
  it('reads exact-token rework and ranks the top five steps by headline tokens per visit', async () => {
    const call = fixture({ steps: [
      { nodeId: 'low', reworkShare: 0.1, tokensPerVisit: { headline: 10 } },
      { nodeId: 'no-rework', reworkShare: 0, reworkTokenShare: 0, tokensPerVisit: { headline: 1000 } },
      { nodeId: 'token-rework', reworkShare: 0, reworkTokenShare: 0.2, tokensPerVisit: { headline: 60 } },
      { nodeId: 'missing-tokens', reworkShare: 0.1 },
      ...[30, 50, 20, 40].map(headline => ({ nodeId: `step-${headline}`, reworkShare: 0.1, tokensPerVisit: { headline } }))
    ] })
    const { report } = await audit({ call, now })
    expect(call).toHaveBeenCalledWith('efficiency.tokens', { days: 7 })
    expect(report.highCostSteps.map(step => step.nodeId)).toEqual(['token-rework', 'step-50', 'step-40', 'step-30', 'step-20'])
  })

  it('allows exact-token reads through the loopback read boundary, refusing redirects off the host', async () => {
    const request = vi.fn(async (_url, init) => {
      expect(JSON.parse(init.body)).toEqual({ path: 'efficiency.tokens', input: { days: 7 } })
      expect(init.redirect).toBe('error')
      return { ok: true, json: async () => ({ ok: true, result: { steps: [] } }) }
    })
    await expect(daemonRead('efficiency.tokens', { days: 7 }, { env: {}, request })).resolves.toEqual({ steps: [] })
  })

  it('counts final failures, deduplicates lifecycle events and ignores successful log reads and pending commands', () => {
    const messages = [syntax('start', 'a'), { ...syntax('pending'), pending: true },
      { ...syntax('success'), exitCode: 0 }, { kind: 'agent', text: 'SyntaxError:', id: 'prose' },
      { kind: 'status', id: 'parent', children: [syntax('finish', 'a')] }]
    expect(failureSignals(messages)).toEqual([{ executionId: 'a', messageId: 'finish', category: 'command-syntax', remedy: 'script' }])
    expect(failureSignals([syntax('a'), { ...syntax('b', 'a'), exitCode: 0 }])).toEqual([])
  })

  it('joins Claude tool_use with tool_result, without persisting the command or error text', () => {
    const messages = [{ id: '1', executionId: 'a', kind: 'command', text: 'secret-script', pending: true },
      { id: '2', executionId: 'a', kind: 'tool', text: '工具回傳錯誤', output: 'usage: secret-token-123', exitCode: 1 }]
    const signals = failureSignals(messages)
    expect(signals[0].category).toBe('invocation-contract')
    expect(JSON.stringify(signals)).not.toContain('secret')
  })

  it.each([
    ['npm --prefix apps/mobile run typecheck', 'npm error Missing script: "typecheck"'],
    ['npm run typecheck', 'npm ERR! Missing script: "typecheck"'],
    ['npm test -- --unknown', "CACError: Unknown option `--unknown`"],
    ['npm test --unknown', 'npm error unknown option: --unknown'],
    ['npm test -- --unknown', 'error: unknown-option --unknown']
  ])('retains invocation failures from %s as friction', async (text, output) => {
    const messages = ['a', 'b'].map(id => ({ id, executionId: id, kind: 'command', text, output, exitCode: 1 }))
    const { report } = await audit({ call: fixture({ page: () => ({ messages, startOffset: 0 }) }), now })
    expect(report.candidates).toHaveLength(1)
    expect(report.candidates[0]).toMatchObject({ category: 'invocation-contract', remedy: 'step-reference' })
    expect(report.candidates[0].occurrences).toHaveLength(2)
    expect(JSON.stringify(report.candidates)).not.toContain(output)
  })

  it('keeps ordinary assertion and typecheck failures out of invocation friction', () => {
    expect(failureSignals([
      { ...syntax('test'), text: 'npm test', output: 'AssertionError: expected true to be false' },
      { ...syntax('types'), text: 'npm run typecheck', output: "src/main.ts(1,2): error TS2322: Type 'number' is not assignable to type 'string'." },
      { ...syntax('read'), text: 'cat log.txt', output: 'npm error Missing script: "typecheck"', exitCode: 0 }
    ])).toEqual([])
  })

  const kept = { signals: { s: { executionId: 'x', messageId: 'x', category: 'command-syntax', remedy: 'script', taskId: 'old', workflowId: 'w', nodeId: 'n', recordId: 'old', at: now } },
    records: { old: { key: 'k', before: 0, complete: true, day: 0, readAt: now } }, tasks: { old: now - 5 } }
  it.each([
    ['a v2 checkpoint, keeping its evidence and dropping the widened state', 2, kept],
    ['an unknown checkpoint version as a fresh state', 9, { signals: {}, records: {}, tasks: {} }]
  ])('reads %s', async (_name, schemaVersion, expected) => {
    const path = join(await mkdtemp(join(tmpdir(), 'friction-audit-')), 'state.json')
    await writeFile(path, JSON.stringify({ schemaVersion, ...kept, fingerprint: 'f', agentFingerprint: 'a',
      detours: { d: { at: now } }, sequences: { q: { at: now } } }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await expect(run(['--state', path], { call: fixture({ page: () => ({ messages: [], startOffset: 0 }) }), now })).resolves.toBe(0)
      const report = JSON.parse(log.mock.calls[0][0])
      for (const key of ['sequences', 'agentLeads']) expect(report).not.toHaveProperty(key)
      expect(report.detours.candidates).toEqual([])
    } finally { log.mockRestore() }
    const state = JSON.parse(await readFile(path, 'utf8'))
    expect(state.schemaVersion).toBe(1)
    expect(state.signals).toEqual(expected.signals)
    expect(state.records.old).toEqual(expected.records.old)
    expect(state.tasks.old).toBe(expected.tasks.old)
    for (const key of ['detours', 'sequences', 'agentFingerprint']) expect(state).not.toHaveProperty(key)
  })

  it('uses bounded backward transcript pages and resumes without counting the same execution twice', async () => {
    const call = fixture({ page: input => input.before === Number.MAX_SAFE_INTEGER
      ? { messages: [syntax('2')], startOffset: 500, size: 1000 }
      : { messages: [syntax('1'), syntax('2')], startOffset: 0, size: 1000 } })
    const first = await audit({ call, now, maxPages: 1 })
    expect(first.report.candidates).toHaveLength(0)
    expect(first.state.records.r.complete).toBe(false)
    const second = await audit({ call, now, previous: first.state })
    expect(second.report.candidates[0].occurrences).toHaveLength(2)
    expect(call.mock.calls.at(-1)).toEqual(['task.runTranscript', { recordId: 'r', before: 500 }])
    call.mockClear()
    const third = await audit({ call, now, previous: second.state })
    expect(third.report.changed).toBe(false)
    expect(third.report.candidates).toEqual([])
    expect(call.mock.calls.some(([path]) => path === 'task.runTranscript')).toBe(false)
  })

  it('does not relabel resource or credential failures as preventable command errors', async () => {
    const call = fixture({ page: () => ({ startOffset: 0, messages: [
      { ...syntax('1'), output: 'rate limit exceeded' }, { ...syntax('2'), output: 'rate limit exceeded' }
    ] }) })
    const result = await audit({ call, now })
    expect(result.report.candidates[0]).toMatchObject({ category: 'provider-or-resource', remedy: 'investigate-environment' })
  })

  it('does not treat a failed search printing source or its query as a provider failure', () => {
    expect(failureSignals([{ ...syntax('search'), text: 'rg "quota|rate limit" src', output: '    except asyncio.TimeoutError:\n        error = "timeout"\n# rate limit exceeded' }])).toEqual([])
  })

  it('retries only missing reads, preserving evidence and reporting incomplete coverage', async () => {
    let fail = true
    const base = fixture()
    const call = vi.fn(async (path, input) => {
      if (path === 'task.runTranscript' && fail) throw Error('offline')
      return base(path, input)
    })
    const first = await audit({ call, now })
    expect(first.report.coverage.errors).toHaveLength(1)
    expect(first.state.records.r.complete).toBe(false)
    fail = false
    const second = await audit({ call, now, previous: first.state })
    expect(second.report.candidates).toHaveLength(1)
  })

  it('starts a new daily sample at the latest page of an unchanged running record', async () => {
    let day = 1
    const call = fixture({ records: [{ ...record, status: 'running', completedAt: null }],
      page: () => ({ startOffset: 0, messages: day === 1 ? [syntax('1')] : [syntax('1'), syntax('2')] }) })
    const first = await audit({ call, now })
    day++
    const second = await audit({ call, now: now + 86_400_000, previous: first.state })
    expect(call.mock.calls.filter(([path]) => path === 'task.runTranscript').map(([, input]) => input.before)).toEqual([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])
    expect(second.report.candidates[0].occurrences).toHaveLength(2)
  })

  it('rotates task sampling rather than starving older tasks, and observes the page limit', async () => {
    const call = fixture({ tasks: [task, { ...task, id: 'older', updatedAt: now - 100 }] })
    const first = await audit({ call, now, maxTasks: 1, maxPages: 0 })
    expect(first.report.coverage.transcriptPages).toBe(0)
    call.mockClear()
    await audit({ call, now: now + 1, maxTasks: 1, previous: first.state })
    expect(call.mock.calls.find(([path]) => path === 'task.stageRecords')[1].taskId).toBe('older')
  })

  it('rotates unread transcripts after failures without marking their page complete', async () => {
    const base = fixture({ records: [record, { ...record, id: 'healthy' }] })
    const call = vi.fn(async (path, input) => {
      if (path === 'task.runTranscript' && input.recordId === 'r') throw Error('unavailable')
      return base(path, input)
    })
    const first = await audit({ call, now, maxPages: 1 })
    call.mockClear()
    await audit({ call, now: now + 1, maxPages: 1, previous: first.state })
    expect(call.mock.calls.find(([path]) => path === 'task.runTranscript')[1].recordId).toBe('healthy')
    expect(first.state.records.r.complete).toBe(false)
  })

  it('does not let a failing task records read starve other tasks', async () => {
    const base = fixture({ tasks: [task, { ...task, id: 'healthy' }] })
    const call = vi.fn(async (path, input) => {
      if (path === 'task.stageRecords' && input.taskId === 't') throw Error('unavailable')
      return base(path, input)
    })
    const first = await audit({ call, now, maxTasks: 1 })
    call.mockClear()
    await audit({ call, now: now + 1, maxTasks: 1, previous: first.state })
    expect(call.mock.calls.find(([path]) => path === 'task.stageRecords')[1].taskId).toBe('healthy')
  })

  it('never forwards credentials to a remote host or permits mutating procedures', async () => {
    const request = vi.fn()
    await expect(daemonRead('task.list', {}, { env: { ATELIER_URL: 'https://example.com', ATELIER_TOKEN: 'secret' }, request })).rejects.toThrow('loopback')
    for (const path of ['task.retryStage', 'friction.reports']) await expect(daemonRead(path, {}, { request })).rejects.toThrow('not allowed')
    expect(request).not.toHaveBeenCalled()
  })
  const command = (id, text, output = 'found', exitCode = 0) => ({ id, executionId: id, kind: 'command', text, output, exitCode, pending: false })
  const renderLogs = (id, output = '{"logs":[],"hasMore":false}', exitCode = 0) => command(id,
    "python3 - <<'EOF'\nimport urllib.request\nprint(urllib.request.urlopen('https://api.render.com/v1/logs?resource=srv-abc123').read())\nEOF", output, exitCode)
  const awsLogs = id => command(id, '/bin/zsh -lc "cd repo && aws logs filter-log-events --log-group-name /ecs/example-api"', '{"events":[{"message":"found"}]}')
  const transcript = messages => fixture({ tasks: [{ ...task, projectId: 'project' }], page: () => ({ messages, startOffset: 0 }) })

  it.each([
    ['empty then another provider found', () => [renderLogs('a'), awsLogs('b')], true],
    ['not found then another provider found', () => [renderLogs('a', 'HTTP Error 404: Not Found', 1), awsLogs('b')], true],
    ['same provider', () => [renderLogs('a'), renderLogs('b', '{"logs":["found"]}')], false],
    ['earlier provider errored', () => [renderLogs('a', 'HTTP Error 500: Internal Server Error', 1), awsLogs('b')], false],
    ['edit clears the provider chain', () => [renderLogs('a'), command('edit', 'apply_patch patch'), awsLogs('b')], false]
  ])('classifies provider-switch: %s', async (_name, messages, expected) => {
    const { report } = await audit({ call: transcript(messages()), now })
    const candidates = report.detours.candidates.filter(c => c.signals.some(s => s.type === 'provider-switch'))
    expect(candidates).toHaveLength(expected ? 1 : 0)
    if (!expected) return
    expect(candidates[0]).toMatchObject({ taskId: 't', recordId: 'r', nodeId: 'n', projectId: 'project', signal: 'provider-switch' })
    expect(candidates[0].signals).toContainEqual(expect.objectContaining({ type: 'provider-switch', intent: 'logs', providers: ['render', 'aws'] }))
    expect(candidates[0].trace.some(line => line.includes('render/logs') && line.endsWith('empty'))).toBe(true)
    expect(candidates[0].trace.some(line => line.includes('aws/logs') && line.endsWith('ok'))).toBe(true)
  })

  it.each([
    [4, [10, 10, 12, 40], false],
    [5, [10, 10, 12, 12, 40], true],
    [5, [2, 2, 2, 2, 4], false]
  ])('requires a baseline and minimum size for step-count (%i records)', async (_count, counts, expected) => {
    const records = counts.map((_, i) => ({ ...record, id: `r${i}` }))
    const call = fixture({ records, page: ({ recordId }) => ({ startOffset: 0,
      messages: Array.from({ length: counts[Number(recordId.slice(1))] }, (_, i) => command(`${recordId}-${i}`, `echo ${i}`)) }) })
    const { report } = await audit({ call, now, maxPages: 20 })
    const signals = report.detours.candidates.flatMap(c => c.signals).filter(s => s.type === 'step-count')
    expect(signals).toHaveLength(expected ? 1 : 0)
    if (expected) expect(signals[0]).toMatchObject({ toolCalls: 40, median: 12, cellRecords: 5 })
  })

  it.each(['project', 'workflow', 'node'])('keeps %s peer baselines separate', async dimension => {
    const otherTask = { ...task, id: 'other', projectId: dimension === 'project' ? 'other-project' : 'project', workflowId: dimension === 'workflow' ? 'other-workflow' : task.workflowId }
    const call = fixture({ tasks: [{ ...task, projectId: 'project' }, otherTask] })
    call.mockImplementation(async (path, input) => {
      if (path === 'efficiency.tokens') return { steps: [] }
      if (path === 'task.list') return [{ ...task, projectId: 'project' }, otherTask]
      if (path === 'task.stageRecords') return input.taskId === 't'
        ? Array.from({ length: 4 }, (_, i) => ({ ...record, id: `peer${i}` }))
        : [{ ...record, id: 'outlier', nodeId: dimension === 'node' ? 'other-node' : record.nodeId }]
      return { startOffset: 0, messages: Array.from({ length: input.recordId === 'outlier' ? 40 : 10 }, (_, i) => command(`${input.recordId}-${i}`, `echo ${i}`)) }
    })
    const { report } = await audit({ call, now, maxPages: 20 })
    expect(report.detours.candidates.flatMap(c => c.signals).filter(s => s.type === 'step-count')).toEqual([])
  })

  it.each([['edit', 5, true], ['submit', 5, true], ['edit', 4, false], ['none', 5, false]])(
    'compares slow-start only with a complete peer baseline (%s, %i)', async (finish, count, expected) => {
      const records = Array.from({ length: count }, (_, i) => ({ ...record, id: `r${i}` }))
      const call = fixture({ records, page: ({ recordId }) => {
        const length = recordId === `r${count - 1}` ? 30 : 3
        return { startOffset: 0, messages: [
          ...Array.from({ length }, (_, i) => command(`${recordId}-${i}`, `echo ${i}`)),
          ...(finish === 'none' ? [] : [command(`${recordId}-finish`, finish === 'edit' ? 'apply_patch patch' : 'node "$ATELIER_STAGE_RESULT_HELPER"')])
        ] }
      } })
      const { report } = await audit({ call, now, maxPages: 20 })
      const signals = report.detours.candidates.flatMap(c => c.signals).filter(s => s.type === 'slow-start')
      expect(signals).toHaveLength(expected ? 1 : 0)
      if (expected) expect(signals[0]).toMatchObject({ firstEditAt: 30, median: 3, cellRecords: 5 })
    })

  it.each([
    ['shell', 2, false, false], ['shell', 3, false, true], ['shell', 3, true, false], ['claude', 3, false, true],
    ['codex-query', 3, false, false],
    ['codex-query-started', 3, false, false],
    ['claude-query', 3, false, false, undefined],
    ['claude-query', 3, false, false, '…{"query":"SELECT 1"}'],
    ['claude-query', 3, false, false, '{"query":"SELECT'],
    ['claude-query', 3, false, false, 'null'],
    ['claude-query', 3, false, false, '{}'],
    ['claude-query', 3, false, false, '[]'],
    ['claude-read', 3, false, false, undefined],
    ['claude-read', 3, false, false, '…{"file_path":"docs/x.md"}'],
    ['claude-query', 2, false, false, '{"query":"SELECT 1"}'],
    ['claude-query', 3, false, true, '{"query":"SELECT 1"}'],
    ['claude-query', 3, false, false, ['{"query":"SELECT 1"}', '{"query":"SELECT 2"}', '{"query":"SELECT 3"}']]
  ])('counts repeated reads (%s, %i, edited=%s, expected=%s, input=%s)', async (runtime, count, edited, expected, input) => {
      const messages = Array.from({ length: count }, (_, i) => runtime === 'shell'
        ? [command(`read-${i}`, 'cat docs/x.md')]
        : runtime.startsWith('codex')
          ? [...(runtime === 'codex-query-started' ? [{ id: `read-${i}`, kind: 'tool', text: 'postgres.query', output: '{"rows":[]}', pending: true, exitCode: null }] : []),
            { id: `read-${i}`, kind: 'tool', text: 'postgres.query', output: '{"rows":[]}', pending: false, exitCode: 0 }]
          : [{ id: `start-${i}`, executionId: `read-${i}`, kind: 'tool', text: runtime.includes('query') ? 'postgres.query' : 'Read',
            output: runtime === 'claude' ? '{"file_path":"docs/x.md"}' : Array.isArray(input) ? input[i] : input, pending: true },
          { id: `end-${i}`, executionId: `read-${i}`, kind: 'tool', text: '工具結果', output: 'document', exitCode: 0 }]).flat()
      if (edited) messages.splice(2, 0, command('edit', 'apply_patch patch'))
      const { report, state } = await audit({ call: transcript(messages), now })
      const signals = report.detours.candidates.flatMap(c => c.signals).filter(s => s.type === 'repeated-read')
      expect(signals).toHaveLength(expected ? 1 : 0)
      if (expected) expect(signals[0]).toMatchObject({ count: 3 })
      expect(state.records.r.detour.toolCalls).toBe(count + Number(edited))
      if (runtime.includes('query')) {
        expect(detourSteps(messages).every(step => step.provider === 'postgres-mcp' && step.intent === 'db-query')).toBe(true)
      }
    })

  it('retains one repeated-read signal per fingerprint across edit-separated runs', async () => {
    const messages = [0, 1, 2].map(i => command(`before-${i}`, 'cat docs/x.md'))
    messages.push(command('edit', 'apply_patch patch'))
    messages.push(...[0, 1, 2, 3].map(i => command(`after-${i}`, 'cat docs/x.md')))
    const { report } = await audit({ call: transcript(messages), now })
    expect(report.detours.candidates[0].signals.filter(signal => signal.type === 'repeated-read')).toEqual([
      expect.objectContaining({ count: 4, wasted: 3 })
    ])
  })

  it('keeps credentials and raw command arguments out of reports and partial checkpoints', async () => {
    const secrets = ['sk-live-abcdef1234567890', 'hunter2pass', 'ghp_abcdefghijklmnopqrstuvwxyz123456', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZWNyZXQifQ.signature']
    const messages = [command('a', `curl -H 'Authorization: Bearer ${secrets[0]}' 'https://api.render.com/v1/logs?resource=srv-abc123&token=${secrets[2]}'`, '[]'),
      command('b', `psql 'postgres://user:${secrets[1]}@db.x.supabase.co/db'`, '[]'),
      command('c', `aws logs filter-log-events --log-group-name /ecs/example-api --filter-pattern '${secrets[3]}'`, '{"events":["found"]}')]
    for (const startOffset of [0, 20]) {
      const { report, state } = await audit({ call: fixture({ page: () => ({ messages, startOffset }) }), now })
      for (const secret of secrets) expect(JSON.stringify({ report, state })).not.toContain(secret)
      expect(JSON.stringify({ report, state })).not.toContain('Authorization')
      if (startOffset === 0) expect(report.detours.candidates).toHaveLength(1)
    }
  })

  it('joins invocation and result across pages, resumes after errors, and suppresses unchanged reports', async () => {
    let fail = false
    const call = fixture({ page: input => {
      if (fail) throw Error('unavailable')
      return input.before === Number.MAX_SAFE_INTEGER
        ? { messages: [{ id: 'render-result', executionId: 'render', kind: 'tool', text: '工具結果', output: '[]', exitCode: 0 }, awsLogs('aws')], startOffset: 10 }
        : { messages: [{ ...renderLogs('render'), output: undefined, pending: true }], startOffset: 0 }
    } })
    const first = await audit({ call, now, maxPages: 1 })
    expect(first.report.detours.candidates).toEqual([])
    expect(first.report.detours.coverage.accumulatingRecords).toBe(1)
    fail = true
    const failed = await audit({ call, now: now + 1, previous: first.state, maxPages: 1 })
    expect(failed.state.records.r.steps).toEqual(first.state.records.r.steps)
    fail = false
    const second = await audit({ call, now: now + 2, previous: failed.state, maxPages: 1 })
    expect(second.report.detours.candidates).toHaveLength(1)
    expect(second.report.detours.candidates[0]).toMatchObject({ toolCalls: 2, signal: 'provider-switch' })
    expect(second.state.records.r).not.toHaveProperty('steps')
    call.mockClear()
    const third = await audit({ call, now: now + 3, previous: second.state })
    expect(third.report.detours).toMatchObject({ changed: false, candidates: [] })
    expect(call.mock.calls.some(([path]) => path === 'task.runTranscript')).toBe(false)
  })

  it.each([
    ['python3 - <<PY\nPath("x").write_text("private-edit-marker")\nPY', '', 0, 0],
    ['git commit -m fix', '[main abc] fix', 0, 0],
    ['git apply patch.diff', '', 0, 0],
    ['git merge main', 'Already up to date.', 0, null],
    ['git commit -m fix', 'commit failed', 1, null]
  ])('retains edit evidence across split lifecycle pages: %s', async (text, output, exitCode, firstEditAt) => {
    const call = fixture({ page: input => input.before === Number.MAX_SAFE_INTEGER
      ? { startOffset: 10, messages: [{ id: 'end', executionId: 'edit', kind: 'tool', text: '工具結果', output, exitCode }] }
      : { startOffset: 0, messages: [{ ...command('edit', text), pending: true }] } })
    const first = await audit({ call, now })
    // JSON round-trip models interruption and restart from the private checkpoint.
    const second = await audit({ call, now, previous: JSON.parse(JSON.stringify(first.state)) })
    expect(second.state.records.r.detour).toMatchObject({ firstEditAt, toolCalls: 1 })
    expect(JSON.stringify(second.state)).not.toContain('private-edit-marker')
  })

  it('waits for running records to finish and restarts their transcript', async () => {
    const running = { ...record, status: 'running', completedAt: null }
    const first = await audit({ call: fixture({ records: [running], page: () => ({ messages: [renderLogs('a'), awsLogs('b')], startOffset: 10 }) }), now })
    expect(first.report.detours.candidates).toEqual([])
    expect(first.state.records.r).not.toHaveProperty('steps')
    const call = transcript([renderLogs('a'), awsLogs('b')])
    const second = await audit({ call, now, previous: first.state })
    expect(second.report.detours.candidates).toHaveLength(1)
    expect(call).toHaveBeenCalledWith('task.runTranscript', { recordId: 'r', before: Number.MAX_SAFE_INTEGER })
  })

  it('invalidates finalized evidence immediately when a record restarts before its page is sampled', async () => {
    const first = await audit({ call: transcript([renderLogs('a'), awsLogs('b')]), now })
    expect(first.report.detours.candidates).toHaveLength(1)
    const second = await audit({ call: fixture({ records: [{ ...record, status: 'running', completedAt: null }] }), now,
      previous: first.state, maxPages: 0 })
    expect(second.report.detours).toMatchObject({ changed: true, candidates: [], coverage: { analyzedRecords: 0 } })
    expect(second.state.records.r).not.toHaveProperty('detour')
  })

  it.each([
    ['rg render src', 'command', undefined, undefined],
    ['cat docs/render-python-command.md', 'command', 'repo', 'docs'],
    ['aws --profile hunter2pass logs filter-log-events', 'command', 'aws', 'logs'],
    ['gh -R owner/repo run view 123', 'command', 'gh', 'deploy-status'],
    ['aws logs describe-log-groups; railway logs', 'command', undefined, undefined],
    ['gh run view 123', 'command', 'gh', 'deploy-status'],
    ['mcp__railway__get_logs', 'tool', 'railway', 'logs'],
    ['psql "postgres://user:fixture!@host.invalid/db"', 'command', undefined, undefined],
    ['psql "postgres://user:fixture!@db.example.supabase.co/db"', 'command', 'supabase', 'db-query'],
    ['~/.local/bin/agent-resource-guard run -- aws logs describe-log-groups', 'command', 'aws', 'logs'],
    ['python -c "fetch(\'https://api.render.com/v1/logs\'); fetch(\'https://api.vercel.com/logs\')"', 'command', undefined, undefined]
  ])('classifies only explicit provider matches: %s', (text, kind, provider, intent) => {
    expect(detourSteps([{ ...command('a', text), kind }])[0]).toMatchObject({ provider, intent })
  })

  it.each([
    ['rg missing src', '', 1, 'empty'],
    ['cat missing', 'cat: missing: No such file or directory', 1, 'error'],
    ['unknown', 'zsh: command not found: unknown', 127, 'error'],
    ['aws logs describe-log-groups', '{"logs":[],"events":["found"]}', 0, 'ok']
  ])('classifies result outcomes without retaining output: %s', (text, output, exitCode, outcome) => {
    expect(detourSteps([command('a', text, output, exitCode)])[0].outcome).toBe(outcome)
  })

  it('counts main-thread calls once and leaves unresolved calls pending', () => {
    const steps = detourSteps([
      { ...command('a', 'cat docs/x.md'), pending: true },
      { ...command('child', 'cat docs/x.md'), parentExecutionId: 'parent' },
      { id: 'parent', executionId: 'parent', kind: 'subagent', text: 'worker', pending: false },
      { id: 'read-start', executionId: 'read', kind: 'tool', text: 'Read', output: '{"file_path":"docs/x.md"}', pending: true }
    ])
    expect(steps).toHaveLength(3)
    expect(steps[0].outcome).toBe('pending')
    expect(steps[2].outcome).toBe('pending')
  })

  it.each([["rg 'customer.private@example.com' src", 'src'], ["sed -n '/hunter2pass/p' file.txt", 'file.txt'],
    ["rg -e customer.private@example.com docs/x.md", 'docs/x.md'], ["jq '.private.query' data.json", 'data.json']])(
    'fingerprints queries without exposing them as paths: %s', (text, target) => {
      const steps = detourSteps([command('a', text)])
      expect(steps[0].target).toBe(target)
      expect(JSON.stringify(steps)).not.toMatch(/customer.private|hunter2pass|private.query/)
    })

  it('bounds partial checkpoints and counts dropped calls in the finalized record', async () => {
    const call = fixture({ page: ({ before }) => before === Number.MAX_SAFE_INTEGER
      ? { startOffset: 10, messages: Array.from({ length: 2010 }, (_, i) => command(`late${i}`, `echo ${i}`)) }
      : { startOffset: 0, messages: [command('early', 'echo start')] } })
    const first = await audit({ call, now })
    expect(first.state.records.r.steps).toHaveLength(2000)
    expect(first.state.records.r.stepsOverflow).toBe(true)
    const second = await audit({ call, now, previous: first.state })
    expect(second.state.records.r.detour).toMatchObject({ toolCalls: 2011, firstEditAt: null, traceTruncated: true })
    expect(second.state.records.r).not.toHaveProperty('steps')
  })

  it('keeps completed legacy records cached and handles records without transcripts', async () => {
    const call = fixture({ page: () => ({ messages: [] }) })
    const first = await audit({ call, now })
    expect(first.state.records.r.detour.toolCalls).toBe(0)
    delete first.state.records.r.detour
    call.mockClear()
    const second = await audit({ call, now, previous: first.state })
    expect(second.report.detours.coverage.analyzedRecords).toBe(0)
    expect(call.mock.calls.some(([path]) => path === 'task.runTranscript')).toBe(false)
  })

  it.each([
    ['an older classifier', cached => { cached.detourVersion = 1 }, true],
    ['a checkpoint written before versioning', cached => { delete cached.detourVersion }, true],
    ['the current classifier', () => {}, false]
  ])('re-derives a complete detour cached by %s', async (_name, age, reread) => {
    const records = Array.from({ length: 5 }, (_, i) => ({ ...record, id: `r${i}` }))
    const write = command('merge', "python3 - <<'EOF'\nfrom pathlib import Path\nPath('a.ts').write_text('x')\nEOF")
    const call = fixture({ records, page: ({ recordId }) => ({ startOffset: 0, messages: recordId === 'r4'
      ? [write, ...Array.from({ length: 30 }, (_, i) => command(`r4-${i}`, `echo ${i}`)), syntax('s1'), syntax('s2')]
      : [...Array.from({ length: 3 }, (_, i) => command(`${recordId}-${i}`, `echo ${i}`)), command(`${recordId}-edit`, 'apply_patch patch')] }) })
    const first = await audit({ call, now, maxPages: 20 })
    expect(first.state.records.r4.detour.firstEditAt).toBe(0)
    // Models a summary written before shell/interpreter writes counted as edits.
    const previous = JSON.parse(JSON.stringify(first.state))
    previous.records.r4.detour.firstEditAt = 30
    age(previous.records.r4)
    const unread = await audit({ call, now: now + 1, previous: structuredClone(previous), maxTasks: 0 })
    expect(unread.state.records.r4.detour?.firstEditAt).toBe(reread ? undefined : 30)
    call.mockClear()
    const second = await audit({ call, now: now + 1, previous, maxPages: 20 })
    const read = call.mock.calls.filter(([path]) => path === 'task.runTranscript').map(([, input]) => input.recordId)
    expect(read).toEqual(reread ? ['r4'] : [])
    const slowStart = second.report.detours.candidates.flatMap(c => c.signals).filter(s => s.type === 'slow-start')
    expect(slowStart).toHaveLength(reread ? 0 : 1)
    expect(second.state.records.r4.detour.firstEditAt).toBe(reread ? 0 : 30)
    expect(second.state.signals).toEqual(first.state.signals)
    expect(Object.keys(second.state.signals)).toHaveLength(2)
    expect(second.state.tasks).toEqual({ t: now + 1 })
  })

  it('never retains global option values as command heads', () => {
    const steps = detourSteps([command('a', 'aws --profile hunter2pass logs describe-log-groups'),
      command('b', 'npm --unknown hunter2pass'), command('c', 'gh -R private/repo run list')])
    expect(steps.map(step => step.head)).toEqual(['aws logs', 'npm', 'gh run'])
    expect(JSON.stringify(steps)).not.toContain('hunter2pass')
  })

  it.each([['echo hi>out.txt', true], ['echo hi >> "out.txt"', true], ['echo hi >/dev/null', false],
    ['echo hi 2>&1', false], ['echo hi | tee', false], ['echo hi | tee -a out.txt', true], ['python -c "print(3 > 2)"', false],
    ['cat > src/out.txt <<\'EOF\'\nprivate-edit-marker\nEOF', true],
    ['cat <<EOF > src/out.txt\nprivate-edit-marker\nEOF', true],
    ['cat > /dev/null <<EOF\nprivate-edit-marker\nEOF', false],
    ['cat > /tmp/out.txt <<EOF\nprivate-edit-marker\nEOF', false],
    ['cat <<EOF\ngit commit -m fake\nPath("x").write_text("fake")\nEOF', false],
    ['echo ">" out.txt', false], ['cat docs/x.md > /tmp/read.txt', false],
    ['echo hi >> /private/tmp/read.txt', false], ['echo hi > "$TMPDIR/read.txt"', false],
    ['echo hi > "${TMPDIR}/read.txt"', false], ['echo hi > /var/folders/xx/cache', false],
    ['python3 - <<\'PY\'\nfrom pathlib import Path\nPath("src/x.py").write_text("private-edit-marker")\nPY', true],
    ['python - <<PY\nPath("src/x.py").write_bytes(b"private-edit-marker")\nPY', true],
    ['python3 - <<PY\nprint(Path("src/x.py").read_text())\nPY', false],
    ['python3 - <<PY\nprint(3 > 2)\nPY', false],
    ['python3 - <<PY\nPath("x").write_text("unterminated")', false],
    ['python3 -c \'open("x", "w").write("private-edit-marker")\'', true],
    ['python3 -c \'open("x", mode="a").write("private-edit-marker")\'', true],
    ['python3 - <<PY\nopen(p).write(text)\nPY', true],
    ['python3 -c \'print(open("x", "r").read())\'', false],
    ['python3 -c \'from pathlib import Path\nPath("x").write_text("private-edit-marker")\'', true],
    ['node -e \'fs.writeFileSync("x", "private-edit-marker")\'', true],
    ['node <<JS\nfs.writeFile("x", "private-edit-marker", cb)\nJS', true],
    ['node -e \'fs.readFileSync("x")\'', false],
    ['ruby -e \'File.write("x", "private-edit-marker")\'', true],
    ['ruby <<RB\nFile.open("x", "a") { |f| f.write("private-edit-marker") }\nRB', true],
    ['perl -e \'open(my $fh, ">", "x"); print $fh "private-edit-marker"\'', true],
    ['perl <<PL\nopen(my $fh, ">>", "x");\nPL', true],
    ['perl -e \'open(my $fh, "<", "x")\'', false],
    ['cd repo && python3 - <<-PY\n\tPath("x").write_text("private-edit-marker")\n\tPY', true],
    ['bash -lc \'python3 - <<PY\nPath("x").write_text("private-edit-marker")\nPY\'', true],
    ['git -C repo commit -m fix', true], ['git apply patch.diff', true], ['git merge --ff-only origin/main', true],
    ['git commit --dry-run', false], ['git apply --check patch.diff', false], ['git apply --stat patch.diff', false],
    ['git merge --abort', false], ['git diff', false], ['git show HEAD', false],
    ['git merge main', false, 'Already up to date.'], ['git commit -m fix', false, 'nothing to commit', 1]
  ])('recognizes explicit shell writes as the first edit: %s', async (text, edit, output = '', exitCode = 0) => {
    const messages = [command('read', 'cat docs/x.md'), command('a', text, output, exitCode), command('end', 'apply_patch patch')]
    const steps = detourSteps(messages)
    expect(steps[1].edit).toBe(edit)
    expect(steps[0]).toMatchObject({ read: true, edit: false, provider: 'repo', intent: 'docs' })
    const { state } = await audit({ call: fixture({ page: () => ({ messages, startOffset: 0 }) }), now })
    expect(state.records.r.detour.firstEditAt).toBe(edit ? 1 : 2)
    expect(JSON.stringify({ steps, state })).not.toContain('private-edit-marker')
  })

  it('ranks at most ten candidates and limits traces to sixty calls', async () => {
    const records = Array.from({ length: 12 }, (_, i) => ({ ...record, id: `r${String(i).padStart(2, '0')}`, inputTokens: i }))
    const call = fixture({ records, page: ({ recordId }) => ({ startOffset: 0,
      messages: Array.from({ length: 70 }, (_, i) => command(`${recordId}-${i}`, 'cat docs/x.md')) }) })
    const { report } = await audit({ call, now, maxPages: 20 })
    expect(report.detours.candidates).toHaveLength(10)
    expect(report.detours.candidates.map(c => c.recordId)).toEqual(records.slice(2).reverse().map(r => r.id))
    for (const candidate of report.detours.candidates) {
      expect(candidate.trace).toHaveLength(60)
      expect(candidate.traceTruncated).toBe(true)
    }
  })

})
