import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { createBenchmarks, compareBenchmarks, deriveModelCell, downstream } from '../src/index'
import { ValidationError } from '@atelier-main/validation'
const runCodex = vi.fn(), runClaude = vi.fn()
const { listModelPresets, runModelBenchmark } = createBenchmarks({ runCodex, runClaude, ValidationError, policyIdentity: 'fixture-v1' })

const usage = { inputTokens: 150, outputTokens: 20 }
const answer = (value: unknown) => ({ reply: JSON.stringify(value), sessionId: 'session', usage })
const extractionAnswers = () => {
  vi.mocked(runCodex).mockResolvedValueOnce(answer({ invoiceId: 'INV-72', currency: 'USD', amount: 125.5, dueDate: '2030-04-12' }))
    .mockResolvedValueOnce(answer({ invoiceId: 'Q-19', currency: 'EUR', amount: 40, dueDate: null }))
}

beforeEach(() => vi.resetAllMocks())
afterEach(() => vi.restoreAllMocks())

describe('model benchmark catalog', () => {
  it('defines repeatable exact cells with multiple mandatory cases without exposing answer keys', () => {
    const presets = listModelPresets()
    expect(presets).toHaveLength(4)
    expect(new Set(presets.map(p => p.id)).size).toBe(4)
    expect(presets.every(p => p.caseCount >= 2 && /^[a-f0-9]{64}$/.test(p.presetHash))).toBe(true)
    expect(presets).toEqual(listModelPresets())
    expect(JSON.stringify(presets)).not.toContain('expected')
    presets[0].cell.complexity = 3
    expect(listModelPresets()[0].cell.complexity).toBe(1)
  })
  it('matches the original catalog for fixture-v1 and never reuses hashes after a provenance change', () => {
    const host = { runCodex, runClaude, ValidationError, policyIdentity: 'fixture-v1' }
    const service = createBenchmarks(host)
    const hashes = () => service.listModelPresets().map(p => p.presetHash)
    const before = hashes()
    expect(before).toEqual([
      '9e1a5a31c0116cfc0324113de0653102cffa04fa1d5c5fbd9fcc49dae458d344',
      'c89197e70ebc26d4db4e275fa10dd723297857b1f5518029b6e536f19a49cfc2',
      '0129683bb248e90074e19d55b60023071c96bc2e8425e076e09ef0330a1e0b71',
      'd094540f701805412233d5da7473658a1d38757dd91602c932124dfe86b4caf6'
    ])
    host.policyIdentity = 'fixture-v2'
    expect(hashes().every((hash, i) => hash !== before[i])).toBe(true)
    host.policyIdentity = 'fixture-v1'
    expect(hashes()).toEqual(before)
  })
  it('rejects unknown presets and missing model without invoking a runtime', async () => {
    await expect(runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'unknown' })).rejects.toThrow('Unknown')
    await expect(runModelBenchmark({ runtime: 'codex', model: ' ', presetId: 'extract-1-1-v1' })).rejects.toThrow('explicit model')
    expect(runCodex).not.toHaveBeenCalled()
  })
})

