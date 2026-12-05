export type ModelTaskCategory = 'extract' | 'route' | 'implement' | 'review' | 'diagnose' | 'design' | 'frontend'
export interface ModelTaskCell { category: ModelTaskCategory; complexity: 1 | 2 | 3; workload: 1 | 2 | 3 }
export interface ModelBenchmarkInput { requestId: string; runtime: 'codex' | 'claude'; model: string; presetId: string }
export interface ModelTrialStartInput {
  requestId: string; nodeId: string; candidateBenchmarkId: string; incumbentBenchmarkId: string
  acceptance: { nodeId: string; field: string; pass: string; fail: string[] }
  objective: 'quality' | 'cost' | 'latency'; rationale: string
}
export interface ModelTaskProfileInput { requestId: string; taskId: string; nodeId: string; cell: ModelTaskCell; reason: string }
export interface ModelTrialStopInput { requestId: string; trialId: string; reason: string }
export interface ModelRoutingReport {
  classifierVersion: string
  comparisons: Array<Record<string, unknown>>
  benchmarks: Array<Record<string, unknown>>
  trials: Array<Record<string, unknown>>
  assignments: Array<Record<string, unknown>>
}
