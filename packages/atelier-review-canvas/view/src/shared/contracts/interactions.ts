export type AskUserFieldValue = string | boolean | null | string[]

export type AskUserResponseValues = Record<string, AskUserFieldValue>

/** The execution owner and process that persist a blocking agent interaction. */
export type AgentExecutionKind = 'workflow-stage' | 'chat-turn'

export type AgentInteractionAuthority = 'daemon' | 'desktop'

/** Lightweight pending-decision marker shared by workflow tasks and chat turns. */
export interface AgentInteractionSummary {
  id: string
  kind: 'form'
  /** Authoritative definition/lifecycle revision; optional for older daemon compatibility. */
  contentRevision?: string
  authority: AgentInteractionAuthority
  title: string
  description: string | null
}

/** Full agent-authored form, preloaded when a pending work item is discovered. */
export interface AgentInteractionRequest extends AgentInteractionSummary {
  scopeKind: AgentExecutionKind
  scopeId: string
  scopeVersion: string
  taskId: string | null
  conversationId: string | null
  nodeId: string | null
  arrivedAt: number | null
  /** Embedded previews may carry an original-image key for explicit enlargement. */
  imagePreviews?: boolean
  html: string
  css: string | null
  ariaLabel: string | null
  websiteLogin?: { origin: string; profileEmail: string } | null
  /** A trusted masked form; the value goes only through `interaction.saveSecret`. */
  secretRequest?: AgentSecretRequest | null
  createdAt: number
}

export interface AgentSecretRequest {
  name: string
  scope: 'global' | 'project'
  /** The asking run's project; null for global requests. */
  projectName: string | null
  reason: string
  replace: boolean
}

/** Answer of a secret form: exactly these three keys. */
export interface AgentSecretAnswer {
  secret_saved: boolean
  name: string
  scope: 'global' | 'project'
}

/** Compatibility names retained while task-specific callers migrate. */
export type AskUserRequestSummary = AgentInteractionSummary

export type AskUserRequest = AgentInteractionRequest
