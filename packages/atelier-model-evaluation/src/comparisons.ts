import type { ModelBenchmarkResult } from '@atelier-main/model-benchmark-contract'
export function compareBenchmarks(benchmarks: Array<Record<string, unknown>>) {
  const comparisons = benchmarks.filter(b => b.status === 'done' && b.result_json).flatMap(b => {
    try {
    const r = JSON.parse(String(b.result_json)) as ModelBenchmarkResult
    const coverage = r.cases.filter(c => c.usage !== null && c.usage.inputTokens > 0 && Number.isFinite(c.usage.inputTokens) && c.usage.outputTokens >= 0 && Number.isFinite(c.usage.outputTokens)).length / r.cases.length
    const sum = (key: 'inputTokens' | 'outputTokens' | 'cachedInputTokens') => coverage === 1 ? r.cases.reduce((n, c) => n + (c.usage?.[key] ?? 0), 0) : null
    return [{ benchmarkId: b.id, model: r.model, runtime: r.runtime, cell: r.cell, presetHash: r.presetHash,
      qualityPassed: r.passed, passedCases: r.cases.filter(c => c.passed).length, totalCases: r.cases.length,
      elapsedMs: r.completedAt - r.startedAt, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cachedInputTokens: sum('cachedInputTokens'),
      usageCoverage: coverage, limitations: r.limitations, costRank: null }]
    } catch { return [] }
  })
  return comparisons
}
