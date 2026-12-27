import type { ReleaseEvidenceView } from './release-evidence'

export interface StageReviewArtifact {
  kind: 'pr' | 'document'
  url?: string
  path?: string
  title: string
  subtitle?: string
}

export interface CarriedTestReport { testedSha?: string; testedAt: number; currentHeadSha?: string }

export type TestCaseResult = 'pass' | 'fail' | 'not_run'
/** A screenshot file: an output path of the task, or host-registered evidence (read through releaseEvidence.read). */
export interface TestReportShot { taskId: string; path: string; evidence?: ReleaseEvidenceView }
export interface TestReportSide { text: string; provenance?: string; shot?: TestReportShot }
export interface TestReportCase {
  id: string
  group: string
  title: string
  result: TestCaseResult
  before?: TestReportSide
  after?: TestReportSide
  /** Why a case was not run, or what evidence is still missing. */
  reason?: string
  /** The producer's own stable name of this case, kept through retitles (docs/review-canvas.md). */
  key?: string
}
export interface TestReport {
  carried?: CarriedTestReport
  previewUrl?: string
  testedSha?: string
  pullRequest?: StageReviewArtifact
  completedAt?: number
  /** The finished stage record these results come from. */
  recordId?: string
  /** Case ids as the stage listed them; `cases` below is sorted for display, which moves with the results. */
  producerOrder?: string[]
  /** Display order: table order = viewer order; not-run cases last. */
  cases: TestReportCase[]
  feedback: string[]
  /** The pages the stage asked for, each with its case ids in order (`canvasPages`, docs/WORKFLOW_RESULTS.md). */
  pages?: Array<{ title: string; key?: string; items: string[] }>
  /** Attachments that are not a case's screenshot (report.md, JSON records). */
  files: Array<{ taskId: string; path: string; name: string }>
  /** Every screenshot comes from host-registered evidence. */
  registered: boolean
}
