'use strict'
const { googleService } = require('./google-service.cjs')
const { scope: slidesScope } = require('./operations.cjs')
const driveScope = 'https://www.googleapis.com/auth/drive.readonly'
const { randomUUID } = require('node:crypto')
const { authorizedUser, openDrive, openDriveWith } = require('./drive.cjs')
const { prepare, createStore, round, parseSource } = require('./sync.cjs')

const { commentRules } = require('./comment-rules.cjs')
/** Where version 1 kept its only connection's credentials. */
const savedSecret = 'oauth'
const reasons = {
  invalid_item: '保管庫項目需要含有 client_id、client_secret 和 refresh_token 的 Google 授權 JSON。',
  unauthorized: 'Google 授權已失效，請更換保管庫項目。',
  scope: '這個 Google 授權沒有 Drive 唯讀權限（drive.readonly）。',
  other_account: '這個授權屬於另一個 Google 帳號，請新增連線。',
  connected: '這個 Google 帳號已經連線。',
  connection_removed: '請重新整理連線。',
  credential_not_granted: '請重新選擇保管庫項目。',
  credential_not_found: '保管庫項目已刪除，請重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
  oauth_reauth: 'Google 授權已失效，請重新連接。',
  oauth_scope_missing: '這個連線沒有 Drive 唯讀權限，請重新連接同一個帳號。',
  oauth_not_connected: '這個 Google 帳號的連線已移除，請重新連接。',
  oauth_app_missing: '管理員移除了 Atelier 的 Google 設定，請管理員到 設定 → 憑證 → 連線應用程式 重新設定。',
  oauth_offline: '無法連上 Google，稍後會重試。',
}
/** Broker refusals that only 重新連接 fixes. */
const reconnect = new Set(['oauth_reauth', 'oauth_scope_missing', 'oauth_not_connected', 'credential_not_granted', 'credential_not_found'])
/** A connection made through Atelier's OAuth broker (API 1.34); older ones read an authorized-user JSON. */
const ACCOUNT = 'account'
const explain = (e) => reasons[e?.code] || '目前無法讀取 Google 簡報，稍後會重試。'

