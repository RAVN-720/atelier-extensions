import type { PromptTarget, PromptView, PromptWriteResult, SkillAPI, SkillRevision, StepSkill, WorkflowPromptAPI, WorkflowPromptOverview } from '../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import type { WorkspaceClient } from '../../../transport'

type Without<T> = Omit<T, 'requestId' | 'locales'>
type Input<K extends keyof WorkflowPromptAPI> = Without<Parameters<WorkflowPromptAPI[K]>[0]>

/** What these pages read and write beyond the workflow itself. A write repeated after an unknown answer names the same `requestId`. */
export interface WorkflowPagesAPI {
  /** Which host this is: what waits on this device waits for it. */
  url: string
  overview: (workflowId: string) => Promise<WorkflowPromptOverview>
  listSkills: (workflowId: string) => Promise<StepSkill[]>
  bindSkill: (input: Without<Parameters<SkillAPI['bind']>[0]>, requestId?: string) => Promise<WorkflowPromptOverview>
  unbindSkill: (input: Without<Parameters<SkillAPI['unbind']>[0]>, requestId?: string) => Promise<WorkflowPromptOverview>
  revisions: (skillId: string) => Promise<SkillRevision[]>
  revert: (input: Without<Parameters<SkillAPI['revert']>[0]>) => Promise<PromptWriteResult>
  resolveExtensionUpdate: (input: Without<Parameters<SkillAPI['resolveExtensionUpdate']>[0]>) => Promise<PromptWriteResult>
  view: (target: PromptTarget) => Promise<PromptView>
  decide: (input: Input<'decide'>, requestId?: string) => Promise<PromptWriteResult>
  saveDraft: (input: Input<'saveDraft'>, requestId?: string) => Promise<PromptWriteResult>
  discardDraft: (input: Input<'discardDraft'>, requestId?: string) => Promise<PromptView | PromptWriteResult>
  optimize: (input: Input<'optimize'>, requestId?: string) => Promise<PromptView>
  applyProposal: (input: Input<'applyProposal'>, requestId?: string) => Promise<PromptWriteResult>
  dismissProposal: (input: Input<'dismissProposal'>, requestId?: string) => Promise<PromptView>
  seeDropped: (input: Input<'seeDropped'>, requestId?: string) => Promise<PromptView>
  undo: (input: Input<'undo'>, requestId?: string) => Promise<PromptWriteResult>
}

