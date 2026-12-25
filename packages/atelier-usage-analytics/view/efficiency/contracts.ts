export interface CalibrationRow {
  taskId: string
  title: string
  points: number
  calibratedPoints: number
  samples: number
  expected: number
  actual: number
  excess: number
  rework: number
  retry: number
  unclassified: number
  step: string | null
  stepTokens: number
}
export interface DeliveryDay { at: number; points: number; tokens: number; tasks: number; perPoint: number | null }
export interface Calibration {
  eligible: number
  evaluated: number
  actual: number
  expected: number
  baselineWape: number | null
  wape: number | null
  overruns: number
  activeOverruns: number
  activeEvaluated: number
  rows: CalibrationRow[]
  active: CalibrationRow[]
  trend: DeliveryDay[]
}

/** Exact-token efficiency. Cached input is reported separately from the headline. */
export type EfficiencyDays = 7 | 14 | 30
export type EfficiencyDimension = 'tier' | 'lane' | 'model' | 'project'
export type UsageKind = 'stage' | 'subagent' | 'task_chat' | 'user_chat' | 'helper' | 'schedule' | 'owner'
export interface TokenCounts { requests: number; uncachedInput: number; cacheWrite: number; cachedInput: number; output: number; reasoning: number
  /** uncachedInput + output */ headline: number }
export interface ModelTokens { runtime: string; model: string; effort: string | null; tokens: TokenCounts }
export interface EfficiencyGroup { dimension: EfficiencyDimension; key: string; label: string; tasks: number; points: number
  tokens: TokenCounts; headlinePerTask: number | null; pointsPerMTok: number | null; thin: boolean }
export interface EfficiencyStep { workflowId: string; workflowName: string; nodeId: string; nodeName: string; runtime: string
  visits: number; attempts: number; tokensPerVisit: TokenCounts /* averages, rounded */; subagentShare: number
  reworkShare: number | null; reworkTokenShare: number; retryTokenShare: number; unclassifiedTokenShare: number; rejectionRate: number | null
  models: ModelTokens[]; thin: boolean }
/** Same delivered-task/all-time-step population as steps; vector dimensions match model routing. */
export interface EfficiencyStepCell { workflowId: string; workflowName: string; nodeId: string; nodeName: string
  complexity: 1 | 2 | 3 | null; workload: 1 | 2 | 3 | null
  visits: number; tasks: number; tokensPerVisit: TokenCounts /* averages, rounded */
  reworkTokenShare: number; retryTokenShare: number; thin: boolean /* distinct delivered tasks < 5 */ }
export interface EfficiencyStepCellCoverage { visits: number; knownVisits: number; visitShare: number | null
  /** Exact headline tokens before per-visit rounding; cached input is separate, as in steps. */
  tokens: number; knownTokens: number; tokenShare: number | null }
export interface EfficiencyKind { kind: UsageKind; label: string; task: boolean /* counts toward tasks */; tokens: TokenCounts; share: number }
export interface EfficiencyOverhead { kind: UsageKind; label: string; tokens: TokenCounts; share: number }
export interface EfficiencyCoverageCell { date: string; lane: string; sessionTokens: number; attributedTokens: number; coverage: number | null }
export interface EfficiencyCoverage { coverage: number | null; target: 0.98; met: boolean; sessionTokens: number; attributedTokens: number
  unattributed: Array<{ reason: 'ledger_pending' | 'temp_dir' | 'no_atelier_run' | 'before_first_run' | 'missing_attribution'; tokens: number }>
  byLane: Array<{ lane: string; coverage: number | null; sessionTokens: number }>; days: EfficiencyCoverageCell[]
  runTotalTokens: number; scanBacklogBytes: number; scanPending?: boolean; deliveredTasks: number; deliveredTasksScored: number }
export interface EfficiencyReport { calibration?: Calibration; days: EfficiencyDays; from: number; to: number
  totals: { tasksDelivered: number; creditedPoints: number; tokens: TokenCounts; headlinePerTask: number | null; pointsPerMTok: number | null
    /** Work points v2 credited in the window (live work only) and per million headline tokens of the live tasks, covered parents included. */
    pointsV2: number; pointsV2PerMTok: number | null
    firstPassShare: number; reworkTokenShare: number; retryTokenShare: number; unclassifiedTokenShare: number; overheadTokenShare: number | null; models: ModelTokens[] }
  groups: EfficiencyGroup[]; steps: EfficiencyStep[]; stepCells: EfficiencyStepCell[]; stepCellCoverage: EfficiencyStepCellCoverage; kinds: EfficiencyKind[]; overhead: EfficiencyOverhead[]; models: ModelTokens[]; coverage: EfficiencyCoverage }
export interface EfficiencyReportInput { days?: EfficiencyDays }
