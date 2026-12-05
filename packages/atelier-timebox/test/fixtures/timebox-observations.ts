import { getDb } from './database'

/** Read-only projections of workflow, chat and task state for the Timebox feature. */

interface InteractionRow {
  id: string; scope_kind: 'workflow-stage' | 'chat-turn'; scope_id: string; scope_version: string
  task_id: string | null; conversation_id: string | null; node_id: string | null; title: string; created_at: number
  task_title: string | null; task_status: string | null; task_project: string | null; conv_project: string | null
  task_project_id: string | null; conv_project_id: string | null
  rail_state: string | null; rail_turn_id: string | null; visit_active: number | null
}

function pendingInteractions(): InteractionRow[] {
  return getDb().$client.prepare(`
    SELECT i.id, i.scope_kind, i.scope_id, i.scope_version, i.task_id, i.conversation_id, i.node_id, i.title, i.created_at,
      t.title AS task_title, t.status AS task_status, tp.name AS task_project, cp.name AS conv_project, t.project_id AS task_project_id, c.project_id AS conv_project_id,
      c.rail_state, c.rail_turn_id,
      (SELECT 1 FROM task_node_visits v WHERE i.scope_kind = 'workflow-stage' AND v.task_id = i.task_id AND v.status = 'active'
         AND (v.node_id || ':' || v.arrived_at) = i.scope_version LIMIT 1) AS visit_active
    FROM agent_interactions i
    LEFT JOIN tasks t ON t.id = i.task_id
    LEFT JOIN projects tp ON tp.id = t.project_id
    LEFT JOIN conversations c ON c.id = i.conversation_id
    LEFT JOIN projects cp ON cp.id = c.project_id
    WHERE i.status = 'pending'
    ORDER BY i.created_at ASC`).all() as InteractionRow[]
}

interface HumanStageRow { visit_id: string; task_id: string; arrived_at: number; node_name: string; task_title: string; project_id: string | null; project_name: string | null }

function humanStages(): HumanStageRow[] {
  return getDb().$client.prepare(`
    SELECT v.id AS visit_id, v.task_id, v.arrived_at, n.name AS node_name, t.title AS task_title, t.project_id, p.name AS project_name
    FROM task_node_visits v
    JOIN workflow_nodes n ON n.id = v.node_id
    JOIN tasks t ON t.id = v.task_id
    LEFT JOIN projects p ON p.id = t.project_id
    WHERE v.status = 'active' AND n.assignee_type = 'human' AND n.kind = 'stage' AND t.status = 'in_progress' AND t.closure IS NULL
    ORDER BY v.arrived_at ASC`).all() as HumanStageRow[]
}

function humanStageNames(visitIds: readonly string[]): Array<{ id: string; name: string }> {
  if (!visitIds.length) return []
  return getDb().$client.prepare(`SELECT v.id, n.name FROM task_node_visits v JOIN workflow_nodes n ON n.id = v.node_id WHERE v.id IN (${visitIds.map(() => '?').join(',')})`).all(...visitIds) as Array<{ id: string; name: string }>
}

interface OpenTaskRow {
  id: string; title: string; notes: string | null; project_id: string | null; project_name: string | null; workflow_id: string | null
  workflow_status: string | null; priority: string; due_date: string | null; complexity: string | null; updated_at: number
  user_messages: number; agent_messages: number
}

function openTasks(steeringSince: number) {
  const db = getDb().$client
  const rows = db.prepare(`
    SELECT t.id, t.title, t.notes, t.project_id, p.name AS project_name, t.workflow_id, w.status AS workflow_status,
      t.priority, t.due_date, t.complexity, t.updated_at,
      (SELECT count(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.task_id = t.id AND m.role = 'user' AND m.author_owner_id IS NULL AND m.created_at >= ?) AS user_messages,
      (SELECT count(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.task_id = t.id AND m.role = 'assistant') AS agent_messages
    FROM tasks t
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN workflows w ON w.id = t.workflow_id
    WHERE t.status IN ('backlog', 'in_progress') AND t.closure IS NULL AND t.incident_handling = 0`).all(steeringSince) as OpenTaskRow[]
  const automatedWorkflowIds = (db.prepare(`
    SELECT DISTINCT t.workflow_id AS id FROM tasks t
    JOIN task_stage_records r ON r.task_id = t.id AND r.status = 'done'
    JOIN workflow_nodes n ON n.id = r.node_id AND n.assignee_type IN ('codex', 'claude', 'script')
    WHERE t.status = 'done' AND t.workflow_id IS NOT NULL`).all() as Array<{ id: string }>).map(row => row.id)
  return { rows, automatedWorkflowIds }
}

function readTask(taskId: string): { id: string; title: string; status: string; projectId: string | null; workflowId: string | null } | null {
  return (getDb().$client.prepare('SELECT id, title, status, project_id AS projectId, workflow_id AS workflowId FROM tasks WHERE id = ?').get(taskId) as ReturnType<typeof readTask> | undefined) ?? null
}

/** Projects a scheduling rule can name, in the sidebar's order. */
function listProjectNames(): Array<{ id: string; name: string }> {
  return getDb().$client.prepare('SELECT id, name FROM projects ORDER BY sort_order ASC, name ASC').all() as Array<{ id: string; name: string }>
}

export const timeboxObservations = { pendingInteractions, humanStages, humanStageNames, openTasks, readTask, listProjectNames }
