import type Database from 'better-sqlite3'
import type { OwnerPolicyHost } from '@atelier-main/owner-policy-host'
export function createPromptsOwner(host:OwnerPolicyHost){
const { createLoopOwnerRows } = host['__owner_create']
const { PROMPT_METRICS } = host['__prompt_score_store']


const PROMPTS_HANDLE = 'prompts'

/** Short on purpose; how the owner works lives in docs/prompts-owner.md. */
const PROMPTS_LOOP = `Keep every instruction Atelier's agents receive scored and fixed. Operating doc: docs/prompts-owner.md in the Atelier source checkout.
- Read \`promptScore.latest\` and fix the highest-impact findings first.
- Edit DB layers (node goals and roles, workflow descriptions, project rules) directly with \`workflow.nodeUpdate\`, \`workflow.update\` or \`project.update\`.
- Send fixes to code and repo files as \`owners.dispatch\` tasks (tier small or medium) that name each finding's source and target.
- Edit the daemon host's ~/.codex/AGENTS.md and ~/.claude/CLAUDE.md directly, after saving a timestamped backup next to the file.
- Record each change with \`changeRecord.create\` (category instructions, expectedEffect naming the metric you expect to move).
- Move a rule instead of losing it: name its new home in the change record, or say why it is no longer needed.`


/** The Atelier project's id, or null when it is missing or ambiguous. */
function atelierProjectId(db: Database.Database): string | null {
  const rows = db.prepare("SELECT id FROM projects WHERE name='Atelier'").all() as Array<{ id: string }>
  return rows.length === 1 ? rows[0].id : null
}


/** Creates @prompts once, unless an owner with that handle exists in any status (an archived one stays archived).
 * Returns the new owner's id, or null when nothing was created. Persona and avatar drafting start in the background. */
function seedPromptsOwner(db: Database.Database, now = Date.now()): string | null {
  if (db.prepare('SELECT 1 FROM owners WHERE handle=?').get(PROMPTS_HANDLE)) return null
  const ownerId = db.transaction(() => createLoopOwnerRows(db,
    { name: '指令品質', handle: PROMPTS_HANDLE, loop: PROMPTS_LOOP, projectId: atelierProjectId(db), scope: 'loop', metrics: PROMPT_METRICS }, now))()
  // Lazy: owners-handlers imports owners.ts, which calls this from its sweep.
  void host.draftCreatedOwner(ownerId).catch(error => console.error('[owners] prompts owner persona draft failed:', error))
  return ownerId
}
return { PROMPTS_HANDLE, PROMPTS_LOOP, seedPromptsOwner }
}
