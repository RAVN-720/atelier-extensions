import type Database from 'better-sqlite3'
import type { ReleaseSubject } from '@atelier-shared/release-lifecycle'

/** Stored release subjects created before provider declarations used this tracker. */
export const legacyReleaseTrackerId = 'linear'

export function releaseTrackerId(issue: Exclude<ReleaseSubject['sourceIssue'], { none: string }>): string {
  return issue.provider ?? legacyReleaseTrackerId
}

export function releaseIssueLinks(db: Database.Database, taskId: string, sources: readonly string[] = [legacyReleaseTrackerId]): Array<{ source: string; externalId: string }> {
  return db.prepare(`SELECT source, external_id AS externalId FROM external_links WHERE task_id=? AND outcome='task'
    AND source IN (SELECT value FROM json_each(?))`)
    .all(taskId, JSON.stringify(sources)) as Array<{ source: string; externalId: string }>
}

export function releaseTrackerKey(id: string, projectEnv: Record<string, string>, hostEnv = process.env): string {
  const name = `${id.replaceAll('-', '_').toUpperCase()}_API_KEY`
  return projectEnv[name] ?? hostEnv[name] ?? ''
}
