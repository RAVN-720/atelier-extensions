import type { StageAttemptCapability } from './stage-capability'

/** Subagent runs a main agent (stage run or chat turn) spawned; see docs/subagents.md. */

export type SubagentParentKind = 'stage' | 'chat'
export type SubagentVendor = 'codex' | 'claude'
export type SubagentStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped'
export type SubagentType = 'codex-implementer' | 'codex-reviewer' | 'designer' | 'researcher' | 'general-purpose'

/** Client view of a subagent run; run token, cwd and pid stay in the daemon. */
export interface SubagentRun {
  id: string
  parentKind: SubagentParentKind
  parentId: string
  vendor: SubagentVendor
  type: string
  model: string | null
  lane: string | null
  description: string
  /** Exactly the text the main agent passed as the Agent tool's `prompt` (first turn). */
  brief: string
  status: SubagentStatus
  result: string | null
  error: string | null
  inputTokens: number | null
  outputTokens: number | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
}

export interface SubagentStartInput {
  stageCapability?: StageAttemptCapability
  parentKind: SubagentParentKind
  parentId: string
  /** Internal gateway adapter only; external starts authenticate with stageCapability. */
  runToken?: string
  /** Defaults to the type's vendor; a mismatch is rejected. */
  vendor?: SubagentVendor
  type: SubagentType
  model?: string
  description: string
  brief: string
  cwd: string
}

export interface SubagentListInput {
  parentKind: SubagentParentKind
  parentId: string
}
