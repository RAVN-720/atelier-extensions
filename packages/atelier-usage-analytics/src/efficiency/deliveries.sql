, live AS (
  SELECT task_id,live_at AS at,CASE WHEN state='credited' THEN COALESCE(credited_points,0) ELSE 0 END AS points
  FROM work_points_v2 WHERE version=@version AND state IN ('credited','covered') AND live_at BETWEEN @start AND @to
), costs AS (
  SELECT l.task_id, SUM(__HEADLINE__) AS tokens FROM ledger l
  WHERE l.task_id IN (SELECT task_id FROM live) AND __TASK__ AND l.at<=@to GROUP BY l.task_id
) SELECT live.at,live.points,COALESCE(costs.tokens,0) AS tokens
  FROM live LEFT JOIN costs ON costs.task_id=live.task_id
