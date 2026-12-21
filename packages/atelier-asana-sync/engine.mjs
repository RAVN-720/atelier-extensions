import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { asanaClient } from './client.mjs'
import { beginAuthorization, exchangeCode, refreshTokens, rejectedGrant, revokeGrant, PENDING_TTL_MS, REDIRECT_URI } from './oauth.mjs'
import { createStore, migrateLegacy, readLegacyConfig } from './store.mjs'
import { UserError, gid, matchesRule, needsWorkflowCheck, normalizeRules, ownerOf } from './rules.mjs'
import { SOURCE, RuleStopped, agentWorkflowFor, copiesFor, eligibleWorkflows, importRule, readRuleTasks, refreshRelations, settlePending, syncParents, taskUrl } from './import.mjs'
import { writeBack } from './writeback.mjs'
import { importMentions } from './mentions.mjs'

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
  if (Number.isInteger(error?.status) && /^Asana/.test(error.message)) return { failure: 'asana', httpStatus: error.status }
  return { failure: 'atelier' }
}

const accountError = () => Object.assign(new Error('Asana account needs reconnecting'), { account: true })

const publicAccount = account => ({ id: account.id, kind: account.kind, name: account.name, email: account.email,
  workspaces: account.workspaces, connected: account.connected, needsReconnect: account.needsReconnect })

/**
 * One installation's Asana sync: connected accounts, rules in priority order,
 * the import and writeback runs, and what the settings page reads and saves.
 * `secrets` is the host's encrypted store; `legacyToken(account)` reads the
 * version 1 token from the project vault. `intake` is the host's grant-checked
 * way to add to existing work, absent on hosts without it.
 */
export function createEngine({ dir, secrets, legacyToken, call, intake = null, network = fetch, now = Date.now }) {
  const store = createStore(dir)
  const refreshing = new Map()

  async function load() {
    const state = await store.read()
    if (state) return state
    // Version 1 kept one rule in config.json; its links become that rule's imports.
    return store.update(current => current, async () => {
      const config = await readLegacyConfig(dir)
      return migrateLegacy(config, config ? await call('external.links', { source: SOURCE }) : [])
    })
  }

  async function markReconnect(accountId) {
    await store.update(state => {
      const account = state.accounts.find(row => row.id === accountId)
      if (account) account.needsReconnect = true
    })
  }

  function tokenProvider(account) {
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
            if (rejectedGrant(error)) { await markReconnect(account.id); throw accountError() }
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
    return asanaClient(tokenProvider(account), network)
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
        if (error?.account || error?.status === 401) await markReconnect(account.id)
        continue
      }
      if (!gid(user?.gid) || (account.email && user.email?.toLowerCase() !== account.email.toLowerCase())) {
        await markReconnect(account.id)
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

  async function syncOnce(trigger) {
    const startedAt = now()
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
        const asana = clientFor(state, rule.accountId)
        if (!asana || !rule.assigneeGids.length) { Object.assign(counts, { failure: 'account' }); fetched.set(rule.id, null); continue }
        try {
          const tasks = await readRuleTasks(asana, rule)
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
          const imported = await importRule({ rule, rules: enabled, fetched, asana: clientFor(state, rule.accountId), call, store, links, counts })
          parents.push(...imported.map(parent => ({ projectId: rule.atelierProjectId, parent })))
        } catch (error) {
          Object.assign(counts, failureOf(error))
        }
        result.totals.imported += counts.imported
      }
      if (intake) {
        await importMentions({ rules: enabled, accounts: (await store.read()).accounts, clientFor: accountId => clientFor(state, accountId), call, intake, store, now,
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
        const asana = clientFor(state, accountId)
        if (!asana) continue
        try {
          parents.push(...await refreshRelations({ asana, call, entries, counts: result.totals }))
        } catch (error) {
          Object.assign(result, { relations: failureOf(error) })
        }
      }
      await syncParents(call, parents, result.totals)
      await writeBack({ state: await store.read(), clientFor: accountId => clientFor(state, accountId), call, store, counts: result.writeback })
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

  async function view() {
    const state = await load()
    const app = secrets ? await secrets.read('app') : null
    return {
      supported: { oauth: Boolean(secrets), mentions: Boolean(intake) }, redirectUri: REDIRECT_URI,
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
      throw new UserError('這次連結已逾時，請重新按「連結 Asana」。')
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
    const asana = asanaClient(granted.tokens.accessToken, network)
    const me = await asana.get('/users/me', { opt_fields: 'gid,name,email,workspaces.gid,workspaces.name' })
    if (me?.gid !== granted.user.gid) throw new Error('Asana returned a different user')
    const workspaces = (me.workspaces ?? []).filter(row => gid(row?.gid)).map(row => ({ gid: row.gid, name: typeof row.name === 'string' ? row.name : null }))
    const state = await load()
    const target = pending.accountId
      ? state.accounts.find(row => row.id === pending.accountId)
      : state.accounts.find(row => row.userGid === me.gid)
    if (pending.accountId && !target) throw new UserError('找不到這個 Asana 帳號。')
    const sameUser = !target || (target.userGid ? target.userGid === me.gid
      : !target.email || target.email.toLowerCase() === granted.user.email?.toLowerCase())
    if (!sameUser) throw new UserError('這次登入的是另一個 Asana 帳號。請用原本的帳號重新連結，或另外新增帳號。')
    const id = target?.id ?? randomUUID()
    await secrets.write(`account-${id}`, granted.tokens)
    await store.update(current => {
      let row = current.accounts.find(item => item.id === id)
      if (!row) current.accounts.push(row = { id })
      Object.assign(row, { kind: 'oauth', name: granted.user.name, email: granted.user.email, userGid: me.gid, workspaces,
        connected: true, needsReconnect: false })
      delete row.credentialName
      delete row.atelierProjectId
    })
    return view()
  }

  async function disconnect(input) {
    const state = await load()
    const account = state.accounts.find(row => row.id === input?.accountId)
    if (!account) throw new UserError('找不到這個 Asana 帳號。')
    if (account.kind === 'oauth' && secrets) {
      const [tokens, app] = await Promise.all([secrets.read(`account-${account.id}`), secrets.read('app')])
      // Revocation is best effort; the local token is gone either way.
      if (tokens?.refreshToken && app?.clientId) await revokeGrant(app, tokens.refreshToken, network).catch(() => {})
      secrets.remove(`account-${account.id}`)
    }
    // Rules and imported tasks stay; they resume when the account reconnects.
    await store.update(current => {
      const row = current.accounts.find(item => item.id === account.id)
      if (row) Object.assign(row, { connected: false, needsReconnect: false })
    })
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

  return { store, load, run, writebackOnly, view, saveApp, startConnect, finishConnect, disconnect, options, preview, saveRules,
    isRunning: () => active }
}
