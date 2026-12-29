-- active
SELECT 1 FROM chat_turns WHERE conversation_id=? AND completed_at IS NULL LIMIT 1

-- chats
SELECT t.id,t.session_id,t.conversation_id,t.user_message_id,t.started_at,t.completed_at,t.interrupted_at,t.internal,c.task_id,
      t.conversation_id IN ({system}) AS system_conversation,
      c.task_id IS NOT NULL AND c.task_id IN ({owners}) AS owner_task
      FROM chat_turns t JOIN conversations c ON c.id=t.conversation_id
      WHERE t.completed_at>=? AND c.session_owner LIKE ?
      AND NOT EXISTS (SELECT 1 FROM workflow_incidents i WHERE i.conversation_id=t.conversation_id)
      AND NOT EXISTS (SELECT 1 FROM workflow_incident_ends e WHERE e.id='atelier-chat:'||?||':'||t.id)
      ORDER BY t.completed_at,t.id LIMIT {batch}

-- body
SELECT substr(content,1,12000) FROM messages WHERE rowid=?

-- messages
SELECT CAST(rowid AS TEXT) AS ordinal,id,role,created_at FROM messages WHERE conversation_id=? AND created_at<=?
        ORDER BY created_at DESC,rowid DESC LIMIT ?

-- questions
SELECT request_key,substr(title,1,601) AS title,substr(description,1,3001) AS description,status FROM agent_interactions
        WHERE scope_kind='chat-turn' AND scope_id=? AND scope_version=? AND created_at<=? AND (answered_at IS NULL OR answered_at>?)
        AND NOT (status='cancelled' AND updated_at<=?) ORDER BY created_at DESC,id DESC LIMIT {questionCount}

-- stages
SELECT r.id,r.task_id,r.session_id,r.completed_at,r.task_id IN ({owners}) AS owner_task
      FROM task_stage_records r JOIN tasks t ON t.id=r.task_id
      WHERE r.completed_at>=? AND NOT EXISTS (SELECT 1 FROM workflow_incident_ends e WHERE e.id='atelier-stage:'||?||':'||r.id)
      ORDER BY r.completed_at,r.id LIMIT {batch}

-- detail
SELECT r.node_id,r.visit_id,r.status,substr(r.error,1,12001) AS error,r.error_code,
      substr(r.output,1,12001) AS output,r.input_tokens,substr(t.title,1,601) AS title,substr(n.name,1,601) AS node_name,
      substr(n.goal,1,4001) AS goal,substr(w.name,1,601) AS workflow_name
      FROM task_stage_records r JOIN tasks t ON t.id=r.task_id LEFT JOIN workflow_nodes n ON n.id=r.node_id
      LEFT JOIN workflows w ON w.id=COALESCE(n.workflow_id,t.workflow_id) WHERE r.id=?

-- backlog
SELECT body FROM workflow_incident_ends WHERE host=? AND status='{status}' AND next_at>=0 AND ended_at<? ORDER BY next_at LIMIT 50

-- newest
SELECT body FROM workflow_incident_ends WHERE host=? AND status='{status}' AND ended_at>=? AND next_at<=? ORDER BY ended_at DESC,id DESC LIMIT 1
