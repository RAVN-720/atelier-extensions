/** Optional rescore trigger selection; the host owns the durable queue. */
const INSTRUCTION_FIELDS: Record<string, readonly string[]> = {
  'workflow.nodeUpdate': ['goal', 'role'], 'workflow.update': ['description'], 'project.update': ['description', 'instructions']
}
export function instructionWriteReason(path: string, input: unknown): string | null {
  const fields = INSTRUCTION_FIELDS[path]
  return fields && input && typeof input === 'object' && fields.some(field => Object.hasOwn(input, field)) ? 'instructions_changed' : null
}
