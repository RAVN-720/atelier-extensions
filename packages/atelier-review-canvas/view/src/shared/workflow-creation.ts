import { normalizeWorkflowCanvases, type WorkflowCanvasDeclaration } from './workflow-canvas'
import { canonicalCreationInput, CreationInputError, type CreationReply } from './creation'
import type { Workflow, WorkflowNode, WorkflowNodeKind, WorkflowAssigneeType, WorkflowScriptLanguage, WorkflowJoinPolicy } from './contracts/workflows'
import type { ModelEffort, ModelTier } from './contracts/model-settings'
import { isModelEffort, isModelTier } from './model-settings'
import { normalizeJoinPolicy } from './workflow-tokens'

export type WorkflowCreateInput = {
  name: string; icon?: string; description?: string | null
  appliesToAllProjects?: boolean; projectIds?: string[]
}
export type WorkflowNodeCreateInput = {
  canvases?: WorkflowCanvasDeclaration[]
  workflowId: string; name: string; kind?: WorkflowNodeKind; assigneeType?: WorkflowAssigneeType
  model?: string | null; modelTier?: ModelTier | null; effort?: ModelEffort | null; fallbackModel?: string | null
  scriptLanguage?: WorkflowScriptLanguage | null; scriptSource?: string | null; scriptTimeoutSeconds?: number
  joinPolicy?: WorkflowJoinPolicy; role?: string | null; goal?: string | null
  outputSchema?: Record<string, unknown> | null; posX?: number; posY?: number
}
const ownObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object'
  && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)))
const nullableString = (value: unknown) => value === null || typeof value === 'string'
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
const kinds = new Set(['start', 'stage', 'end'])
const assignees = new Set(['human', 'claude', 'codex', 'script'])
const languages = new Set(['typescript', 'python', 'shell'])

/** Match the original writer. Project links are a set; an empty icon asks the
 * database's existing trigger to allocate one, not the renderer to choose it. */
export function workflowCreationProjection(input: WorkflowCreateInput) {
  if (!ownObject(input) || typeof input.name !== 'string') throw new CreationInputError('Workflow name must be a string')
  if (input.icon != null && typeof input.icon !== 'string') throw new CreationInputError('Workflow icon must be a string')
  if (input.description != null && typeof input.description !== 'string') throw new CreationInputError('Workflow description must be a string')
  if (input.appliesToAllProjects != null && typeof input.appliesToAllProjects !== 'boolean') throw new CreationInputError('Workflow project scope must be a boolean')
  if (input.projectIds != null && (!Array.isArray(input.projectIds) || input.projectIds.some(id => typeof id !== 'string'))) throw new CreationInputError('Workflow projects must be identifiers')
  const appliesToAllProjects = input.appliesToAllProjects ?? true
  return { name: input.name, icon: input.icon ?? '', description: input.description ?? null,
    appliesToAllProjects, projectIds: appliesToAllProjects ? [] : [...new Set(input.projectIds ?? [])].sort() }
}

/** The parent is part of the immutable command. Models/scripts are normalized
 * exactly as the existing handler persists them; domain validation stays there. */
export function workflowNodeCreationProjection(input: WorkflowNodeCreateInput) {
  if (!ownObject(input) || typeof input.workflowId !== 'string' || !input.workflowId
    || typeof input.name !== 'string') throw new CreationInputError('A workflow and stage name are required')
  for (const key of ['model', 'fallbackModel', 'scriptLanguage', 'scriptSource', 'role', 'goal'] as const) {
    if (input[key] != null && typeof input[key] !== 'string') throw new CreationInputError(`Stage ${key} must be a string`)
  }
  for (const key of ['posX', 'posY', 'scriptTimeoutSeconds'] as const) {
    if (input[key] != null && !finite(input[key])) throw new CreationInputError(`Stage ${key} must be finite`)
  }
  if (input.effort != null && !isModelEffort(input.effort)) throw new CreationInputError('Stage effort must be low, medium or high')
  if (input.modelTier != null && !isModelTier(input.modelTier)) throw new CreationInputError('Stage modelTier must be main or light')
  const kind = input.kind ?? 'stage', assigneeType = input.assigneeType ?? 'codex'
  if (!kinds.has(kind) || !assignees.has(assigneeType)) throw new CreationInputError('Invalid stage kind or assignee')
  if (input.outputSchema != null && !ownObject(input.outputSchema)) throw new CreationInputError('Output metadata must be an object')
  // Validate JSON shape before a malformed transport reaches persistence.
  canonicalCreationInput(input.outputSchema ?? null)
  const model = kind === 'stage' && (assigneeType === 'codex' || assigneeType === 'claude')
  const script = kind === 'stage' && assigneeType === 'script'
  return {
    workflowId: input.workflowId, name: input.name, kind, assigneeType,
    ...(input.canvases !== undefined ? { canvases: normalizeWorkflowCanvases(input.canvases) } : {}),
    // A tier stores the model its slot holds, so the named one is not part of the command then.
    ...(model && input.modelTier ? { modelTier: input.modelTier } : {}),
    ...(model && input.effort ? { effort: input.effort } : {}),
    model: model && !input.modelTier ? input.model?.trim() || null : null,
    fallbackModel: model ? input.fallbackModel?.trim() || null : null,
    scriptLanguage: script ? input.scriptLanguage ?? 'shell' : null,
    scriptSource: script ? input.scriptSource ?? null : null,
    scriptTimeoutSeconds: script ? input.scriptTimeoutSeconds ?? 1800 : 1800,
    joinPolicy: normalizeJoinPolicy(input.joinPolicy), role: input.role ?? null, goal: input.goal ?? null,
    outputSchema: input.outputSchema ?? null, posX: input.posX ?? 0, posY: input.posY ?? 0
  }
}

