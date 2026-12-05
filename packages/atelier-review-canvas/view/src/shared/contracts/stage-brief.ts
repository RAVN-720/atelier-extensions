/**
 * Stage brief: a plain-language digest a stage leaves for the user's decision
 * screen, beside its node-specific result. Written in Traditional Chinese for
 * a reader who has not read the code. Optional in every result under the
 * reserved key `brief`; the engine checks it apart from the node schema, the
 * same way it checks `handoff`.
 */

export type StageBriefIssueStatus = 'open' | 'fixed'

export interface StageBriefIssue {
  /** Stable across rounds, e.g. "F6"; a later round reuses the id an earlier round gave the same issue. */
  id?: string
  /** open: still blocks this work. fixed: a review confirmed an earlier issue fixed; a dev stage lists what it fixed. */
  status: StageBriefIssueStatus
  /** One plain sentence naming the problem, without file paths. */
  title: string
  /** 發生什麼: when it happens and what goes wrong. */
  what?: string
  /** 要怎麼修 */
  fix?: string
  /** 審查怎麼確認的: how the reviewer reproduced or checked it. */
  verified?: string
  /** file:line locations, shortest unique path. */
  locations?: string[]
}

export type StageBriefCheckResult = 'pass' | 'fail' | 'not_run'

export interface StageBriefCheck {
  /** What ran, e.g. "前置條件相關測試 510 個". */
  label: string
  result: StageBriefCheckResult
  /** One short line, e.g. which issue a failure belongs to. */
  detail?: string
}

/** pass: inside the bound; fail: a regression; incomplete: not comparable (missing baseline, other ruler); info: listed, never gating. */
export type StageBriefMetricStatus = 'pass' | 'fail' | 'incomplete' | 'info'

export interface StageBriefMetricRow {
  /** Rows sharing a group (e.g. an eval case) are shown under one heading, in order. */
  group?: string
  /** The metric, e.g. "query_success". */
  label: string
  /** What the value is compared with: a baseline run, or the original turn of a replay. */
  baseline?: number | string
  /** The limit the value must stay inside, e.g. "≥ 0.80" or "max 12". */
  bound?: number | string
  value: number | string
  status: StageBriefMetricStatus
  note?: string
}

/** A measured result as a table, e.g. one eval gate. */
export interface StageBriefMetricTable {
  /** e.g. "L1 eval · 受影響案例". */
  title: string
  /** The table's overall result; incomplete is not a pass. */
  verdict?: Exclude<StageBriefMetricStatus, 'info'>
  /** Header of the baseline column and what it was, e.g. "nightly 11/8（merge-base）" or "原本的回覆". */
  baselineLabel?: string
  /** Header of the value column, e.g. "這次" or "重播". Defaults to 這次. */
  valueLabel?: string
  /** Where the numbers came from: the run label, command or report path. */
  source?: string
  rows: StageBriefMetricRow[]
}

export interface StageBrief {
  /** One sentence on where the work stands after this stage. */
  summary?: string
  /**
   * Markdown shown first on the decision screen. Lead with the outcome and key
   * verification, with detail on the original problem or changes as needed.
   */
  overview?: string
  issues?: StageBriefIssue[]
  checks?: StageBriefCheck[]
  /** Measured results, one table per gate or comparison. */
  metrics?: StageBriefMetricTable[]
  /** An outstanding item that affects acceptance or use, or needs user action. */
  notDone?: string[]
}
