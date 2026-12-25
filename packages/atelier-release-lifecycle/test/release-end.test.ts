import { expect, it } from 'vitest'
import { bindReleaseHost } from '../src/host'
import { releaseEndAwaitingTask } from '../src/release-runtime'
import Database from 'better-sqlite3'

it('retains routed End ties across interleaved newer work and honors the earliest completion boundary', () => {
  const db = new Database(':memory:')
  try {
    db.exec(`
      CREATE TABLE tasks(id, workflow_id, status, escalation, pending_extension, closure);
      INSERT INTO tasks VALUES ('task',null,'in_progress',null,null,null);
      CREATE TABLE release_lifecycles(id,task_id,state);
      INSERT INTO release_lifecycles VALUES ('life','task','active');
      CREATE TABLE workflow_tokens(task_id,status);
      CREATE TABLE workflow_nodes(id,kind);
      INSERT INTO workflow_nodes VALUES ('e','end'),('w','work');
      CREATE TABLE task_node_visits(id,task_id,node_id,status,arrived_at,completed_at,routed_at);
      INSERT INTO task_node_visits VALUES
        ('old','task','e','done',1,1,1),
        ('tie','task','e','done',4,8,8),
        ('work','task','w','done',2,8,8),
        ('later','task','e','done',3,9,9),
        ('waiting','task','e','done',1,10,null);
      CREATE TABLE release_audit(lifecycle_id,kind,created_at);
      INSERT INTO release_audit VALUES ('life','task-completed',2);
    `)
    bindReleaseHost({ getDb: () => ({ $client: db }), RELEASE_ROLE_KEYS: [], releaseRoleNames: () => [] } as unknown as Parameters<typeof bindReleaseHost>[0])
    expect(releaseEndAwaitingTask('task')).toEqual(['tie', 'later'])
    db.exec('UPDATE release_audit SET created_at=3')
    expect(releaseEndAwaitingTask('task')).toBeNull()
  } finally { db.close() }
})
