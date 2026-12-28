'use strict'
const { AsyncLocalStorage } = require('node:async_hooks')
const { randomUUID } = require('node:crypto')
const { createGitHub, GitHubError } = require('./github.cjs')
const { skipChoices, skipReceipt, prepareStore, createStore, resolver, ruleOf, ownerName, outdate, round, triggers } = require('./sync.cjs')
const { migrate } = require('./migrate.cjs')
const { parsePull, readPullRequest } = require('./pull-request.cjs')

const interval = 5 * 60_000
const requestsPerRound = 600
/** Errors a person fixes by connecting again or picking another item. */
const reauth = new Set(['unauthorized', 'other_account', 'oauth_reauth', 'oauth_not_connected', 'credential_not_granted', 'credential_not_found'])
const reasons = {
  unauthorized: 'GitHub 不接受這個憑證，請重新連接或更換。',
  other_account: '這個憑證屬於另一個 GitHub 帳號，請新增連線。',
  not_github: '請選擇 GitHub 的連線或權杖。',
  not_token: '這個保管庫項目不是有效的權杖。',
  personal: '這個連線只有你能使用，背景同步讀不到。請再按一次連接 GitHub，在「誰能使用」選擇專案共用。',
  project_gone: '目的專案已封存或刪除，請選擇另一個專案。',
  workflow_gone: '新任務的工作流程已停用，或不適用這個專案，請重新選擇。',
  not_personal: '這個憑證讀不到 GitHub 帳號，請使用你本人的權杖。',
  oauth_reauth: 'GitHub 授權已失效，請重新連接。',
  oauth_not_connected: '這個 GitHub 帳號的連線已移除，請重新連接。',
  oauth_app_missing: '管理員移除了 Atelier 的 GitHub 設定，請管理員到 設定 → 憑證 → 連線應用程式 重新設定。',
  credential_not_granted: '請重新連接或重新選擇憑證。',
  credential_not_found: '保管庫項目已刪除，請重新連接或重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
  rate_limited: 'GitHub 的讀取額度用完，額度恢復後會繼續。',
  not_found: 'GitHub 找不到這個 PR，或這個連線不能讀取它。',
  forbidden: '這個 GitHub 連線沒有讀取權限。',
  file_not_found: '這個 PR 沒有這個檔案。',
  thread_not_found: '這個 PR 沒有這個審查討論。',
}
const explain = (e) => reasons[e?.code] || '目前無法讀取 GitHub，稍後會重試。'

