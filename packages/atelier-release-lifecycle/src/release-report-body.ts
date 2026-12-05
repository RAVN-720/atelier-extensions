const EVIDENCE_PREFIX = '\n\n![驗證截圖]('

export function releaseEvidenceEmbed(assetUrl: string): string {
  return `${EVIDENCE_PREFIX}${assetUrl})`
}

/** Saved prose cannot contain image markup. Only the writer appends these evidence embeds. */
export function releaseReportProse(body: string): string {
  const index = body.indexOf(EVIDENCE_PREFIX)
  return index < 0 ? body : body.slice(0, index)
}
