-- mainline
SELECT t.id, t.completed_at, p.directory FROM work_points_v2 w JOIN tasks t ON t.id = w.task_id LEFT JOIN projects p ON p.id = t.project_id
    WHERE w.state = 'unverified' AND w.mainline_sha IS NULL AND t.completed_at >= ? AND (w.mainline_checked_at IS NULL OR w.mainline_checked_at <= ?)
    ORDER BY w.mainline_checked_at IS NOT NULL, w.mainline_checked_at LIMIT ?

-- saveMainline
UPDATE work_points_v2 SET mainline_sha=?, mainline_checked_at=?, updated_at=CASE WHEN ? IS NULL THEN updated_at ELSE 0 END WHERE task_id=?

-- install
INSERT OR IGNORE INTO efficiency_meta (key, value) VALUES ('work_points_v2_installed_at', ?)

-- installed
SELECT value FROM efficiency_meta WHERE key='work_points_v2_installed_at'

-- eligible
SELECT CAST(t.rowid AS TEXT) AS cursor, t.id, CASE WHEN t.id IN (SELECT task_id FROM ({owners})) THEN 'owner'
  WHEN t.child_kind = 'follow_up' OR t.id IN (SELECT created_task_id FROM task_follow_up_links) THEN 'atelier' ELSE 'user' END AS origin
    FROM tasks t LEFT JOIN work_points_v2 w ON w.task_id = t.id
    WHERE ((w.task_id IS NULL AND t.status = 'done' AND t.completed_at >= ?) OR (w.task_id IS NOT NULL AND t.updated_at >= w.updated_at))

-- detail
SELECT t.id, t.status, t.created_at, t.completed_at, t.project_id, t.parent_task_id, t.complexity, p.directory,
      u.points AS v1, w.judged_key, w.points, w.state, w.evidence_key, w.mainline_sha
    FROM tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN work_units u ON u.task_id = t.id LEFT JOIN work_points_v2 w ON w.task_id = t.id
    WHERE t.id=?

-- upsert
INSERT INTO work_points_v2 (task_id, version, state, estimate, live_kind, live_at, evidence_key, requested_at, origin_kind, project_id, parent_task_id, attempts, created_at, updated_at)
    VALUES (@id, @version, @state, @estimate, @liveKind, @liveAt, @key, @requestedAt, @origin, @projectId, @parentId, 0, @now, @now)
    ON CONFLICT(task_id) DO UPDATE SET state=@state, estimate=@estimate, live_kind=@liveKind, live_at=@liveAt, evidence_key=@key, origin_kind=@origin,
      project_id=@projectId, parent_task_id=@parentId, attempts=CASE WHEN evidence_key IS @key THEN attempts ELSE 0 END,
      next_assess_at=CASE WHEN evidence_key IS @key THEN next_assess_at ELSE NULL END,
      mainline_sha=CASE WHEN @state = 'unverified' THEN NULL ELSE mainline_sha END,
      mainline_checked_at=CASE WHEN @state = 'unverified' AND mainline_sha IS NOT NULL THEN NULL ELSE mainline_checked_at END,
      credited_points=CASE WHEN state IN ('pending', 'failed', 'credited', 'covered') THEN credited_points END, updated_at=@now

-- exclude
UPDATE work_points_v2 SET state='excluded', updated_at=? WHERE state <> 'excluded' AND task_id NOT IN (SELECT id FROM tasks)

-- unsettled
SELECT 1 FROM work_points_v2 w JOIN tasks t ON t.id = w.task_id
    WHERE (w.state = 'pending' AND w.live_at >= ? AND w.live_at <= ?) OR (w.state = 'unverified' AND w.mainline_checked_at IS NULL AND t.completed_at >= ? AND t.completed_at <= ?) LIMIT 1