exports.activateConnections = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  db.exec('CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  prepareStore(db)
  const closing = new AbortController()
  /** Rounds under way by connection, what to read once they end, list refreshes, and how the last round went by connection and by rule. */
  const running = new Map(), waiting = new Map(), listing = new Map(), statuses = new Map(), ruleStatuses = new Map()
  let closed = false, pending = 0
  /** Runs work as this package's own timers do, without the person whose call started it: rounds act the same either way. */
  const background = AsyncLocalStorage.snapshot()
  const invalid = (message) => {
    throw new context.commands.ValidationError(message)
  }

  const all = () => db.prepare('SELECT data FROM connections ORDER BY rowid').all().map((r) => JSON.parse(r.data))
  const read = (id) => JSON.parse(db.prepare('SELECT data FROM connections WHERE id=?').get(String(id))?.data ?? 'null')
  const save = (c) =>
    db.prepare('INSERT INTO connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(c.id, JSON.stringify(c))
  function transact(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  /** Keeps the database open while `work` runs, also past disposal. */
  async function hold(work) {
    pending++
    try {
      return await work()
    } finally {
      if (!--pending && closed) db.close()
    }
  }

  /** The broker's connection behind a handle; null for a vault item with a token. */
  const broker = (credential) => {
    try {
      return ws.oauth.connection(credential)
    } catch {
      return null
    }
  }
  /** Tokens are asked for at each use: a broker token changes every few hours, a vault item whenever the person edits it. */
  function client({ credential, kind }, signal, budget) {
    let saved
    return createGitHub({
      signal: signal ? AbortSignal.any([closing.signal, signal]) : closing.signal,
      budget,
      token: kind === 'oauth'
        // A refresh ends the old token for everyone, so the broker must know which one was refused.
        ? async (rejected) => (await ws.oauth.accessToken(credential, rejected ? { fresh: true, rejected } : undefined)).token
        : (rejected) => (rejected ? Promise.reject(new GitHubError('unauthorized')) : (saved ??= vaultToken(credential))),
    })
  }
  async function vaultToken(credential) {
    const value = (await ws.credentials.read(credential)).trim()
    if (!/^[!-~]{1,8192}$/.test(value) || value.startsWith('{')) throw new GitHubError('not_token')
    return value
  }

  /** What a connection syncs with now: its rules, or the setting of 2.0.0 that waits for a repository. */
  const followed = (c) => [...c.rules, ...(c.template ? [c.template] : [])]
  /** Projects kept accessible for items only, for all connections. */
  const held = createStore(db, '')
  /**
   * Handles and project access are shared by all connections and rules, so each goes away only with its last user. An
   * item Atelier recorded without taking it over is a user too while its repository syncs: it is finished in that
   * project, whatever its rule says now. Only the page may change access, so `list` looks again.
   */
  function settle({ credential, rules = [] }) {
    const rows = all(), needed = new Set(), waiting = new Set(), given = held.get('held') ?? []
    for (const c of rows) for (const rule of followed(c)) if (rule.enabled) needed.add(rule.projectId)
    const projects = new Set([...rules.map((rule) => rule.projectId), ...given])
    for (const c of rows) {
      const store = createStore(db, c.id), tried = store.tried()
      if (!tried.length) continue
      const known = new Map(store.repositories().map((r) => [r.id, r])), follow = resolver(c.rules)
      for (const { key, target, repository, name, projectId, recorded } of tried) {
        if (!projectId || needed.has(projectId)) continue
        if (!recorded) {
          // Asked while there is still access; afterwards nobody could tell.
          try {
            if (!ws.intake.tracked({ projectId, key, target })) continue
          } catch {
            continue
          }
          store.record(key)
        }
        if (follow(known.get(repository) ?? { id: repository, owner: null, name })?.enabled) waiting.add(projectId)
      }
    }
    if (waiting.size) {
      const present = new Set(visibleProjects()?.map((p) => p.id))
      for (const projectId of waiting)
        if (!present.has(projectId)) waiting.delete(projectId)
        else if (!given.includes(projectId)) ws.intake.authorize(projectId, true)
    }
    for (const projectId of projects) if (!needed.has(projectId) && !waiting.has(projectId)) ws.intake.authorize(projectId, false)
    if (given.length || waiting.size) held.set('held', [...waiting])
    if (credential && !rows.some((c) => c.credential === credential)) ws.credentials.release(credential)
  }
  /** The person's own words need no rule to outdate a draft: hands over all that wait, before access may go. */
  async function outdateOwn(id, c = read(id)) {
    if (!c) return
    const store = createStore(db, id), names = new Map(store.repositories().map((r) => [r.id, r.name]))
    for (const item of store.own())
      if (await outdate({ intake: ws.intake, store, account: c.account, item, name: names.get(item.repository) ?? item.name }).catch(() => false)) {
        store.handle(item.key)
        store.dequeue(item.key)
      }
  }

  const visibleProjects = () => {
    try {
      return ws.intake.projects()
    } catch {
      return undefined
    }
  }
  /** Why new tasks cannot go where they are meant to; `undefined` where only the page may ask. */
  function destination({ projectId, workflowId }, projects) {
    if (!projects) return undefined
    const project = projects.find((p) => p.id === projectId)
    return !project ? 'project_gone' : workflowId && !project.workflows.some((w) => w.id === workflowId) ? 'workflow_gone' : null
  }

  /** The account's repositories as GitHub lists them now. Rules learn their owner's id and present name from it. */
  function listed(id, found) {
    const store = createStore(db, id), now = Date.now()
    transact(() => {
      const c = read(id), before = store.repositories()
      if (c.template && found.length) {
        const { template } = c
        const scopes = new Map(found.map((r) => [ownerName(r.name), { type: 'owner', id: r.owner, name: r.name.split('/')[0] }]))
        for (const scope of scopes.values()) c.rules.push({ id: randomUUID(), scope, ...template, revision: 1 })
        delete c.template
      }
      const owners = new Map(found.map((r) => [r.id, r.owner]))
      store.list(found, now)
      // An owner that came from 2.0.0 is only a name until here.
      for (const rule of c.rules) {
        if (rule.scope.type !== 'owner' || rule.scope.id !== null) continue
        const known = before.filter((r) => ruleOf([rule], r))
        const owner = found.find((r) => r.owner !== null && ownerName(r.name) === ownerName(rule.scope.name))?.owner ?? known.map((r) => owners.get(r.id)).find(Number.isSafeInteger)
        if (owner === undefined) continue
        rule.scope.id = owner
        for (const r of known) store.setOwner(r.id, owner)
      }
      const seen = new Set()
      c.rules = c.rules.filter(({ scope: { type, id } }) => id === null || (!seen.has(type + id) && seen.add(type + id)))
      const name = namesOf(store.repositories())
      for (const { scope } of c.rules) scope.name = name(scope) ?? scope.name
      save(c)
      store.cover(c.rules, now)
    })
    background(() => hold(() => outdateOwn(id)))
  }
  /** The present names of scopes, while a repository of them can be read. */
  function namesOf(rows) {
    const names = new Map()
    for (const { id, name, owner, missing } of rows) {
      if (missing !== null) continue
      names.set('repository' + id, name)
      if (owner !== null) names.set('owner' + owner, name.split('/')[0])
    }
    return ({ type, id }) => names.get(type + id)
  }

  async function sync(id, signal, { rules, again, gone }) {
    const config = read(id)
    if (closed || !config) return
    const store = createStore(db, id)
    const paused = store.get('retryAt')
    if (paused > Date.now()) return void statuses.set(id, { ...statuses.get(id), retryAt: paused })
    const alive = () => !closed && read(id)?.revision === config.revision
    const broken = new Map(), delivered = new Map()
    const followed = config.rules.filter((rule) => rule.enabled && rules.has(rule.id))
    let failure = null
    try {
      for (const { id: rule, projectId } of followed) {
        if (gone.get(rule)) broken.set(rule, gone.get(rule))
        else if (gone.get(rule) === null) store.set('blocked:' + rule, null)
        else
          try {
            ws.intake.watched({ projectId })
          } catch (e) {
            if (e.code !== 'intake_not_authorized') throw e
            broken.set(rule, 'project_gone')
          }
      }
      await round({
        client: client(config, signal, requestsPerRound), app: config.kind === 'oauth', account: config.account, login: config.login,
        store, skips, intake: ws.intake, rules: () => read(id)?.rules ?? [], only: rules, again, broken, delivered, alive,
        onLogin: (login) => save({ ...read(id), login }), onList: (found) => listed(id, found),
      })
    } catch (e) {
      failure = e
    }
    if (!alive()) return
    for (const { id: rule, revision } of followed) {
      // What a changed rule met says nothing about the rule as it is now.
      if (read(id).rules.find((r) => r.id === rule)?.revision !== revision) continue
      if (broken.has(rule)) ruleStatuses.set(rule, { ...ruleStatuses.get(rule), error: reasons[broken.get(rule)] })
      else if (!failure) ruleStatuses.set(rule, { at: Date.now(), delivered: delivered.get(rule) ?? 0 })
    }
    // With every rule stopped nothing was asked of GitHub, so an earlier answer of it still stands.
    if (!failure && followed.every((rule) => broken.has(rule.id))) return
    answered(id, failure)
  }
  /** How the last call for this account went. */
  function answered(id, failure) {
    const limited = failure?.code === 'rate_limited'
    const retryAt = limited ? (failure.retryAt ?? Date.now() + 60_000) : null
    createStore(db, id).set('retryAt', retryAt)
    statuses.set(id, { retryAt, error: failure && !limited ? explain(failure) : null, reauth: reauth.has(failure?.code) })
  }

  const enabledRules = (id) => read(id)?.rules.filter((rule) => rule.enabled) ?? []
  /**
   * Reads the repositories of these rules now, or right after the round under way: `changed` rules always, and those a
   * person wants tried `again` where that round may have passed something.
   */
  function run(id, ids, { again = false, changed = false } = {}) {
    const job = running.get(id)
    if (job) {
      const store = createStore(db, id), rows = new Map(store.repositories().map((r) => [r.id, r])), follow = resolver(read(id).rules)
      const failed = new Set([...[...rows.values()].filter((r) => r.error), ...store.undelivered().map((item) => rows.get(item.repository) ?? orphan(item))].map((r) => follow(r)?.id))
      const missed = (rule) => !job.rules.has(rule) || failed.has(rule)
      const next = ids.filter((rule) => changed || (again && missed(rule)))
      if (!next.length) return
      const queued = waiting.get(id) ?? { rules: new Set(), again: new Set() }
      for (const rule of next) {
        queued.rules.add(rule)
        if (again) queued.again.add(rule)
      }
      waiting.set(id, queued)
    } else start(id, { rules: new Set(ids), again: new Set(again ? ids : []) })
  }
  function start(id, { rules, again }) {
    const followed = enabledRules(id).filter((rule) => rules.has(rule.id))
    if (!followed.length) return
    const projects = visibleProjects()
    const controller = new AbortController(), gone = new Map(followed.map((rule) => [rule.id, destination(rule, projects)]))
    running.set(id, { controller, rules })
    background(() => hold(() => sync(id, controller.signal, { rules, again, gone }))).catch(() => {}).finally(() => {
      running.delete(id)
      const next = waiting.get(id)
      waiting.delete(id)
      if (closed) return
      // The round of a removed connection may have written after the removal.
      if (!read(id)) createStore(db, id).clear()
      else if (next) start(id, next)
    })
  }
  const runRules = (id, options) => run(id, enabledRules(id).map((rule) => rule.id), options)
  const runAll = () => {
    for (const c of all()) if (c.template) discover(c)
      else if (!running.has(c.id)) runRules(c.id)
  }
  /** Without a repository there is nothing to read but the list, as often as a round reads it. */
  function discover({ id, template }) {
    const store = createStore(db, id)
    if (!template.enabled || store.get('retryAt') > Date.now() || Date.now() - store.get('listed') <= 30 * 60_000) return
    background(() => refresh(id)).then(() => closed || !read(id) || answered(id, null), (e) => closed || !read(id) || answered(id, e)).catch(() => {})
  }
  /** Reads the account's repository list again, for a person who just changed it on GitHub. */
  function refresh(id) {
    if (!listing.has(id))
      listing.set(id, hold(async () => {
        const { credential, kind, account, revision } = read(id)
        const github = client({ credential, kind })
        if ((await github.user()).account !== account) throw new GitHubError('other_account')
        const found = await github.repositories(kind === 'oauth')
        if (closed || read(id)?.revision !== revision) return
        const waited = !!read(id).template
        listed(id, found)
        if (waited) runRules(id)
      }).finally(() => listing.delete(id)))
    return listing.get(id)
  }

  for (const c of all()) if (!c.rules) transact(() => save(migrate(db, c)))
  const timer = setInterval(runAll, interval)
  timer.unref()
  // Host intake and credential access become available only after activate() returns.
  queueMicrotask(() => { if (!closed) runAll() })
  context.onDispose(() => {
    clearInterval(timer)
    closed = true
    closing.abort()
    if (!pending) db.close()
  })

  /** What an item says about its repository, for one that is no longer listed. */
  const orphan = (item) => ({ id: item.repository, owner: null, name: item.name })
  const shown = ({ key, kind, name, number, url }) => ({
    key, kind, name: `${name}#${number}`, url: /^https:\/\/github\.com\//.test(url) ? url : `https://github.com/${name}/pull/${number}`,
  })
  function describe(c, projects) {
    const { id, login, credential, kind, rules } = c
    const link = broker(credential), item = ws.credentials.describe(credential), status = statuses.get(id), job = running.get(id)
    const store = createStore(db, id), rows = store.repositories(), readable = rows.filter((r) => r.missing === null)
    const known = new Map(rows.map((r) => [r.id, r])), follow = resolver(rules), ownerRule = resolver(rules.filter((rule) => rule.scope.type === 'owner'))
    /** By rule: its repositories, and whether its scope is listed at all. */
    const mine = Map.groupBy(rows, (r) => follow(r)?.id), present = new Set(rows.flatMap((r) => [follow(r)?.id, ownerRule(r)?.id]))
    const lost = !item ? (kind === 'oauth' ? 'oauth_not_connected' : 'credential_not_found')
      : item.available === false ? 'credential_vault_unavailable'
      : link && link.status !== 'ok' ? 'oauth_reauth' : null
    const owners = new Map(readable.filter((r) => r.owner !== null).map((r) => [r.owner, { id: r.owner, name: r.name.split('/')[0] }]))
    const undelivered = Map.groupBy(store.undelivered(), (item) => follow(known.get(item.repository) ?? orphan(item))?.id)
    const undeliveredOf = (id) => (undelivered.get(id) ?? []).map(shown)
    return {
      id, login, kind,
      credential: kind === 'oauth' ? null : item,
      /** What 重新連接 signs in to again; the same person even after a rename. */
      broker: link?.id ?? null,
      installUrl: link?.installUrl ?? null,
      reauth: !!lost || !!status?.reauth,
      error: reasons[lost] ?? status?.error ?? null,
      retryAt: status?.retryAt > Date.now() ? status.retryAt : null,
      busy: !!job || listing.has(id),
      /** The project the authorization belongs to, proposed for new rules. */
      projectId: item?.projectId ?? null,
      /** The setting of 2.0.0 that becomes rules once a repository can be read. */
      pending: c.template ? { projectId: c.template.projectId, enabled: c.template.enabled } : null,
      owners: [...owners.values()],
      available: readable.map((r) => ({ id: r.id, name: r.name, private: r.private, owner: r.owner })),
      rules: rules.map((rule) => {
        const { scope } = rule, last = ruleStatuses.get(rule.id), gone = rule.enabled && destination(rule, projects)
        const unreadable = (mine.get(rule.id) ?? []).filter((r) => r.missing !== null || (rule.enabled && r.error)).map((r) => ({ id: r.id, name: r.name, retry: r.missing === null && r.error === 'failed' }))
        return {
          id: rule.id, scope,
          projectId: rule.projectId, workflowId: rule.workflowId, enabled: rule.enabled,
          // A switch added by a later version is off in the rules from before.
          triggers: Object.fromEntries(triggers.map((name) => [name, rule.triggers[name] === true])), bots: rule.bots,
          /** The owner's rule that a repository's own rule stands in for. */
          replaces: scope.type === 'repository' ? ((known.has(scope.id) && ownerRule(known.get(scope.id))?.scope.name) || null) : null,
          error: reasons[gone] ?? last?.error ?? null,
          /** Repositories of this rule that cannot be read: gone from the account's list, or refused on the last read. */
          unreadable: present.has(rule.id) ? unreadable : [{ id: scope.id, name: scope.name, retry: false }],
          /** What could not be handed to Atelier after every try. */
          undelivered: undeliveredOf(rule.id),
          synced: last?.at ?? null,
          delivered: last?.delivered ?? null,
          busy: !!job?.rules.has(rule.id),
        }
      }),
      /** What waited for a repository that has no rule any more. */
      undelivered: undeliveredOf(undefined),
    }
  }

  /** Saves the rules, and lets every repository follow them from this moment on. The round under way notices by itself. */
  function follow(c, rules) {
    transact(() => {
      save({ ...c, rules })
      createStore(db, c.id).cover(rules, Date.now())
    })
  }
  /** The scope a person picked, when the account can read it. */
  function scopeOf(scope, rows) {
    if (!['owner', 'repository'].includes(scope?.type) || !Number.isSafeInteger(scope.id)) return null
    const picked = { type: scope.type, id: scope.id }
    const name = namesOf(rows)(picked)
    return name === undefined ? null : { ...picked, name }
  }

  const { allowed } = require('./requests.cjs')
  context.onDispose(require('./operations.cjs').register(context,
    origin => all().filter(c => allowed(ws, origin, c.credential, followed(c).map(rule => rule.projectId)))
      .map(c => ({ ...c, account: c.id, owner: c.account, label: c.login })),
    async c => {
      const value = c.kind === 'oauth' ? (await ws.oauth.accessToken(c.credential)).token : await vaultToken(c.credential)
      const person = await createGitHub({ signal: closing.signal, token: () => value }).user()
      if (person.account !== c.owner) invalid(reasons.other_account)
      return 'Bearer ' + value
    }))

  const skips = require('./source-skips.cjs').createSkipRules(context, 'GitHub', async source => {
    const { projectId, taskId, target, key } = source || {}
    const pull = parsePull(target)
    if (!projectId || !taskId || !pull) return []
    const suffix = target.slice(('https://github.com/' + pull.name + '/pull/' + pull.number).length)
    if (suffix && !/^#discussion_r[1-9]\d*$/.test(suffix)) return []
    const thread = suffix ? Number(suffix.slice('#discussion_r'.length)) : null
    const { number } = pull
    for (const c of all()) {
      if (key && !key.startsWith('github:' + c.account + ':')) continue
      const store = createStore(db, c.id)
      const repo = store.repositories().find(r => r.missing === null && r.name.toLowerCase() === pull.name.toLowerCase())
      if (!repo || store.task(projectId, repo.id, number) !== taskId) continue
      // Older events and core drafts have a verified PR, but no unambiguous sender.
      if (!key) return skipChoices(repo, { number })
      const receipt = store.get(skipReceipt(projectId, repo.id, number, thread))
      if (!receipt && store.handled(key)) return skipChoices(repo, { number })
      if (receipt?.key === key && receipt.target === target && receipt.taskId === taskId)
        return skipChoices(repo, { number, sender: receipt.sender, from: receipt.from })
    }
    return []
  })

  const commands = {
    list() {
      if (held.get('held')?.length) settle({})
      const projects = ws.intake.projects()
      return { projects, connections: all().map((c) => describe(c, projects)) }
    },
    /** A GitHub account, authorized either way. The same account again replaces its authorization; `id` pins the account. */
    async connect({ id, credential }) {
      const item = ws.credentials.describe(credential)
      if (!item) invalid(reasons.credential_not_granted)
      try {
        const link = broker(credential)
        if (link && link.provider !== 'github') throw new GitHubError('not_github')
        // Background rounds run without the person, so a connection kept to them would never sync.
        if (!background(() => ws.credentials.describe(credential))) throw new GitHubError('personal')
        const kind = link ? 'oauth' : 'token'
        const github = client({ credential, kind })
        const person = await github.user().catch((e) => {
          throw e.code === 'forbidden' ? new GitHubError('not_personal') : e
        })
        const found = await github.repositories(!!link).catch((e) => {
          if (['unauthorized', 'offline'].includes(e.code)) throw e
          return null
        })
        if (closed) return
        const pinned = id === undefined ? null : read(id)
        if (id !== undefined && !pinned) throw new GitHubError('credential_not_granted')
        if (pinned && pinned.account !== person.account) throw new GitHubError('other_account')
        const previous = pinned ?? all().find((c) => c.account === person.account)
        const next = { ...(previous ?? { id: randomUUID(), rules: [] }), ...person, credential, kind, revision: (previous?.revision ?? 0) + 1 }
        save(next)
        if (found) listed(next.id, found)
        // The pause was the old credential's.
        createStore(db, next.id).set('retryAt', null)
        statuses.delete(next.id)
        running.get(next.id)?.controller.abort()
        if (previous) settle({ credential: previous.credential })
        runRules(next.id, { changed: true })
        return { id: next.id }
      } catch (e) {
        if (!closed) {
          // 訊息匣 got the item from the same pick; only what that pick gave it goes back.
          ws.credentials.withdrawShared(credential)
          settle({ credential })
        }
        invalid(explain(e))
      }
    },
    /** Changes the rule `rule`, or adds one with these settings for each of `scopes`: all of them or none. */
    async configure({ id, rule: ruleId, scopes, projectId, workflowId, enabled, triggers: chosen, bots }) {
      const c = read(id)
      if (!c) invalid('請重新整理連線。')
      const previous = ruleId === undefined ? null : c.rules.find((rule) => rule.id === ruleId)
      if (previous === undefined) invalid('請重新整理連線。')
      if (previous && scopes !== undefined) invalid('同步對象不能更改，請新增另一條規則。')
      let targets = [previous?.scope]
      if (!previous) {
        const rows = createStore(db, id).repositories()
        targets = Array.isArray(scopes) ? scopes.map((scope) => scopeOf(scope, rows)) : []
        if (!targets.length || targets.includes(null)) invalid('請選擇同步對象。')
        targets = [...new Map(targets.map((scope) => [scope.type + scope.id, scope])).values()]
        const taken = targets.find((target) => c.rules.some(({ scope }) => scope.type === target.type && scope.id === target.id))
        if (taken) invalid('這個同步對象已經有規則。')
      }
      if (typeof enabled !== 'boolean') invalid('請選擇專案。')
      // A rule whose project or workflow is gone can still be paused.
      if (!previous || enabled || projectId !== previous.projectId || (workflowId || null) !== previous.workflowId) {
        const project = ws.intake.projects().find((p) => p.id === projectId)
        if (!project) invalid('請選擇專案。')
        if (workflowId && !project.workflows.some((w) => w.id === workflowId)) invalid('請選擇這個專案的工作流程。')
      }
      if (typeof bots !== 'boolean' || !triggers.every((name) => typeof chosen?.[name] === 'boolean')) invalid('請重新選擇開任務的時機。')
      if (enabled && !triggers.some((name) => chosen[name])) invalid('請至少開啟一個開任務的時機。')
      const next = targets.map((scope) => ({
        id: previous?.id ?? randomUUID(), scope, projectId, workflowId: workflowId || null, enabled,
        triggers: Object.fromEntries(triggers.map((name) => [name, chosen[name]])), bots, revision: (previous?.revision ?? 0) + 1,
      }))
      if (enabled) ws.intake.authorize(projectId, true)
      follow(c, previous ? c.rules.map((rule) => (rule === previous ? next[0] : rule)) : [...c.rules, ...next])
      await outdateOwn(id)
      settle({ rules: previous ? [previous] : [] })
      const ids = next.map((rule) => rule.id), last = previous && ruleStatuses.get(previous.id)
      if (last) ruleStatuses.set(previous.id, { ...last, error: null })
      if (enabled) run(id, ids, { changed: true })
      return { rules: ids }
    },
    async removeRule({ id, rule: ruleId }) {
      const c = read(id), previous = c?.rules.find((rule) => rule.id === ruleId)
      if (!previous) return
      follow(c, c.rules.filter((rule) => rule !== previous))
      createStore(db, id).set('blocked:' + ruleId, null)
      ruleStatuses.delete(ruleId)
      await outdateOwn(id)
      settle({ rules: [previous] })
    },
    async disconnect({ id }) {
      const previous = read(id)
      if (!previous) return
      db.prepare('DELETE FROM connections WHERE id=?').run(id)
      statuses.delete(id)
      for (const rule of previous.rules) ruleStatuses.delete(rule.id)
      running.get(id)?.controller.abort()
      await outdateOwn(id, previous)
      settle({ credential: previous.credential, rules: followed(previous) })
      createStore(db, id).clear()
    },
    /** One rule, or every enabled one. */
    sync({ id, rule }) {
      const ids = enabledRules(id).map((r) => r.id).filter((r) => rule === undefined || r === rule)
      if (ids.length) run(id, ids, { again: true })
    },
    /** Puts aside an item that could not become a task; it stays handled. */
    dismiss({ id, key }) {
      const store = read(id) && createStore(db, id)
      if (!store?.undelivered().some((item) => item.key === key)) return
      store.handle(key)
      store.dequeue(key)
    },
    async repositories({ id }) {
      if (!read(id)) return
      try {
        await refresh(id)
      } catch (e) {
        if (!closed) invalid(explain(e))
      }
    },
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) invalid('請從 設定 → GitHub 操作。')
      return (await hold(() => handler(input || {}))) ?? { ok: true }
    })

  /** The connections whose rule for a repository has this project as its destination, syncing or not. */
  const covering = (projectId, name) =>
    !projectId ? [] : all().filter((c) => c.rules.some((rule) => rule.projectId === projectId)).flatMap((c) => {
      const repository = createStore(db, c.id).repositories().find((r) => r.missing === null && r.name.toLowerCase() === name.toLowerCase() && ruleOf(c.rules, r)?.projectId === projectId)
      return repository ? [{ connection: c, repositoryId: repository.id }] : []
    })

  /** A task reads a pull request with its own project's connection. The result never carries a token. */
  context.commands.register(context.id + '.agent.read', async (input) => {
    if (closed) invalid('GitHub 擴充已停用。')
    const { projectId } = ws.currentTask()
    const { url, thread, file, offset } = input || {}
    const target = parsePull(url)
    if (!target) invalid('請提供 GitHub PR 網址。')
    if (thread !== undefined && (!Number.isSafeInteger(thread) || thread <= 0)) invalid('thread 必須是審查留言的編號。')
    if (file !== undefined && (typeof file !== 'string' || !file || file.length > 4096)) invalid('file 必須是檔案路徑。')
    if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || file === undefined)) invalid('offset 只能搭配 file 使用。')
    let refusal = '這個專案的 GitHub 連線不包含這個儲存庫，請到 設定 → GitHub 檢查。'
    return hold(async () => {
      for (const { connection, repositoryId } of covering(projectId, target.name)) {
        try {
          return await readPullRequest(client(connection, undefined, 60), { ...target, repositoryId }, { thread, file, offset })
        } catch (e) {
          refusal = explain(e)
        }
      }
      invalid(refusal)
    })
  })

  /** GraphQL quotas used up, by connection. They are the connection's own, apart from the one sync reads with. */
  const spent = new Map()
  /** For Atelier's own reads of a project's pull requests: the answer as text, as `gh api graphql` prints it. */
  return {
    covering: (projectId, name) => (closed ? [] : covering(projectId, name)),
    graphql: ({ id, credential, kind }, query) => hold(() => background(async () => {
      if (closed) throw new GitHubError('stopped')
      if (spent.get(id) > Date.now()) throw new GitHubError('rate_limited')
      try {
        return JSON.stringify((await client({ credential, kind }, undefined, 10).call('/graphql', { body: { query } })).data)
      } catch (e) {
        if (e.code === 'rate_limited') spent.set(id, e.retryAt ?? Date.now() + 60_000)
        throw e
      }
    })),
    /** Whether the connection may not read, as opposed to GitHub being out of reach. */
    refused: (e) => reauth.has(e?.code) || ['forbidden', 'not_found', 'not_token', 'oauth_scope_missing', 'oauth_app_missing', 'credential_vault_unavailable'].includes(e?.code),
  }
}
