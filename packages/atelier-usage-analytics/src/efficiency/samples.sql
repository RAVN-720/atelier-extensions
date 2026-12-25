, candidates AS MATERIALIZED (
  SELECT w.task_id AS id, w.points, w.assessed_at AS assessed, w.credited_at AS credited,
    t.created_at AS created, t.project_id AS project, COALESCE(f.forked_from_workflow_id,t.workflow_id) AS workflow,
    CASE WHEN json_valid(w.assessment) THEN w.assessment END AS score
  FROM work_units w JOIN tasks t ON t.id=w.task_id LEFT JOIN workflows f ON f.id=t.workflow_id
  WHERE w.points BETWEEN 1 AND 9 AND w.assessed_at <= @to AND
    ((w.status='credited' AND w.credited_at BETWEEN @history AND @to)
      OR (w.status='open' AND t.status='in_progress' AND w.credited_at IS NULL AND t.created_at>=@oldest))
), costs AS (
  SELECT l.task_id, SUM(__HEADLINE__) AS actual, MAX(l.at) AS lastAt
  FROM ledger l
  WHERE l.task_id IN (SELECT id FROM candidates) AND __TASK__ AND l.at<=COALESCE((SELECT w.credited_at FROM work_units w WHERE w.task_id=l.task_id),@to)
  GROUP BY l.task_id
) SELECT id,points,assessed,credited,created,project,workflow,actual,lastAt,
  json_extract(score,'$.dimensions.effort') AS effort, json_extract(score,'$.dimensions.scope') AS scope,
  json_extract(score,'$.dimensions.uncertainty') AS uncertainty, json_extract(score,'$.dimensions.verification') AS verification
  FROM candidates JOIN costs ON costs.task_id=candidates.id