exports.activate = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  prepare(db)
  const controller = new AbortController()
  let closed = false
  const invalid = (message) => {
    throw new context.commands.ValidationError(message)
  }

  /** The broker's view of an account connection, or null when the item is no broker connection. */
  const brokerOf = (credential) => {
    try {
      return credential ? ws.oauth.connection(credential) : null
    } catch {
      return null
    }
  }
  /**
   * Drive as the connection's account: an account connection asks Atelier for access tokens; a vault item holds an
   * authorized-user JSON; a connection from version 1 uses its saved credentials until the person picks a vault item.
   */
  const open = async (credential, account) =>
    account
      ? openDriveWith(async (fresh) => (await ws.oauth.accessToken(credential, { requiredScopes: [driveScope], fresh })).token, controller.signal)
      : openDrive(
          credential ? authorizedUser(await ws.credentials.read(credential)) : await ws.secrets.read(savedSecret),
          controller.signal,
        )

  const rules = commentRules({
    context, service: 'Google Slides', parseSource,
    ws, db, controller, invalid,
    release: credential => credential ? ws.credentials.release(credential) : ws.secrets.remove(savedSecret),
    clear: key => createStore(db, key).clear(),
    open: c => open(c.credential, c.kind === ACCOUNT),
    explain: e => ({ error: explain(e), reconnect: reconnect.has(e?.code) }),
    settings({ input, old, other }) {
      const { projectId } = input
      const source = input.fileId === undefined ? old?.fileId ?? null : input.fileId
      let fileId = null
      if (source !== null) {
        const match = typeof source === 'string' && source.trim().match(/^(?:([\w-]{1,256})|https:\/\/docs\.google\.com\/presentation\/(?:u\/\d+\/)?d\/([\w-]{1,256})(?:[/?#].*)?)$/)
        if (!match) invalid('請貼上 Google 簡報連結或識別碼。')
        fileId = match[1] || match[2]
      }
      const owned = fileId ? false : input.owned
      const personal = fileId ? false : input.personal
      if (typeof owned !== 'boolean' || typeof personal !== 'boolean') invalid('請重新整理設定。')
      if (other.some(r => fileId ? r.fileId === fileId : !r.fileId && r.projectId === projectId)) invalid('這個來源已有同步規則。')
      const now = Date.now()
      const restart = !old?.enabled || (old.fileId ?? null) !== fileId
      const watchSince = restart || projectId !== old.projectId ? now : old.watchSince
      const scopeSince = restart || (owned && !old.owned) || (personal && !old.personal) ? now : old.scopeSince
      return { fileId, owned, personal, watchSince, scopeSince }
    },
    checkpoints(before, rules) {
      const released = before.filter(r => r.fileId && !rules.some(n => n.fileId === r.fileId))
      for (const rule of rules) {
        const old = before.find(r => r.id === rule.id)
        if ((!old?.enabled && rule.enabled) || (old?.fileId ?? null) !== (rule.fileId ?? null)) createStore(db, rule.id).restart()
        // Returning a deck to a project watch must not replay the exact rule's window.
        if (!rule.fileId && rule.enabled) for (const { fileId } of released) {
          const now = Date.now()
          db.prepare('INSERT OR REPLACE INTO connection_cursors VALUES(?,?,?,?)').run(rule.id, fileId, now, now)
        }
      }
    },
    sync({ account, rule, client, alive, deliver, route }) {
      return round({
        client, store: createStore(db, rule.id), config: { ...account, ...rule },
        intake: ws.intake, alive, deliver, route,
        shared: !rule.fileId && all().some(c => c.id !== account.id && c.rules.some(r => r.enabled && r.projectId === rule.projectId)),
      })
    },
  })
  const { all, read, settle } = rules
  rules.runDue()
  const service = googleService(context, () =>
    all().filter(c => c.kind === ACCOUNT).map(c => ({ credential: c.credential, account: c.email })))
  context.onDispose(() => {
    service.dispose()
    closed = true
    rules.dispose()
  })

  const commands = {
    async create({ id, title }) {
      const connection = read(id)
      if (connection?.kind !== ACCOUNT) invalid(reasons.oauth_not_connected)
      if (typeof title !== 'string' || !title.trim() || title.length > 512) invalid('請填寫簡報名稱。')
      const deck = await service.create(connection.email, {
        operation: 'presentations.create', body: { title: title.trim() }, query: { fields: 'presentationId' },
      })
      if (!/^[a-zA-Z0-9_-]+$/.test(deck?.presentationId || '')) invalid('無法確認新增結果，請先到 Google 查看。')
      return { url: 'https://docs.google.com/presentation/d/' + deck.presentationId + '/edit' }
    },
    list: () => ({
      projects: ws.intake.projects().map(({ id, name }) => ({ id, name })),
      connections: all().map(c => {
        const { kind, email, credential } = c
        const summary = rules.summary(c)
        const account = kind === ACCOUNT
        const broker = account ? brokerOf(credential) : null
        const reauth = account && (!broker || broker.status === 'reauth' || broker.missingScopes?.includes(driveScope) || summary.rules.some(r => r.status?.reconnect))
        return {
          ...summary, email,
          kind: account ? ACCOUNT : 'item',
          saved: !credential,
          credential: credential ? ws.credentials.describe(credential) : null,
          reauth,
          canCreate: !reauth && !!broker?.scopes.includes(slidesScope),
        }
      }),
    }),
    /**
     * A new connection, or another vault item for the same Google account. An account connected through Atelier
     * (connect-account) comes back with the same id each time, so it refreshes its connection; it also takes over an
     * older connection of the same account, which keeps its project, scope and read positions.
     */
    async connect({ id, credential }) {
      const item = ws.credentials.describe(credential)
      if (!item) invalid(reasons.credential_not_granted)
      const account = !!brokerOf(credential)
      try {
        const drive = await open(credential, account)
        if (closed) return
        const previous = id === undefined
          ? account ? all().find((c) => c.credential === credential || (c.account === drive.account && c.kind !== ACCOUNT)) ?? null : null
          : read(id)
        if (id !== undefined && !previous) throw { code: 'connection_removed' }
        if (previous && previous.account !== drive.account) throw { code: 'other_account' }
        if (!previous && all().some((c) => c.account === drive.account)) throw { code: 'connected' }
        const project = ws.intake.projects().some((p) => p.id === item.projectId) ? item.projectId : null
        const kind = account ? { kind: ACCOUNT } : {}
        const next = previous
          ? { ...previous, ...kind, email: drive.email, credential, revision: previous.revision + 1 }
          : { id: randomUUID(), ...kind, account: drive.account, email: drive.email, credential, projectId: project, enabled: false, owned: false, personal: false, revision: 1 }
        if (!account) delete next.kind
        rules.connect(next, previous)
        return { id: next.id }
      } catch (e) {
        if (!closed) settle({ credential })
        invalid(explain(e))
      }
    },
    ...rules.commands,
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) invalid('請從 Google 簡報設定操作。')
      return (await handler(input || {})) ?? { ok: true }
    })
}
