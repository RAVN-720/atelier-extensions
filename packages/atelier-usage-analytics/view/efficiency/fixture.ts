import type { EfficiencyDays, EfficiencyGroup, EfficiencyReport, EfficiencyStep, ModelTokens, TokenCounts } from '@atelier-shared/contracts/efficiency'

const DAY = 86_400_000
const counts = (headline: number, cachedInput = headline * 4, requests = 120): TokenCounts => ({
  requests, uncachedInput: Math.round(headline * 0.8), cacheWrite: Math.round(headline * 0.05), cachedInput,
  output: Math.round(headline * 0.2), reasoning: Math.round(headline * 0.12), headline
})
const models: ModelTokens[] = [
  { runtime: 'codex', model: 'gpt-6.1-sol', effort: 'high', tokens: counts(9_000_000, 60_000_000, 3240) },
  { runtime: 'codex', model: 'gpt-6-luna', effort: 'medium', tokens: counts(3_000_000, 12_000_000, 1820) },
  { runtime: 'claude', model: 'claude-opus-5-5', effort: null, tokens: counts(6_000_000, 20_000_000, 960) }
]

/** Synthetic exact-token report. Cache reads and the two subset columns are never added to headline. */
export function efficiencyReportFixture(days: EfficiencyDays = 14, now = Date.parse('2026-11-05T12:00:00+08:00')): EfficiencyReport {
  const group = (dimension: EfficiencyGroup['dimension'], key: string, label: string, tasks: number, points: number, headline: number): EfficiencyGroup => ({
    dimension, key, label, tasks, points, tokens: counts(headline), headlinePerTask: headline / tasks, pointsPerMTok: points * 1e6 / headline, thin: tasks < 5
  })
  const step = (workflowId: string, workflowName: string, nodeId: string, nodeName: string, visits: number, headline: number, reworkShare: number, reworkTokenShare: number, rejectionRate: number | null): EfficiencyStep => ({
    workflowId, workflowName, nodeId, nodeName, runtime: 'codex', visits, attempts: visits + 2, tokensPerVisit: counts(headline, headline * 3, 32), subagentShare: 0.3,
    reworkShare, reworkTokenShare, retryTokenShare: 0.04, unclassifiedTokenShare: 0, rejectionRate, models: models.slice(0, 2), thin: visits < 5
  })
  const steps = [
    step('wf-medium', '中型流程', 'n-implement', '實作', 13, 350_000, 0.38, 0.41, null),
    step('wf-small', '小型流程', 'n-fix', '處理', 17, 200_000, 0.18, 0.22, null),
    step('wf-medium', '中型流程', 'n-review', '審查', 12, 100_000, 0, 0, 0.42)
  ]
  return {
    days, from: now - days * DAY, to: now,
    totals: { creditedPoints: 118.5, tasksDelivered: 27, tokens: counts(13_500_000, 67_500_000, 4200), headlinePerTask: 500_000, pointsPerMTok: 118.5 / 13.5, pointsV2: 96, pointsV2PerMTok: 96 / 12,
      firstPassShare: 0.72, reworkTokenShare: 0.24, retryTokenShare: 0.04, unclassifiedTokenShare: 0, overheadTokenShare: 0.25, models },
    groups: [
      group('tier', 'small', '小型', 14, 52, 3_500_000), group('tier', 'medium', '中型', 8, 41.5, 5_000_000),
      group('tier', 'large', '大型／前端', 3, 19, 4_000_000), group('tier', 'other', '其他流程', 2, 6, 1_000_000),
      group('lane', 'codex2', 'Codex 2', 23, 80.6, 9_000_000), group('lane', 'claude', 'Claude', 11, 37.9, 4_500_000),
      group('model', 'gpt-6.1-sol', 'gpt-6.1-sol · high', 23, 65.6, 7_500_000), group('model', 'gpt-6-luna', 'gpt-6-luna · medium', 11, 15, 1_500_000),
      group('model', 'claude-opus-5-5', 'claude-opus-5-5', 11, 37.9, 4_500_000),
      group('project', 'p-atelier', 'Atelier', 18, 81, 9_000_000), group('project', 'p-trip', 'Trip', 6, 27.5, 3_500_000), group('project', 'none', '未分專案', 3, 10, 1_000_000)
    ],
    steps,
    stepCells: steps.map(s=>({workflowId:s.workflowId,workflowName:s.workflowName,nodeId:s.nodeId,nodeName:s.nodeName,
      complexity:null,workload:null,visits:s.visits,tasks:4,tokensPerVisit:s.tokensPerVisit,reworkTokenShare:s.reworkTokenShare,retryTokenShare:s.retryTokenShare,thin:true})),
    stepCellCoverage: { visits: 42, knownVisits: 0, visitShare: 0, tokens: 9_150_000, knownTokens: 0, tokenShare: 0 },
    kinds: [
      { kind: 'stage', label: '階段', task: true, tokens: counts(8_100_000), share: 0.45 },
      { kind: 'subagent', label: '子代理', task: true, tokens: counts(4_500_000), share: 0.25 },
      { kind: 'task_chat', label: '任務對話', task: true, tokens: counts(900_000), share: 0.05 },
      { kind: 'user_chat', label: '對話', task: false, tokens: counts(1_800_000), share: 0.1 },
      { kind: 'helper', label: '輔助呼叫', task: false, tokens: counts(1_440_000), share: 0.08 },
      { kind: 'schedule', label: '排程', task: false, tokens: counts(360_000), share: 0.02 },
      { kind: 'owner', label: 'Owner', task: false, tokens: counts(900_000), share: 0.05 }
    ],
    overhead: [
      { kind: 'user_chat', label: '對話', tokens: counts(1_800_000), share: 0.1 },
      { kind: 'owner', label: 'Owner', tokens: counts(900_000), share: 0.05 },
      { kind: 'helper', label: '側錄回覆草稿', tokens: counts(900_000), share: 0.05 },
      { kind: 'helper', label: '任務分流', tokens: counts(540_000), share: 0.03 },
      { kind: 'schedule', label: '排程', tokens: counts(360_000), share: 0.02 }
    ], models,
    coverage: { coverage: 0.987, target: 0.98, met: true, sessionTokens: 18_000_000, attributedTokens: 17_766_000,
      unattributed: [{ reason: 'temp_dir', tokens: 234_000 }],
      byLane: [{ lane: 'codex2', coverage: 0.996, sessionTokens: 12_000_000 }, { lane: 'claude', coverage: 1, sessionTokens: 6_000_000 }],
      days: [], runTotalTokens: 150_000, scanBacklogBytes: 0, deliveredTasks: 29, deliveredTasksScored: 27 }
  }
}
