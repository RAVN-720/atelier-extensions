import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { asanaClient } from './client.mjs'
import { beginAuthorization, exchangeCode, refreshTokens, rejectedGrant, revokeGrant, PENDING_TTL_MS, REDIRECT_URI } from './oauth.mjs'
import { createStore, migrateLegacy, readLegacyConfig } from './store.mjs'
import { UserError, gid, matchesRule, needsWorkflowCheck, normalizeRules, ownerOf } from './rules.mjs'
import { SOURCE, RuleStopped, agentWorkflowFor, copiesFor, eligibleWorkflows, importRule, readRuleTasks, refreshRelations, settlePending, syncParents, taskUrl } from './import.mjs'
import { writeBack } from './writeback.mjs'
import { importMentions } from './mentions.mjs'
import { reconnect } from './reconnect.cjs'

const refreshMarginMs = 60_000
const optionLimit = 2000
const previewLimit = 50

const ruleCounts = () => ({ fetched: 0, eligible: 0, imported: 0, alreadyLinked: 0, claimedByHigher: 0, deferred: 0,
  scopeChanged: 0, unavailable: 0, failed: 0, overBlockerLimit: 0 })
const runCounts = () => ({ imported: 0, mentions: 0, relationsRead: 0, relationsUnavailable: 0, overBlockerLimit: 0,
  unresolvedBlockers: 0, unresolvedParents: 0, parentConflicts: 0 })
const writebackCounts = () => ({ checked: 0, completed: 0, alreadyComplete: 0, outOfScope: 0, unavailable: 0, failed: 0 })

/** Maps a thrown error to a code the page explains; task text in messages never leaves. */
function failureOf(error) {
  if (error instanceof RuleStopped) return { failure: error.failure, ...(error.status ? { httpStatus: error.status } : {}) }
  if (error?.account) return { failure: 'account' }
  if (error?.code === 'credential_vault_unavailable') return { failure: 'vault' }
  if (Number.isInteger(error?.status) && /^Asana/.test(error.message)) return { failure: 'asana', httpStatus: error.status }
  return { failure: 'atelier' }
}

const accountError = () => Object.assign(new Error('Asana account needs reconnecting'), { account: true })

const userFields = 'gid,name,email,workspaces.gid,workspaces.name'
const text = value => typeof value === 'string' ? value : null
const workspacesOf = user => (user?.workspaces ?? []).filter(row => gid(row?.gid)).map(row => ({ gid: row.gid, name: text(row.name) }))

/**
 * One installation's Asana sync: connected accounts, rules in priority order,
 * the import and writeback runs, and what the settings page reads and saves.
 * `secrets` is the host's encrypted store; `credentials` reads the vault items
 * the person picked, absent on hosts without a picker; `legacyToken(account)`
 * reads the version 1 token from the project vault. `intake` is the host's grant-checked
 * way to add to existing work, absent on hosts without it.
 */
