import { mkdir, open, rename, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const maxStateBytes = 4 * 1024 * 1024

export const emptyState = () => ({ version: 2, accounts: [], rules: [], ownership: {}, lastRun: null })

/** Reads a private file the daemon user owns; a symlink, shared-writable or foreign file is refused. */
export async function readPrivateFile(path, maxBytes) {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error('Could not read Asana sync data')
  }
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxBytes || (stat.mode & 0o022) || stat.uid !== process.getuid()) {
      throw new Error('Invalid local Asana sync file')
    }
    return await file.readFile('utf8')
  } finally { await file.close() }
}

function parseObject(text, what) {
  try {
    const value = JSON.parse(text)
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error()
    return value
  } catch {
    throw new Error(`Invalid Asana sync ${what}`)
  }
}

/**
 * The installation's accounts, rules and task ownership. Every change goes
 * through one queue and lands with an atomic rename, so a settings save during
 * a run, or a crash mid-write, never loses the other's changes.
 */
export function createStore(dir) {
  const path = join(dir, 'state.json')
  let queue = Promise.resolve()

  async function read() {
    const text = await readPrivateFile(path, maxStateBytes)
    if (text == null) return null
    const state = parseObject(text, 'state')
    if (state.version !== 2 || !Array.isArray(state.accounts) || !Array.isArray(state.rules) || !state.ownership || typeof state.ownership !== 'object') {
      throw new Error('Invalid Asana sync state')
    }
    return state
  }

  async function write(state) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const temporary = join(dir, `.state-${randomUUID()}.tmp`)
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      await file.writeFile(JSON.stringify(state))
      await file.sync()
    } finally { await file.close() }
    try {
      await rename(temporary, path)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  /** Runs `change` on the latest state; it mutates the state in place, and a throw writes nothing. */
  function update(change, initial = emptyState) {
    const next = queue.then(async () => {
      const state = (await read()) ?? await initial()
      const result = await change(state)
      await write(state)
      return result
    })
    queue = next.catch(() => {})
    return next
  }

  return { read, update, path }
}

/** Version 1 kept one rule in config.json and a token in the project vault. */
export async function readLegacyConfig(dir) {
  const text = await readPrivateFile(join(dir, 'config.json'), 16384)
  return text == null ? null : parseObject(text, 'configuration')
}

export const LEGACY_ACCOUNT_ID = 'legacy'
export const LEGACY_RULE_ID = 'legacy'

/**
 * Turns a version 1 configuration into the version 2 state: one account that
 * still reads the project vault token and one rule with writeback off and no
 * chosen workflow, since version 1.2 let Atelier route every task and ignored
 * a configured `workflowId`. Tasks the old importer bound in its project stay
 * owned by that rule, so they are neither imported again nor written back.
 */
export function migrateLegacy(config, links) {
  const state = emptyState()
  const valid = config && typeof config.atelierProjectId === 'string' && config.atelierProjectId.trim()
    && typeof config.credentialName === 'string' && /^(?:[A-Z][A-Z0-9_]*_)?ASANA_TOKEN$/.test(config.credentialName)
    && typeof config.workspaceGid === 'string' && /^\d{1,30}$/.test(config.workspaceGid)
  if (!valid) return state
  const userGid = typeof config.assigneeGid === 'string' && /^\d{1,30}$/.test(config.assigneeGid) ? config.assigneeGid : null
  state.accounts.push({
    id: LEGACY_ACCOUNT_ID, kind: 'legacy', name: null, email: typeof config.assigneeEmail === 'string' ? config.assigneeEmail : null,
    userGid, workspaces: [{ gid: config.workspaceGid, name: null }],
    credentialName: config.credentialName, atelierProjectId: config.atelierProjectId, connected: true, needsReconnect: false
  })
  state.rules.push({
    id: LEGACY_RULE_ID, name: '指派給我的工作', enabled: config.enabled === true, accountId: LEGACY_ACCOUNT_ID,
    workspaceGid: config.workspaceGid, projectGid: null, assigneeGids: userGid ? [userGid] : [], statusMode: 'all', sectionGids: [],
    atelierProjectId: config.atelierProjectId, workflowIds: [], writeback: false,
    limit: Number.isSafeInteger(config.limit) && config.limit > 0 ? Math.min(config.limit, 100) : 20,
    labels: { project: null, atelierProject: null, assignees: {}, sections: {}, workflows: {} }
  })
  for (const link of links) {
    if (link.outcome !== 'task' || !link.taskId || link.projectId !== config.atelierProjectId || !/^\d{1,30}$/.test(link.externalId)) continue
    state.ownership[link.externalId] = { accountId: LEGACY_ACCOUNT_ID, ruleId: LEGACY_RULE_ID, workspaceGid: config.workspaceGid,
      atelierProjectId: link.projectId, taskId: link.taskId }
  }
  return state
}
