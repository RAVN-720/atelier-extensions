/** One readable step of a stage run's stdout (agent prose, a command, a tool call…). */
export interface RunTranscriptMessage {
  id: string
  /** Runtime item identity, shared by start/update/completion events. */
  executionId?: string
  kind: 'agent' | 'thinking' | 'command' | 'tool' | 'error' | 'status' | 'subagent'
  text: string
  /** kind 'subagent': what is known about the spawned agent so far. Several
   * rows share one `subagent.toolUseId`; `foldSubagents` merges them. */
  subagent?: TranscriptSubagent
  /** Set on a subagent's own events: the spawning call (`subagent.toolUseId`) they belong to. */
  parentExecutionId?: string
  /** Command / tool output (tail), when there is one. */
  output?: string
  exitCode?: number | null
  /** Started but not finished yet, as far as the log says. */
  pending?: boolean
  children?: RunTranscriptMessage[]
}

/** A subagent spawned by the run: Claude's Agent tool, Codex's spawn_agent, or Atelier's claude_agent tool. */
export interface TranscriptSubagent {
  /** The spawning tool call's id; links lifecycle events and the subagent's own events. */
  toolUseId: string
  /** A native Codex subagent's thread; later wait results find their card by it. */
  threadId?: string
  /** Who runs it. Claude types named `codex-*` run on Codex through the model gateway. */
  vendor?: 'claude' | 'codex'
  description?: string
  type?: string
  model?: string
  /** The brief the main agent gave it. */
  prompt?: string
  status?: 'running' | 'done' | 'failed' | 'stopped'
  /** What it is doing now, from progress events. */
  activity?: string
  durationMs?: number
  totalTokens?: number
  toolUses?: number
  /** Its final message as the main agent received it. */
  result?: string
}

export interface RunTranscript {
  recordId: string
  messages: RunTranscriptMessage[]
  /** Pass back as `offset` to read only what was appended since. */
  nextOffset: number
  /** First complete event in a backward history page. */
  startOffset?: number
  live: boolean
  size: number
}

/** An agent output file served by the daemon that owns it, for inline display. */
export type OutputFile =
  | { path: string; name: string; size: number; kind: 'markdown' | 'text'; mimeType: string; content: string }
  | { path: string; name: string; size: number; kind: 'image'; mimeType: string; dataBase64: string }
