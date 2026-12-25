import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { msg } = compiledMessages(viewCatalog)
import type { RunTranscriptMessage } from './contracts/transcripts'

export type ExecutionActivity = { kind: 'thinking' } | { kind: 'tool'; name: string }

/** Completed events clear only their own execution, including nested/parallel tools. */
export function executionActivity(messages: RunTranscriptMessage[], pending = new Map<string, string>()): ExecutionActivity {
  function visit(rows: RunTranscriptMessage[]) {
    for (const row of rows) {
      if (row.parentExecutionId) continue
      if (row.kind === 'tool' || row.kind === 'command' || row.kind === 'subagent') {
        const id = row.executionId ?? row.id
        if (row.pending) pending.set(id, row.kind === 'command' ? 'Terminal' : row.kind === 'subagent' ? msg`子代理 · ${row.text}` : row.text)
        else pending.delete(id)
      }
      if (row.children) visit(row.children)
    }
  }
  visit(messages)
  const name = Array.from(pending.values()).at(-1)
  return name ? { kind: 'tool', name } : { kind: 'thinking' }
}
