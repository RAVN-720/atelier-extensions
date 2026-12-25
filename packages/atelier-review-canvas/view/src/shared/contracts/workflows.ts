import type { WorkflowCanvasDeclaration } from '../workflow-canvas'
import type { ModelEffort, ModelTier } from './model-settings'
import type { LocalizedTexts } from '../../../../../../view-ui/localized-text'
import type { Project } from './projects'
import type { TaskComplexityAssessment } from './tasks'

/** Join semantics of a stage: wait for every dependency, or for the first. */
export type WorkflowJoinPolicy = 'all' | 'any'

// ─── Workflows (graph FSM) ───────────────────────────

export type WorkflowStatus = 'draft' | 'active' | 'archived'

export type WorkflowNodeKind = 'start' | 'stage' | 'end'

/** Agent CLIs and scripts auto-run the stage; human waits for the user. */
export type WorkflowAssigneeType = 'human' | 'claude' | 'codex' | 'script'

export type WorkflowScriptLanguage = 'typescript' | 'python' | 'shell'

/**
 * 'library' workflows are the reusable ones the picker lists. 'one_off'
 * workflows belong to the task or conversation that spawned them: an agent
 * extended its own work into stages, so the shape is hidden from everyone
 * else until someone saves it back to the library.
 */
export type WorkflowOrigin = 'library' | 'one_off'

export interface Workflow extends LocalizedTexts {
  /** Optional only for older cached snapshots. Persisted workflows always have a unique icon. */
  icon?: string
  id: string
  name: string
  description: string | null
  appliesToAllProjects: boolean
  projectIds: string[]
  status: WorkflowStatus
  origin: WorkflowOrigin
  ownerTaskId: string | null
  ownerConversationId: string | null
  forkedFromWorkflowId: string | null
  createdAt: number
  updatedAt: number
}

/** One stage an agent wants spliced into its own run. */
export interface WorkflowExtensionStage {
  canvases?: WorkflowCanvasDeclaration[]
  name: string
  assigneeType?: WorkflowAssigneeType
  model?: string | null
  /** 主力 or 輕量 of the stage's runtime; leave both out for the runtime's default. */
  modelTier?: ModelTier | null
  role?: string | null
  goal?: string | null
  outputSchema?: Record<string, unknown> | null
  /**
   * Stable references to the stages this one waits for: a 1-based index into
   * the same `stages` array, or another stage's name. Omitting it keeps the
   * chain linear (the previous stage); an explicit empty array makes this a
   * parallel root that starts as soon as the extension lands.
   */
  dependsOn?: Array<string | number> | null
  /** Wait for every dependency (default) or start on the first one. */
  joinPolicy?: WorkflowJoinPolicy | null
}

/**
 * Recorded on the task when the extension arrives while a stage is still
 * running. The engine applies it at the next safe boundary.
 */
export interface PendingWorkflowExtension {
  stages: WorkflowExtensionStage[]
  /** Stage the agent was on when it asked; used only for the audit trail. */
  requestedAtNodeId: string | null
  requestedAt: number
  reason: string | null
}

export interface ExtendOneOffResult {
  /** null when the plan belongs to, and is executed inside, the current chat. */
  taskId: string | null
  /** Set when the one-off exists already; null when the splice is queued. */
  workflowId: string | null
  /** true = queued on the running task, applied at the next stage boundary. */
  pending: boolean
  stageCount: number
}

export interface AutoTaskRouteInput {
  text: string
  images?: Array<{ name: string; dataBase64: string }>
  projects: Array<Pick<Project, 'id' | 'name' | 'description' | 'lastTaskAt'>>
  workflows: Array<Pick<Workflow, 'id' | 'name' | 'description' | 'appliesToAllProjects' | 'projectIds' | 'status'>>
}

export interface AutoTaskRouteResult {
  projectId: string | null
  workflowId: string | null
  /** The model that answered. */
  model: string
  complexity: TaskComplexityAssessment
}

export interface WorkflowNode extends LocalizedTexts {
  canvases?: WorkflowCanvasDeclaration[]
  id: string
  workflowId: string
  name: string
  kind: WorkflowNodeKind
  assigneeType: WorkflowAssigneeType
  /** 主力 or 輕量; it outranks `model`, which then holds the tier's model. Absent from a host that predates tiers. */
  modelTier?: ModelTier | null
  /** Null follows the stage-use default. */
  effort?: ModelEffort | null
  /** The stage's own CLI model id or alias; with no tier either, the runtime's default. */
  model: string | null
  /** Not read any more; kept for older clients. */
  fallbackModel: string | null
  /** Deterministic code executed for script-assigned stages. */
  scriptLanguage?: WorkflowScriptLanguage | null
  scriptSource?: string | null
  scriptTimeoutSeconds?: number
  /** Dependency join: wait for every incoming edge, or the first one. */
  joinPolicy?: WorkflowJoinPolicy
  role: string | null
  goal: string | null
  outputSchema: Record<string, unknown> | null
  posX: number
  posY: number
  createdAt: number
  updatedAt: number
}

export interface WorkflowEdge {
  id: string
  workflowId: string
  fromNodeId: string
  toNodeId: string
  label: string | null
  /** Output field compared against the label; null means "condition" */
  conditionField: string | null
  /** Display names by BCP 47 tag; `label` stays the machine guard. Read through `edgeName`. */
  names: Record<string, string>
  createdAt: number
}

export interface WorkflowDetail extends Workflow {
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
}

/** Canvas projection; execution configuration is fetched only on selection. */
export type WorkflowGraphNode = Pick<WorkflowNode, "id" | "workflowId" | "name" | "kind" | "assigneeType" | "posX" | "posY" | "texts">
export interface WorkflowGraph extends Workflow {
  nodes: WorkflowGraphNode[]
  edges: WorkflowEdge[]
}
