, detail AS MATERIALIZED (
  SELECT l.task_id AS id, COALESCE(l.node_id,r.node_id) AS node, __HEADLINE__ AS cost,
    __REWORK__ AS redo,l.attempt
  FROM ledger l LEFT JOIN task_stage_records r ON r.id=l.stage_record_id
  WHERE l.task_id IN (SELECT value FROM json_each(@ids)) AND __TASK__
    AND l.at<=COALESCE((SELECT w.credited_at FROM work_units w WHERE w.task_id=l.task_id),@to)
), by_node AS (
  SELECT d.id,d.node,n.name AS step,SUM(d.cost) AS cost,
    SUM(CASE WHEN d.redo=1 THEN d.cost ELSE 0 END) AS rework,
    SUM(CASE WHEN d.redo=0 AND d.attempt>1 THEN d.cost ELSE 0 END) AS retry,
    SUM(CASE WHEN d.redo IS NULL THEN d.cost ELSE 0 END) AS unknown
  FROM detail d LEFT JOIN workflow_nodes n ON n.id=d.node GROUP BY d.id,d.node
), ranked AS (
  SELECT id,step,cost,
    ROW_NUMBER() OVER (PARTITION BY id ORDER BY CASE WHEN step<>'' THEN cost ELSE 0 END DESC,node) AS position,
    SUM(rework) OVER (PARTITION BY id) AS rework,
    SUM(retry) OVER (PARTITION BY id) AS retry,
    SUM(unknown) OVER (PARTITION BY id) AS unknown
  FROM by_node
)
SELECT r.id,substr(t.title,1,240) AS title,r.step,r.cost,r.rework,r.retry,r.unknown
FROM ranked r JOIN tasks t ON t.id=r.id WHERE r.position=1 ORDER BY r.id