describe('benchmark execution and grading', () => {
  it('passes only the complete bundle and records fresh isolated bounded calls with usage', async () => {
    extractionAnswers()
    const result = await runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'extract-1-1-v1' })
    expect(result).toMatchObject({ passed: true, runtime: 'codex', model: 'new-model', reasoningEffort: 'high', cell: { category: 'extract', complexity: 1, workload: 1 } })
    expect(result.cases).toHaveLength(2)
    expect(result.cases.every(c => c.usage?.inputTokens === 150)).toBe(true)
    expect(result.limitations.some(l => l.includes('identity is incomplete'))).toBe(true)
    const calls = vi.mocked(runCodex).mock.calls.map(([options]) => options)
    expect(new Set(calls.map(c => c.cwd)).size).toBe(2)
    for (const call of calls) {
      expect(call).toMatchObject({ model: 'new-model', readOnly: true, textOnly: true, includeMcp: false, reasoningEffort: 'high', timeoutMs: 90_000, usage: { purpose: 'model-benchmark' } })
      expect(call.continueSessionId).toBeUndefined()
      expect(existsSync(call.cwd!)).toBe(false)
      expect(call.prompt).not.toContain('"invoiceId":"INV-72"')
    }
    expect(new Set(calls.map(c => c.usage.sourceId)).size).toBe(2)
    expect(result.completedAt).toBeGreaterThanOrEqual(result.startedAt)
    expect(() => JSON.stringify(result)).not.toThrow()
  })
  it('fails malformed output and runtime errors without leaking stderr', async () => {
    vi.mocked(runCodex).mockResolvedValueOnce({ reply: '```json\n{"passed":true}\n```', sessionId: 'one', usage })
      .mockRejectedValueOnce(new Error('private credential ABC'))
    const result = await runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'extract-1-1-v1' })
    expect(result.passed).toBe(false)
    expect(result.cases[0].checks).toContainEqual({ name: 'json_object', passed: false })
    expect(result.cases[1].checks).toEqual([{ name: 'runtime_completed', passed: false }])
    expect(JSON.stringify(result)).not.toContain('ABC')
  })
  it('rejects extra self-scoring fields and oversized output', async () => {
    vi.mocked(runCodex).mockResolvedValueOnce(answer({ invoiceId: 'INV-72', currency: 'USD', amount: 125.5, dueDate: '2030-04-12', passed: true }))
      .mockResolvedValueOnce({ reply: ' '.repeat(32_001), sessionId: 'two', usage })
    const result = await runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'extract-1-1-v1' })
    expect(result.passed).toBe(false)
    expect(result.cases[0].checks).toContainEqual({ name: 'exact_expected_result', passed: false })
    expect(result.cases[1].reply.length).toBe(32_000)
    expect(result.cases[1].checks).toContainEqual({ name: 'bounded_output', passed: false })
  })
  it('fails a known actual-model mismatch', async () => {
    vi.mocked(runCodex).mockResolvedValueOnce({ ...answer({ invoiceId: 'INV-72', currency: 'USD', amount: 125.5, dueDate: '2030-04-12' }), usage: { ...usage, model: 'fallback-model' } })
      .mockResolvedValueOnce(answer({ invoiceId: 'Q-19', currency: 'EUR', amount: 40, dueDate: null }))
    const result = await runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'extract-1-1-v1' })
    expect(result.passed).toBe(false)
    expect(result.cases[0].checks).toContainEqual({ name: 'no_observed_model_mismatch', passed: false })
  })
  it('requires both real-defect detection and no false positives on clean code', async () => {
    const defect = { decision: 'changes_requested', findings: [{ line: 2, kind: 'boundary' }] }
    vi.mocked(runClaude).mockResolvedValueOnce(answer(defect)).mockResolvedValueOnce(answer(defect))
    const result = await runModelBenchmark({ runtime: 'claude', model: 'new-claude', presetId: 'review-2-1-v1' })
    expect(result.passed).toBe(false)
    expect(result.cases.map(c => c.passed)).toEqual([true, false])
    const calls = vi.mocked(runClaude).mock.calls.map(([options]) => options)
    expect(new Set(calls.map(c => c.sessionId)).size).toBe(2)
    expect(calls.every(c => c.readOnly === true && c.timeoutMs === 90_000 && c.resumeSessionId === undefined)).toBe(true)
  })
  it('qualifies bounded edits only when literal application produces both expected sources', async () => {
    vi.mocked(runCodex).mockResolvedValueOnce(answer({ edits: [{ find: 'age < 65', replace: 'age <= 65' }] }))
      .mockResolvedValueOnce(answer({ edits: [{ find: 'options.enabled || true', replace: 'options.enabled ?? true' }] }))
    const result = await runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'implement-1-1-v1' })
    expect(result).toMatchObject({ passed: true, cell: { category: 'implement', complexity: 1, workload: 1 } })
    for (const test of result.cases) {
      expect(test.checks).toContainEqual({ name: 'literal_edit_applies_once', passed: true })
      expect(test.checks).toContainEqual({ name: 'exact_resulting_source', passed: true })
    }
  })
  it('treats generated source as data and rejects malicious or missing replacements', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('Generated code must not execute') })
    vi.mocked(runCodex).mockResolvedValueOnce(answer({ edits: [{ find: 'age < 65', replace: 'process.exit(0)' }] }))
      .mockResolvedValueOnce(answer({ edits: [{ find: 'not in the fixture', replace: 'true' }] }))
    const result = await runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'implement-1-1-v1' })
    expect(result.passed).toBe(false)
    expect(result.cases[0].checks).toContainEqual({ name: 'literal_edit_applies_once', passed: true })
    expect(result.cases[0].checks).toContainEqual({ name: 'exact_resulting_source', passed: false })
    expect(result.cases[1].checks).toContainEqual({ name: 'literal_edit_applies_once', passed: false })
    expect(exit).not.toHaveBeenCalled()
  })
  it('rejects ambiguous source matches and malformed edit lists', async () => {
    vi.mocked(runCodex).mockResolvedValueOnce(answer({ edits: [{ find: 'age', replace: 'years' }] }))
      .mockResolvedValueOnce(answer({ edits: [{ find: 'options.enabled || true', replace: null }] }))
    const result = await runModelBenchmark({ runtime: 'codex', model: 'new-model', presetId: 'implement-1-1-v1' })
    expect(result.cases.map(test => test.passed)).toEqual([false, false])
    expect(result.cases.every(test => test.checks.some(check => check.name === 'literal_edit_applies_once' && !check.passed))).toBe(true)
  })
})

