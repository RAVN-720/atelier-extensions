/** What `atelier-asana-sync.*` procedures return; mirrors engine.mjs `view()`, `options()` and `preview()`. */
export interface Workspace { gid: string; name: string | null }

export interface Account {
  id: string
  kind: 'legacy' | 'oauth' | 'vault'
  name: string | null
  email: string | null
  workspaces: Workspace[] | null
  connected: boolean
  needsReconnect: boolean
  /** The vault item a `vault` account reads its token from. */
  credential?: { name: string; projectName: string | null }
}

export interface RuleLabels {
  project: string | null
  atelierProject: string | null
  assignees: Record<string, string>
  sections: Record<string, string>
  workflows: Record<string, string>
}

export interface Rule {
  id: string
  name: string
  enabled: boolean
  accountId: string
  workspaceGid: string
  projectGid: string | null
  assigneeGids: string[]
  statusMode: 'all' | 'sections'
  sectionGids: string[]
  atelierProjectId: string
  workflowIds: string[]
  writeback: boolean
  /** Comments that tag the account's own user become work too. */
  mentions?: boolean
  limit: number
  labels: RuleLabels
}

export type Failure = 'account' | 'vault' | 'asana' | 'atelier' | 'atelier_outdated' | 'workflow' | 'jev' | 'routing' | 'verify' | 'mentions'

export interface RuleRun {
  fetched: number
  eligible: number
  imported: number
  /** Imported by a rule without chosen workflows, where Atelier chose none or routing failed. */
  alreadyLinked: number
  claimedByHigher: number
  deferred: number
  failed: number
  failure?: Failure
  httpStatus?: number
  mentionFailure?: Failure
  mentionStatus?: number
}

export interface LastRun {
  at: number
  trigger: string
  ok: boolean
  idle?: boolean
  failure?: Failure
  httpStatus?: number
  rules: Record<string, RuleRun>
  totals: { imported: number; mentions?: number }
  writeback: { completed: number; failed: number }
}

export interface SyncView {
  supported: { oauth: boolean; vault?: boolean; mentions?: boolean }
  redirectUri: string
  app: { clientId: string; scopeMode: 'full' | 'scoped' } | null
  accounts: Account[]
  rules: Rule[]
  lastRun: LastRun | null
  running: boolean
}

export interface Choice { id: string; name: string; detail?: string | null }

export interface Options {
  atelierProjects: Array<{ id: string; name: string }>
  workflows?: Array<{ id: string; name: string }>
  workspaces?: Array<{ gid: string; name: string }>
  projects?: Array<{ gid: string; name: string }>
  users?: Array<{ gid: string; name: string; email: string | null }>
  sections?: Array<{ gid: string; name: string }>
}

export interface PreviewTask {
  gid: string
  name: string
  assignee: string | null
  section: string | null
  status: 'new' | 'linked' | 'higher' | 'deferred'
  owner?: string | null
}

export interface Preview {
  total: number
  counts: { new: number; linked: number; higher: number; deferred: number }
  tasks: PreviewTask[]
}