-- recoverable
SELECT 1 FROM work_points_v2 w JOIN tasks t ON t.id = w.task_id
    WHERE (w.state = 'failed' AND w.live_at >= ? AND w.live_at <= ?) OR (w.state = 'unverified' AND t.completed_at >= ? AND t.completed_at <= ? AND t.completed_at >= ?) LIMIT 1

-- changed
SELECT value FROM efficiency_meta WHERE key='work_points_v2_changed_at'

-- attribution
SELECT task_id AS id, state, points, evidence_key AS key, judged_key AS judgedKey, live_at AS liveAt, commits, covered_by AS coveredBy,
    credited_points AS credited FROM work_points_v2 ORDER BY task_id

-- parents
SELECT id, parent_task_id AS parent FROM tasks WHERE parent_task_id IS NOT NULL

-- write
UPDATE work_points_v2 SET state=?, covered_by=?, credited_points=? WHERE task_id=?

-- markChanged
INSERT INTO efficiency_meta (key, value) VALUES ('work_points_v2_changed_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value

-- snapshot
SELECT t.id, t.title, t.notes, t.completed_at, t.closure, p.directory, w.mainline_sha FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN work_points_v2 w ON w.task_id = t.id WHERE t.id = ?

-- children
SELECT t.title, t.status, w.credited_points AS points FROM tasks t LEFT JOIN work_points_v2 w ON w.task_id = t.id
    WHERE t.parent_task_id = ? ORDER BY t.created_at

-- project
SELECT project_id AS projectId FROM tasks WHERE id = ?

-- current
SELECT t.id, t.status, t.completed_at, p.directory, w.mainline_sha FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN work_points_v2 w ON w.task_id = t.id WHERE t.id = ?

-- batch
SELECT w.task_id AS taskId, w.attempts, w.evidence_key AS key FROM work_points_v2 w
    WHERE w.state IN ('pending', 'failed') AND (w.next_assess_at IS NULL OR w.next_assess_at <= ?)
      AND NOT EXISTS (SELECT 1 FROM work_points_v2 c WHERE c.parent_task_id = w.task_id AND c.state = 'pending')
    ORDER BY w.state = 'failed', w.live_at DESC LIMIT ?

-- judge
UPDATE work_points_v2 SET version=?, points=?, assessment=?, evidence=?, commits=?, judged_key=evidence_key, state='credited', credited_points=NULL, assessed_at=?, updated_at=?
          WHERE task_id=? AND state IN ('pending', 'failed') AND evidence_key IS ?

-- retry
UPDATE work_points_v2 SET attempts=?, state=?, next_assess_at=?, updated_at=? WHERE task_id=? AND state IN ('pending', 'failed') AND evidence_key IS ?

-- checked
SELECT value FROM efficiency_meta WHERE key='work_points_v2_checked_at'

-- pending
SELECT 1 FROM work_points_v2 WHERE state='pending' LIMIT 1

-- markChecked
INSERT INTO efficiency_meta (key, value) VALUES ('work_points_v2_checked_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value

-- checks
SELECT w.task_id AS taskId, w.points, w.evidence FROM work_points_v2 w WHERE w.state='credited' AND w.version=? AND w.evidence IS NOT NULL
    ORDER BY (SELECT MAX(c.checked_at) FROM work_points_v2_checks c WHERE c.task_id = w.task_id) IS NOT NULL, (SELECT MAX(c.checked_at) FROM work_points_v2_checks c WHERE c.task_id = w.task_id), w.assessed_at
    LIMIT ?

-- record
INSERT INTO work_points_v2_checks (task_id, version, points, rejudged, checked_at) VALUES (?, ?, ?, ?, ?)

-- drift
SELECT points, rejudged FROM work_points_v2_checks WHERE version=? AND checked_at>=?

-- adopt
UPDATE work_points_v2 SET version=? WHERE instr(version, ?) = 1

-- adoptChecks
UPDATE work_points_v2_checks SET version=? WHERE instr(version, ?) = 1
