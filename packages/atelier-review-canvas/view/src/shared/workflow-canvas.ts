export interface WorkflowCanvasDeclaration {
  key: string
  answerNodeId?: string | null
  gate?: boolean
}

/** Also embedded in the workspace CLI; keep this function self-contained. */
export function normalizeWorkflowCanvases(value: unknown): Required<WorkflowCanvasDeclaration>[] {
  if (!Array.isArray(value) || value.length > 20) throw Error('Canvas declarations must be a list of at most 20 entries')
  const keys = new Set<string>()
  return value.map(row => {
    if (!row || typeof row !== 'object' || typeof row.key !== 'string' || !row.key.trim() || row.key.length > 120
      || keys.has(row.key) || (row.answerNodeId != null && (typeof row.answerNodeId !== 'string' || !row.answerNodeId || row.answerNodeId.length > 200))
      || (row.gate !== undefined && typeof row.gate !== 'boolean')) throw Error('Invalid or duplicate canvas declaration')
    keys.add(row.key)
    return { key: row.key, answerNodeId: row.answerNodeId ?? null, gate: row.gate ?? false }
  }).sort((a, b) => a.key.localeCompare(b.key))
}