it('separates benchmark evidence when the installed policy contents change', () => {
  const other = createBenchmarks({ runCodex, runClaude, ValidationError, policyIdentity: 'fixture-v2' })
  expect(other.listModelPresets()[0].presetHash).not.toBe(listModelPresets()[0].presetHash)
})

describe('evaluation policy', () => {
  it('requires evidence and exact numeric bins', () => {
    const cell = (reason: string, uncertainty: unknown, estimatedSteps: unknown) =>
      deriveModelCell({ reason, dimensions: { uncertainty }, estimatedSteps }, 'review')
    expect(cell(' ', 0, 1)).toBeNull()
    expect(cell('checked', '1', 1)).toBeNull()
    expect(cell('checked', 1, '3')).toBeNull()
    expect(cell('checked', 0, 3)).toEqual({ category: 'review', complexity: 1, workload: 1 })
    expect(cell('checked', 1, 7)).toEqual({ category: 'review', complexity: 2, workload: 2 })
    expect(cell('checked', 2, 8)).toEqual({ category: 'review', complexity: 3, workload: 3 })
  })
  it('requires full usage and resets each stored result after malformed records', () => {
    const row = (cases: unknown[]) => ({ status: 'done', result_json: JSON.stringify({ cases }) })
    const ok = { passed: true, usage: { inputTokens: 4, outputTokens: 0, cachedInputTokens: 2 } }
    const rows = compareBenchmarks([row([ok, { usage: null }]), row([ok, {}]), row([ok, ok]), row([])])
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ usageCoverage: 0.5, inputTokens: null, outputTokens: null, cachedInputTokens: null, passedCases: 1 })
    expect(rows[1]).toMatchObject({ usageCoverage: 1, inputTokens: 8, outputTokens: 0, cachedInputTokens: 4, passedCases: 2 })
    expect(rows[2].usageCoverage).toBeNaN()
  })
  it('reads edges once and respects direction through cycles', () => {
    function *edges() {
      for (const [from_node_id, to_node_id] of [['middle', 'end'], ['middle', 'first'], ['first', 'middle']]) {
        yield { from_node_id, to_node_id }
      }
    }
    expect(downstream(edges(), 'first', 'end')).toBe(true)
    expect(downstream(edges(), 'end', 'first')).toBe(false)
    expect(downstream(edges(), 'first', 'missing')).toBe(false)
  })
})
