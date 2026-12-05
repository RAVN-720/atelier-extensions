import type { StageAttemptCapability } from '../contracts/stage-capability'
import type { RunTranscript } from '../contracts/transcripts'
import type { SubagentListInput, SubagentRun, SubagentStartInput } from '../contracts/subagents'

export type SubagentAPI = {
  /** Subagents of one parent run, oldest first. */
  list: (input: SubagentListInput) => Promise<SubagentRun[]>
  /** Same paging as `task.runTranscript`; `live` while queued or running. */
  transcript: (input: { id: string; offset?: number; tail?: boolean; before?: number }) => Promise<RunTranscript>
}
