'use strict'
const { randomUUID } = require('node:crypto')
const { createNotion, NotionError } = require('./notion.cjs')
const { createStore, round, parseSource } = require('./sync.cjs')

const { commentRules } = require('./comment-rules.cjs')
const reasons = {
  unauthorized: 'Notion 權杖無效，請更換保管庫項目。',
  restricted_resource: 'Notion 權杖沒有讀取留言的權限。',
  personal_token_required: '請選擇你本人的 Notion 權杖。',
  not_mine: '請選擇由這個帳號建立的頁面。',
  other_account: '這個權杖屬於另一個 Notion 帳號，請新增連線。',
  connected: '這個 Notion 帳號已經連線。',
  credential_not_granted: '請重新選擇保管庫項目。',
  credential_not_found: '保管庫項目已刪除，請重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
}
const explain = (e) => reasons[e?.code] || '目前無法讀取 Notion，稍後會重試。'

// A workspace display name can change or coincide with another one.
// On older records retain the original bot identity until a verified reconnect.
const matchesAccount = (stored, person) => {
  if ((stored.owner ?? stored.account) !== person.account) return false
  if (stored.workspaceId) return stored.workspaceId === person.workspaceId
  return stored.workspace === person.workspace &&
    (!stored.self?.length || stored.self[0] === person.self[0])
}

exports.activate = (context) => {
  const ws = context.workspace
  const notices = require('./reconnect.cjs').reconnect(context, context.id + '.connection')
  const db = ws.openStore()
  db.exec('CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const controller = new AbortController()
  let closed = false
  const invalid = (message) => {
    throw new context.commands.ValidationError(message)
  }

  const client = async (credential) => createNotion({ token: await ws.credentials.read(credential), signal: controller.signal })

  // Only a verified, current connection can lose its authorization. A denied
  // page, unavailable vault or transport error stays on the settings page.
  async function watchAccount(account, work, confirm = true) {
    if (!ws.notifications?.post) return work()
    const current = () => !closed && read(account.id)?.revision === account.revision
    try {
      const result = await work()
      if (confirm && current()) await notices.healthy(account.id)
      return result
    } catch (error) {
      if (((error instanceof NotionError && error.status === 401) || ['other_account', 'personal_token_required',
        'credential_not_granted', 'credential_not_found'].includes(error?.code)) && current()) {
        await notices.failed(account.id, 'account', {
          title: 'Notion 需要重新登入', body: '請重新選擇這個帳號的 Notion 權杖，才能繼續同步。'
        })
      }
      throw error
    }
  }

  const rules = commentRules({
    context, service: 'Notion', parseSource, every: 15 * 60_000,
    ws, db, controller, invalid, explain: e => ({ error: explain(e) }),
    release: credential => ws.credentials.release(credential),
    clear: (key, account) => createStore(db, key).clear(account),
    open: account => watchAccount(account, async () => {
      const api = await client(account.credential)
      const person = await api.identify()
      if (!matchesAccount(account, person)) throw { code: 'other_account' }
      return api
    }, false),
    settings({ input, old, other, project }) {
      const workflowId = input.workflowId || null
      if (workflowId && !project.workflows.some(w => w.id === workflowId)) invalid('請選擇這個專案的工作流程。')
      const source = input.pageId === undefined ? old?.pageId ?? null : input.pageId
      let pageId = null
      if (source !== null) {
        const value = typeof source === 'string' && source.trim().split(/[?#]/)[0]
        const match = value && value.match(/^(?:https:\/\/(?:[\w-]+\.)*notion\.(?:so|site|com)\/(?:[^\s]*?[/-])?)?([\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/?$/i)
        if (!match) invalid('請貼上 Notion 頁面連結或識別碼。')
        pageId = match[1].toLowerCase().replaceAll('-', '')
      }
      if (other.some(r => (r.pageId ?? null) === pageId)) invalid('這個來源已有同步規則。')
      return { pageId, workflowId }
    },
    sync({ account, rule, client, alive, deliver, route }) {
      return watchAccount(account, () => round({
        client, store: createStore(db, rule.id, account.id), config: { ...account, ...rule },
        intake: ws.intake, alive, deliver, route,
      }))
    },
  })
  const { all, read, settle } = rules
  rules.runDue()
  context.onDispose(() => {
    closed = true
    rules.dispose()
  })

  const { allowed } = require('./requests.cjs')
  context.onDispose(require('./operations.cjs').register(context,
    origin => all().filter(c => {
      // Deleting the last project rule must not turn a project-bound connection into a global one.
      if (c.configured && !c.rules.length) return false
      return allowed(ws, origin, c.credential, c.rules.length ? c.rules.map(r => r.projectId) : [c.projectId])
    })
      .map(c => ({ ...c, projectId: origin.projectId, account: c.id, owner: c.account, label: [c.name, c.workspace].filter(Boolean).join(' · ') })),
    c => watchAccount(c, async () => {
      const token = await ws.credentials.read(c.credential)
      const person = await createNotion({ token, signal: controller.signal }).identify()
      if (!matchesAccount(c, person)) throw { code: 'other_account' }
      return 'Bearer ' + token
    })))

  const commands = {
    list: () => ({
      projects: ws.intake.projects(),
      connections: all().map(c => ({
        ...rules.summary(c), name: c.name, workspace: c.workspace || (c.workspaceId ? ws.credentials.describe(c.credential)?.name : ''),
        credential: ws.credentials.describe(c.credential),
      })),
    }),
    /** A new connection, or another vault item for the same Notion account. */
    async connect({ id, credential }) {
      const item = ws.credentials.describe(credential)
      if (!item) invalid(reasons.credential_not_granted)
      let person
      try {
        person = await (await client(credential)).identify()
        if (closed) return
        const same = (c) => matchesAccount(c, person)
        const previous = id === undefined ? null : read(id)
        if (id !== undefined && !previous) throw { code: 'credential_not_granted' }
        if (previous && !same(previous)) throw { code: 'other_account' }
        if (!previous && all().some(same)) throw { code: 'connected' }
        const project = ws.intake.projects().some((p) => p.id === item.projectId) ? item.projectId : null
        const next = previous
          ? { ...previous, ...person, credential, revision: previous.revision + 1 }
          : { id: randomUUID(), ...person, credential, projectId: project, workflowId: null, enabled: false, revision: 1 }
        rules.connect(next, previous)
        await notices.healthy(next.id)
      } catch (e) {
        if (!closed) settle({ credential })
        invalid(explain(e))
      }
    },
    ...rules.commands,
    async disconnect(input) {
      await rules.commands.disconnect(input)
      if (typeof input.id === 'string') await notices.remove(input.id)
    },
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) invalid('請從 Notion設定操作。')
      return (await handler(input || {})) ?? { ok: true }
    })
}
