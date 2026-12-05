/** Host-validated screenshot metadata. Agent stage output is never this authority. */
export interface ReleaseEvidenceView {
  id: string
  taskId: string
  visitId: string
  recordId: string
  reviewRecordId: string
  canonicalRepo: string
  pullRequestUrl: string
  headSha: string
  /** Actual version captured; production may be a descendant of the PR head. */
  testedSha: string
  environment: 'preview' | 'production' | 'local'
  scenario: string
  result: 'pass' | 'fail' | 'blocked'
  capturedAt: number
  sha256: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  width: number
  height: number
  bytes: number
  sourceUrl: string
  redaction: string
  relevance: string
  error?: string
}
export interface ReleaseEvidenceReceipt extends ReleaseEvidenceView { path: string }