export function createEngine({ dir, secrets, credentials = null, notifications, skips, legacyToken, call, intake = null, network = fetch, now = Date.now }) {
  const store = createStore(dir)
  const refreshing = new Map()
  const notices = reconnect({ id: 'atelier-asana-sync', workspace: { secrets, notifications } }, 'atelier-asana-sync.connection')

  // A delayed response for an old grant must not affect its replacement.
  async function refused(account) {
    if (!notifications) return
    const current = (await store.read().catch(() => null))?.accounts.find(row => row.id === account.id)
    if (!current?.connected || current.grant !== account.grant) return
    await notices.failed(account.id, 'account', {
      title: 'Asana 需要重新登入',
      body: account.kind === 'oauth' ? '請重新連接 Asana 帳號，才能繼續同步。' : '請重新選擇這個帳號的 Asana 個人存取權杖。'
    })
  }

  async function load() {
    const state = await store.read()
    if (state) return state
    // Version 1 kept one rule in config.json; its links become that rule's imports.
    return store.update(current => current, async () => {
      const config = await readLegacyConfig(dir)
      return migrateLegacy(config, config ? await call('external.links', { source: SOURCE }) : [])
    })
  }

  /** A refusal counts only while the account still signs in the way that was refused. */
  async function markReconnect(account) {
    await store.update(state => {
      const current = state.accounts.find(row => row.id === account.id && row.grant === account.grant)
      if (current?.connected) current.needsReconnect = true
    })
  }

  /** The Asana user behind a token. */
  const userOf = token => asanaClient(token, network).get('/users/me', { opt_fields: userFields })

  /** A vault item's token, once it proves to be the connected person's: the value can be replaced at any time. */
  async function vaultToken(account) {
    try {
      if (!credentials) throw accountError()
      const token = (await credentials.read(account.credential)).trim()
      if (!token || (await userOf(token))?.gid !== account.userGid) throw accountError()
      return token
    } catch (error) {
      if (error?.status === 401 || ['credential_not_granted', 'credential_not_found'].includes(error?.code)) throw accountError()
      throw error
    }
  }

  function tokenProvider(account) {
    if (account.kind === 'vault') {
      // One read per client; a refused request reads the item again.
      let token = null
      return options => {
        if (!token || options?.refresh) token = vaultToken(account)
        return token
      }
    }
    if (account.kind === 'legacy') return () => {
      const token = legacyToken(account)
      if (typeof token !== 'string' || !token.trim()) throw accountError()
      return token
    }
    let lastIssued = null
    return async options => {
      if (!secrets) throw accountError()
      const tokens = await secrets.read(`account-${account.id}`)
      if (!tokens?.refreshToken) throw accountError()
      const stale = tokens.expiresAt - now() < refreshMarginMs
      // Another request may already have renewed the token this one was refused with.
      if (!stale && !(options?.refresh && tokens.accessToken === lastIssued)) return (lastIssued = tokens.accessToken)
      if (!refreshing.has(account.id)) {
        refreshing.set(account.id, (async () => {
          const app = await secrets.read('app')
          if (!app?.clientId) throw accountError()
          try {
            const next = await refreshTokens(app, tokens.refreshToken, network, now())
            await secrets.write(`account-${account.id}`, next)
            return next.accessToken
          } catch (error) {
            if (rejectedGrant(error)) { await markReconnect(account); throw accountError() }
            throw error
          }
        })().finally(() => refreshing.delete(account.id)))
      }
      return (lastIssued = await refreshing.get(account.id))
    }
  }

  function clientFor(state, accountId) {
    const account = state.accounts.find(row => row.id === accountId)
    if (!account?.connected || account.needsReconnect) return null
    return asanaClient(tokenProvider(account), network, () => refused(account))
  }

  /** A version 1 account learns its Asana user from its token; a refused token needs reconnecting. */
  async function resolveLegacyUsers(state) {
    for (const account of state.accounts) {
      if (account.kind !== 'legacy' || account.userGid || !account.connected || account.needsReconnect) continue
      const asana = clientFor(state, account.id)
      let user
      try {
        user = await asana.get('/users/me', { opt_fields: 'gid,email,name' })
      } catch (error) {
        if (error?.account || error?.status === 401) await markReconnect(account)
        continue
      }
      if (!gid(user?.gid) || (account.email && user.email?.toLowerCase() !== account.email.toLowerCase())) {
        await markReconnect(account)
        continue
      }
      await store.update(current => {
        const row = current.accounts.find(item => item.id === account.id)
        if (!row || row.userGid) return
        Object.assign(row, { userGid: user.gid, name: typeof user.name === 'string' ? user.name : null })
        for (const rule of current.rules) if (rule.accountId === row.id && !rule.assigneeGids.length) rule.assigneeGids = [user.gid]
      })
    }
    return store.read()
  }

  /** One client per account for a whole run. */
  function clientsForRun() {
    const clients = new Map()
    return (state, accountId) => {
      const client = clientFor(state, accountId)
      if (client && !clients.has(accountId)) clients.set(accountId, client)
      return client && clients.get(accountId)
    }
  }

  async function syncOnce(trigger) {
    const startedAt = now(), clientOf = clientsForRun()
    const result = { at: startedAt, trigger, ok: true, rules: {}, totals: runCounts(), writeback: writebackCounts() }
    try {
      if (!(await load()).rules.some(rule => rule.enabled)) return { ...result, idle: true }
      const capabilities = await call('external.capabilities')
      if (capabilities?.workflowOnlyRouting !== 1 || capabilities?.trackerAsanaRelations !== 1) {
        return { ...result, ok: false, failure: 'atelier_outdated' }
      }
      const links = new Map((await call('external.links', { source: SOURCE })).map(link => [link.externalId, link]))
      await settlePending(store, links)
      let state = await resolveLegacyUsers(await store.read())
      const enabled = state.rules.filter(rule => rule.enabled)
      const fetched = new Map()
      for (const rule of enabled) {
        const counts = result.rules[rule.id] = ruleCounts()
        const asana = clientOf(state, rule.accountId)
        const account = state.accounts.find(row => row.id === rule.accountId)
        if (account?.connected && account.needsReconnect) await refused(account)
        if (!asana || !rule.assigneeGids.length) { Object.assign(counts, { failure: 'account' }); fetched.set(rule.id, null); continue }
        try {
          const tasks = await readRuleTasks(asana, rule)
          await notices.healthy(rule.accountId)
          counts.fetched = tasks.size
          fetched.set(rule.id, tasks)
        } catch (error) {
          Object.assign(counts, failureOf(error))
          fetched.set(rule.id, null)
        }
      }
      const parents = []
      for (const rule of enabled) {
        if (!fetched.get(rule.id)) continue
        const counts = result.rules[rule.id]
        try {
          state = await store.read()
          const imported = await importRule({ rule, rules: enabled, intake, fetched, asana: clientOf(state, rule.accountId), call, store, links, counts })
          parents.push(...imported.map(parent => ({ projectId: rule.atelierProjectId, parent })))
        } catch (error) {
          Object.assign(counts, failureOf(error))
        }
        result.totals.imported += counts.imported
      }
      if (intake) {
        await importMentions({ skips, rules: enabled, accounts: (await store.read()).accounts, clientFor: accountId => clientOf(state, accountId), call, intake, store, now,
          countsFor: rule => result.rules[rule.id] })
        for (const row of Object.values(result.rules)) result.totals.mentions += (row.mentioned ?? 0) + (row.mentionsMerged ?? 0)
      }
      state = await store.read()
      const byAccount = new Map()
      // Tasks imported in this run already carry fresh relations.
      const fresh = new Set(parents.map(row => row.parent.externalId))
      for (const [taskGid, entry] of Object.entries(state.ownership)) {
        // A comment's task never waits for the blockers of someone else's Asana task.
        if (!entry.taskId || entry.pending || entry.mention || fresh.has(taskGid)) continue
        byAccount.set(entry.accountId, [...(byAccount.get(entry.accountId) ?? []), [taskGid, entry]])
      }
      for (const [accountId, entries] of byAccount) {
        const asana = clientOf(state, accountId)
        if (!asana) continue
        try {
          parents.push(...await refreshRelations({ asana, call, entries, counts: result.totals }))
        } catch (error) {
          Object.assign(result, { relations: failureOf(error) })
        }
      }
      await syncParents(call, parents, result.totals)
      await writeBack({ state: await store.read(), clientFor: accountId => clientOf(state, accountId), call, store, counts: result.writeback })
    } catch (error) {
      Object.assign(result, { ok: false }, failureOf(error))
    }
    if (Object.values(result.rules).some(row => row.failure || row.failed || row.mentionFailure) || result.relations || result.writeback.failed) result.ok = false
    return result
  }

  // Full runs and completion writebacks share one lock; each kind joins its own pending call.
  let lock = Promise.resolve()
  let fullRun = null, writebackRun = null, active = false
  const exclusive = work => {
    const next = lock.then(async () => {
      active = true
      try { return await work() } finally { active = false }
    })
    lock = next.catch(() => {})
    return next
  }

  /** Runs import and writeback; a run asked for while one waits or runs returns that run. */
  function run(trigger) {
    fullRun ??= exclusive(async () => {
      const result = await syncOnce(trigger)
      await store.update(state => { state.lastRun = result }).catch(() => {})
      return result
    }).finally(() => { fullRun = null })
    return fullRun
  }

  /** The completion trigger: writeback only, never alongside a full run. */
  function writebackOnly() {
    writebackRun ??= exclusive(async () => {
      const state = await store.read()
      const counts = writebackCounts()
      if (!state) return counts
      try {
        await writeBack({ state, clientFor: accountId => clientFor(state, accountId), call, store, counts })
      } catch { counts.failed++ }
      return counts
    }).finally(() => { writebackRun = null })
    return writebackRun
  }

  /** A vault account shows its item; one whose item is gone needs another. */
  function publicAccount(account) {
    const item = account.kind === 'vault' && account.connected ? credentials?.describe(account.credential) ?? null : null
    return { id: account.id, kind: account.kind, name: account.name, email: account.email, workspaces: account.workspaces, connected: account.connected,
      needsReconnect: account.needsReconnect || (account.kind === 'vault' && account.connected && !item),
      ...(item ? { credential: { name: item.name, projectName: item.projectName } } : {}) }
  }

  async function view() {
    const state = await load()
    const app = secrets ? await secrets.read('app') : null
    return {
      supported: { oauth: Boolean(secrets), vault: Boolean(credentials), mentions: Boolean(intake) }, redirectUri: REDIRECT_URI,
      app: app?.clientId ? { clientId: app.clientId, scopeMode: app.scopeMode === 'full' ? 'full' : 'scoped' } : null,
      accounts: state.accounts.map(publicAccount), rules: state.rules, lastRun: state.lastRun, running: Boolean(fullRun)
    }
  }

  function requireSecrets() {
    if (!secrets) throw new UserError('這版 Atelier 不支援在設定頁連結 Asana，請先更新 Atelier。')
  }

  async function saveApp(input) {
    requireSecrets()
    const clientId = typeof input?.clientId === 'string' ? input.clientId.trim() : ''
    const clientSecret = typeof input?.clientSecret === 'string' ? input.clientSecret.trim() : ''
    if (!/^[A-Za-z0-9]{4,64}$/.test(clientId)) throw new UserError('請填 Asana 應用程式的用戶端 ID。')
    const previous = await secrets.read('app')
    if (clientSecret && !/^[A-Za-z0-9_-]{8,200}$/.test(clientSecret)) throw new UserError('用戶端密鑰格式不正確。')
    // A blank secret keeps the saved one, so the page never needs to show it.
    const secret = clientSecret || (previous?.clientId === clientId ? previous.clientSecret : '')
    if (!secret) throw new UserError('請填 Asana 應用程式的用戶端密鑰。')
    await secrets.write('app', { clientId, clientSecret: secret, scopeMode: input.scopeMode === 'full' ? 'full' : 'scoped' })
    return view()
  }

  /**
   * The account a signed-in Asana user connects: the one asked for, or the one
   * this user already has. Another user never takes over an account's rules.
   */
  function accountOf(state, accountId, me) {
    const target = accountId ? state.accounts.find(row => row.id === accountId) : state.accounts.find(row => row.userGid === me.gid)
    if (accountId && !target) throw new UserError('找不到這個 Asana 帳號。')
    const sameUser = !target || (target.userGid ? target.userGid === me.gid
      : !target.email || target.email.toLowerCase() === me.email?.toLowerCase())
    if (!sameUser) throw new UserError('這次登入的是另一個 Asana 帳號。請用原本的帳號重新連結，或另外新增帳號。')
    return target
  }

  /** Saves how the account signs in now; its id, rules, imported tasks and read comments stay. */
  const saveAccount = (id, me, access) => store.update(state => {
    let row = state.accounts.find(item => item.id === id)
    if (!row) state.accounts.push(row = { id })
    for (const key of ['credential', 'credentialName', 'atelierProjectId']) delete row[key]
    Object.assign(row, { ...access, grant: randomUUID(), name: text(me.name), email: text(me.email), userGid: me.gid, workspaces: workspacesOf(me), connected: true, needsReconnect: false })
    // A migrated rule waits for its account's user before it knows whose tasks to import.
    for (const rule of state.rules) if (rule.accountId === id && !rule.assigneeGids.length) rule.assigneeGids = [me.gid]
  }).then(() => notices.healthy(id))

  /** Revokes and forgets an OAuth grant. Revocation is best effort; the local token is gone either way. */
  async function removeGrant(accountId) {
    if (!secrets) return
    await refreshing.get(accountId)?.catch(() => {})
    const [tokens, app] = await Promise.all([secrets.read(`account-${accountId}`), secrets.read('app')])
    if (tokens?.refreshToken && app?.clientId) await revokeGrant(app, tokens.refreshToken, network).catch(() => {})
    secrets.remove(`account-${accountId}`)
  }

  /** The same vault item has one grant, so it goes away with the last connected account that uses it. */
  async function releaseItem(credential) {
    const used = (await load()).accounts.some(row => row.kind === 'vault' && row.connected && row.credential === credential)
    if (!used) credentials?.release(credential)
  }

  async function startConnect(input) {
    requireSecrets()
    const app = await secrets.read('app')
    if (!app?.clientId) throw new UserError('請先填好 Asana 應用程式設定。')
    const accountId = input?.accountId ?? null
    if (accountId !== null && !(await load()).accounts.some(row => row.id === accountId)) throw new UserError('找不到這個 Asana 帳號。')
    const { url, pending } = beginAuthorization(app, now())
    await secrets.write('pending', { ...pending, accountId })
    return { url }
  }

  async function finishConnect(input) {
    requireSecrets()
    const code = typeof input?.code === 'string' ? input.code.trim() : ''
    if (!code || code.length > 2000) throw new UserError('請貼上 Asana 顯示的授權碼。')
    const pending = await secrets.read('pending')
    const app = await secrets.read('app')
    if (!pending?.verifier || !app?.clientId || now() - pending.createdAt > PENDING_TTL_MS) {
      secrets.remove('pending')
      throw new UserError('這次連結已逾時，請重新連結。')
    }
    let granted
    try {
      granted = await exchangeCode(app, pending, code, network, now())
    } catch (error) {
      if (rejectedGrant(error)) throw new UserError('Asana 不接受這個授權碼，請重新連結一次。')
      throw error
    } finally {
      // A code works once; the verifier goes with it.
      secrets.remove('pending')
    }
    const me = await userOf(granted.tokens.accessToken)
    if (me?.gid !== granted.user.gid) throw new Error('Asana returned a different user')
    const target = accountOf(await load(), pending.accountId, me)
    const id = target?.id ?? randomUUID()
    await secrets.write(`account-${id}`, granted.tokens)
    await saveAccount(id, me, { kind: 'oauth' })
    if (target?.kind === 'vault') await releaseItem(target.credential)
    return view()
  }

  /** Connects an account through a vault item with its personal access token, or switches a connected one to it. */
  async function connectItem(input) {
    if (!credentials) throw new UserError('這版 Atelier 不支援選擇保管庫項目，請先更新 Atelier。')
    const { credential, accountId = null } = input ?? {}
    if (!credentials.describe(credential)) throw new UserError('請重新選擇保管庫項目。')
    try {
      let me
      try {
        const token = (await credentials.read(credential)).trim()
        me = token ? await userOf(token) : null
      } catch (error) {
        if (error?.code === 'credential_vault_unavailable') throw new UserError('保管庫目前無法解密這個項目。')
        if (error?.status !== 401) throw error
      }
      if (!gid(me?.gid)) throw new UserError('這個保管庫項目不是有效的 Asana 個人存取權杖。')
      const target = accountOf(await load(), accountId, me)
      if (!accountId && target?.connected && !publicAccount(target).needsReconnect) throw new UserError('這個 Asana 帳號已經連結。')
      await saveAccount(target?.id ?? randomUUID(), me, { kind: 'vault', credential })
      if (target?.kind === 'oauth') await removeGrant(target.id)
      if (target?.kind === 'vault') await releaseItem(target.credential)
    } catch (error) {
      await releaseItem(credential)
      throw error
    }
    return view()
  }

  async function disconnect(input) {
    const state = await load()
    const account = state.accounts.find(row => row.id === input?.accountId)
    if (!account) throw new UserError('找不到這個 Asana 帳號。')
    if (account.kind === 'oauth') await removeGrant(account.id)
    // Rules and imported tasks stay; they resume when the account reconnects.
    await store.update(current => {
      const row = current.accounts.find(item => item.id === account.id)
      if (row) Object.assign(row, { connected: false, needsReconnect: false })
    })
    if (account.kind === 'vault') await releaseItem(account.credential)
    return view()
  }

  async function workflowOptions(projectId) {
    const workflows = (await call('workflow.list')).filter(row => row.status === 'active'
      && (row.appliesToAllProjects || row.projectIds?.includes(projectId)))
    const eligible = []
    for (const row of workflows) {
      if (agentWorkflowFor(await call('workflow.get', { id: row.id }), projectId)) eligible.push({ id: row.id, name: row.name })
    }
    return eligible
  }

  /** Choices for one rule, read live from the account and Atelier; each level needs the one before it. */
  async function options(input) {
    const state = await load()
    const result = { atelierProjects: (await call('project.list')).filter(row => row.status !== 'closed').map(row => ({ id: row.id, name: row.name })) }
    if (typeof input?.atelierProjectId === 'string' && input.atelierProjectId) result.workflows = await workflowOptions(input.atelierProjectId)
    if (!input?.accountId) return result
    const asana = clientFor(state, input.accountId)
    if (!asana) throw new UserError('這個 Asana 帳號需要重新連結。')
    const me = await asana.get('/users/me', { opt_fields: 'workspaces.gid,workspaces.name' })
    result.workspaces = (me?.workspaces ?? []).filter(row => gid(row?.gid)).map(row => ({ gid: row.gid, name: row.name ?? row.gid }))
    if (!gid(input.workspaceGid)) return result
    const [projects, users] = await Promise.all([
      asana.list('/projects', { workspace: input.workspaceGid, archived: false, opt_fields: 'name' }),
      asana.list('/users', { workspace: input.workspaceGid, opt_fields: 'name,email' })
    ])
    result.projects = projects.slice(0, optionLimit).map(row => ({ gid: row.gid, name: row.name }))
    result.users = users.slice(0, optionLimit).map(row => ({ gid: row.gid, name: row.name, email: row.email ?? null }))
    if (gid(input.projectGid)) {
      result.sections = (await asana.list(`/projects/${input.projectGid}/sections`, { opt_fields: 'name' })).map(row => ({ gid: row.gid, name: row.name }))
    }
    return result
  }

  async function validateWorkflows(rule, index) {
    try { await eligibleWorkflows(call, rule) } catch (error) {
      if (error instanceof RuleStopped) throw new UserError(`第 ${index + 1} 條規則的流程無法自動開始，請選第一步由 Codex 或 Claude 執行、且套用到這個 Atelier 專案的流程。`)
      throw error
    }
  }

  /**
   * What a draft rule would import now, read live with the rules above it, so
   * the person sees overlaps before saving. Nothing is written.
   */
  async function preview(input) {
    const saved = await load()
    const drafts = normalizeRules(input?.rules, saved.accounts, saved.rules)
    const state = await resolveLegacyUsers(saved)
    for (const draft of drafts) {
      if (draft.assigneeGids.length) continue
      const resolved = state.rules.find(row => row.id === draft.id && row.accountId === draft.accountId && row.workspaceGid === draft.workspaceGid)
      if (resolved) draft.assigneeGids = resolved.assigneeGids
    }
    const index = input?.index
    if (!Number.isSafeInteger(index) || !drafts[index]) throw new UserError('找不到要預覽的規則。')
    const rule = { ...drafts[index], enabled: true }
    if (!rule.assigneeGids.length) throw new UserError('請先選擇負責人。')
    await validateWorkflows(rule, index)
    const ruleset = drafts.map((row, position) => position === index ? rule : row).slice(0, index + 1)
    const fetched = new Map()
    for (const row of ruleset) {
      if (!row.enabled) continue
      const asana = clientFor(state, row.accountId)
      try { fetched.set(row.id, asana ? await readRuleTasks(asana, row) : null) } catch (error) {
        if (row === rule) throw new UserError(failureOf(error).failure === 'asana' ? 'Asana 讀取失敗，請稍後再試。' : '這個 Asana 帳號需要重新連結。')
        fetched.set(row.id, null)
      }
    }
    if (!fetched.get(rule.id)) throw new UserError('這個 Asana 帳號需要重新連結。')
    const copyOf = copiesFor(fetched, rule)
    const matches = [...fetched.get(rule.id).values()].filter(task => matchesRule(task, rule))
    const linked = new Set(matches.length ? (await call('external.links', { source: SOURCE, externalIds: matches.map(task => task.gid) })).map(link => link.externalId) : [])
    const tasks = matches.map(task => {
      const owner = ownerOf(task, ruleset, copyOf, rule.accountId)
      const status = linked.has(task.gid) || state.ownership[task.gid] ? 'linked'
        : owner?.rule.id !== rule.id ? (owner?.deferred ? 'deferred' : 'higher') : 'new'
      const section = task.memberships?.find(row => row?.project?.gid === rule.projectGid)?.section
      return { gid: task.gid, name: typeof task.name === 'string' ? task.name : '', assignee: task.assignee?.name ?? null,
        section: section?.name ?? null, url: taskUrl(task), status, ...(status === 'higher' ? { owner: owner?.rule.name ?? null } : {}) }
    })
    const count = status => tasks.filter(task => task.status === status).length
    return { total: tasks.length, counts: { new: count('new'), linked: count('linked'), higher: count('higher'), deferred: count('deferred') },
      tasks: tasks.slice(0, previewLimit) }
  }

  async function saveRules(input) {
    const state = await load()
    const rules = normalizeRules(input?.rules, state.accounts, state.rules)
    if (rules.some(rule => rule.mentions) && !intake) throw new UserError('這版 Atelier 不支援處理 tag 我的留言，請先更新 Atelier。')
    const previous = new Map(state.rules.map(rule => [rule.id, rule]))
    for (const [index, rule] of rules.entries()) {
      if (needsWorkflowCheck(rule, previous.get(rule.id))) await validateWorkflows(rule, index)
    }
    // The person's own save is what lets this package add to tasks in the project.
    const mentionProjects = list => new Set(list.filter(rule => rule.mentions).map(rule => rule.atelierProjectId))
    const wanted = mentionProjects(rules)
    if (intake) for (const id of wanted) intake.authorize(id, true)
    await store.update(current => {
      // Validation can wait on the host. Never overwrite a newer switch, order or repair.
      if (!isDeepStrictEqual(current.rules, state.rules)) {
        throw new UserError('規則剛被其他操作更新，請重新開啟設定後再儲存。')
      }
      current.rules = normalizeRules(rules, current.accounts, current.rules)
      // A scope no rule watches any more starts afresh when it is switched on again.
      const watched = new Set(current.rules.filter(rule => rule.enabled && rule.mentions).map(rule => `${rule.accountId}:${rule.workspaceGid}`))
      if (current.mentions) current.mentions = Object.fromEntries(Object.entries(current.mentions).filter(([key]) => watched.has(key)))
    })
    if (intake) for (const id of mentionProjects(state.rules)) if (!wanted.has(id)) intake.authorize(id, false)
    return view()
  }

  async function authorizeService({ account, userGid, credential }) {
    const row = (await load()).accounts.find(c => c.id === account && c.connected && !c.needsReconnect)
    if (!row || row.userGid !== userGid || (row.credential ?? row.kind) !== credential) throw accountError()
    try {
      const token = await tokenProvider(row)()
      if ((await userOf(token))?.gid !== row.userGid) throw accountError()
      await notices.healthy(row.id)
      return 'Bearer ' + token
    } catch (error) {
      if (error?.account || error?.status === 401) await refused(row)
      throw error
    }
  }

  return { store, load, authorizeService, run, writebackOnly, view, saveApp, startConnect, finishConnect, connectItem, disconnect, options, preview, saveRules,
    isRunning: () => active }
}
