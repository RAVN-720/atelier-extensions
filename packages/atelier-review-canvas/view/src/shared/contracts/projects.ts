import type { ClayColor, ProjectIcon } from './visual'

export interface Project {
  id: string
  name: string
  icon: ProjectIcon
  description: string | null
  color: ClayColor
  lastTaskAt: number | null
  sortOrder: number
  /**
   * Optional local working directory. A Codex/Claude conversation bound to
   * this project starts its CLI with this path as `cwd`; null falls back to
   * Atelier's agent workspace.
   */
  directory: string | null
  /** Pinned image path within a project root; absent/null uses automatic selection. */
  iconPath?: string | null
  /** Project rules agents receive in this project's stages and chats. */
  instructions?: string | null
  /**
   * Cached favicon of the site this project stands for, inlined as a data URL.
   * Null when the project has no recognizable web resource (or the fetch
   * failed) — the UI then draws `icon` as before.
   */
  faviconUrl: string | null
  /** Logos drawn for a monthly style (style id, e.g. `stellar`, → image data URL); absent from older hosts. */
  themeIcons?: Record<string, string> | null
  /** Absent from older hosts: read as `standard`. A matter is temporary (docs/matters.md). */
  kind?: ProjectKind
  /** Absent from older hosts: read as `active`. Only matters close. */
  status?: ProjectStatus
  closedAt?: number | null
  /** A matter's next monitor check; `project.list` fills it, null when none is armed. */
  nextCheckAt?: number | null
  /** An active matter with a notice or close question the user has not opened yet; `project.list` fills it. */
  unread?: boolean
  createdAt: number
}

export type ProjectKind = 'standard' | 'matter'
export type ProjectStatus = 'active' | 'closed'

// ─── Project resources ───────────────────────────────────────────────────────

export type ProjectResourceKind = 'repo' | 'website' | 'deploy' | 'docs' | 'design' | 'tracker' | 'other'

/**
 * A link or location attached to a project. `repo` resources carry a local
 * checkout `path` and optionally the remote `url`;
 * every other kind is a URL.
 */
export interface ProjectResource {
  id: string
  projectId: string
  kind: ProjectResourceKind
  label: string
  url: string | null
  path: string | null
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export interface ProjectResourceInput {
  projectId: string
  kind: ProjectResourceKind
  label?: string
  url?: string | null
  path?: string | null
}

/** What an importer made of an external tracker issue. */
export type ExternalLinkOutcome = 'task' | 'chat' | 'skipped'

/**
 * One tracker issue bound to the Atelier work it produced. The
 * (source, externalId) pair is unique, which is what makes a tracker import
 * re-runnable without creating duplicates.
 */
export interface ExternalLink {
  id: string
  source: string
  externalId: string
  externalKey: string | null
  url: string | null
  title: string | null
  outcome: ExternalLinkOutcome
  taskId: string | null
  conversationId: string | null
  projectId: string | null
  workflowId: string | null
  detail: unknown
  createdAt: number
  updatedAt: number
}