function validWorkflow(value: unknown): value is Workflow {
  const row = value as Workflow | null
  return Boolean(ownObject(row) && typeof row.id === 'string' && row.id && typeof row.name === 'string'
    && typeof row.icon === 'string' && row.icon && nullableString(row.description)
    && typeof row.appliesToAllProjects === 'boolean' && Array.isArray(row.projectIds) && row.projectIds.every(id => typeof id === 'string')
    && ['draft', 'active', 'archived'].includes(row.status) && ['library', 'one_off'].includes(row.origin)
    && nullableString(row.ownerTaskId) && nullableString(row.ownerConversationId) && nullableString(row.forkedFromWorkflowId)
    && finite(row.createdAt) && finite(row.updatedAt))
}
function validNode(value: unknown): value is WorkflowNode {
  const row = value as WorkflowNode | null
  return Boolean(ownObject(row) && typeof row.id === 'string' && row.id && typeof row.workflowId === 'string' && row.workflowId
    && typeof row.name === 'string' && kinds.has(row.kind) && assignees.has(row.assigneeType)
    && nullableString(row.model) && nullableString(row.fallbackModel)
    && (row.scriptLanguage === null || languages.has(row.scriptLanguage!)) && nullableString(row.scriptSource)
    && finite(row.scriptTimeoutSeconds) && ['all', 'any'].includes(row.joinPolicy!)
    && nullableString(row.role) && nullableString(row.goal) && (row.outputSchema === null || ownObject(row.outputSchema))
    && finite(row.posX) && finite(row.posY) && finite(row.createdAt) && finite(row.updatedAt))
}

export function validateWorkflowReceipt(reply: CreationReply<Workflow>, input: WorkflowCreateInput): void {
  if (!reply.ok) return
  const accepted = reply.accepted, expected = workflowCreationProjection(input)
  if (!validWorkflow(accepted) || accepted.status !== 'draft' || accepted.origin !== 'library'
    || accepted.ownerTaskId !== null || accepted.ownerConversationId !== null || accepted.forkedFromWorkflowId !== null
    || (expected.icon && accepted.icon !== expected.icon)
    || (reply.current !== null && (!validWorkflow(reply.current) || reply.current.id !== accepted.id))) {
    throw Error('The workflow receipt was incomplete; keep its recovery notice.')
  }
  // Normalize requests, not accepted persisted fields: normalization must not
  // hide an impossible project scope or discard a changed receipt value.
  const actual = { name: accepted.name, icon: expected.icon, description: accepted.description,
    appliesToAllProjects: accepted.appliesToAllProjects, projectIds: [...accepted.projectIds].sort() }
  if (canonicalCreationInput(actual) !== canonicalCreationInput(expected)) throw Error('The workflow receipt belongs to a different draft; keep its recovery notice.')
}

export function validateWorkflowNodeReceipt(reply: CreationReply<WorkflowNode>, input: WorkflowNodeCreateInput): void {
  if (!reply.ok) return
  const accepted = reply.accepted
  if (!validNode(accepted) || (reply.current !== null && (!validNode(reply.current)
    || reply.current.id !== accepted.id || reply.current.workflowId !== accepted.workflowId))) {
    throw Error('The stage receipt was incomplete; keep its recovery notice.')
  }
  const expected = workflowNodeCreationProjection(input)
  const actual = Object.fromEntries((Object.keys(expected) as Array<keyof typeof expected>).map(key => [key, key === 'model' && expected.modelTier ? null : accepted[key]]))
  if (canonicalCreationInput(actual) !== canonicalCreationInput(expected)) {
    throw Error('The stage receipt belongs to a different workflow or draft; keep its recovery notice.')
  }
}
