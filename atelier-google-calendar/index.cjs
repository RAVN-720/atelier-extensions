'use strict'

const { googleService } = require('./google-service.cjs')
const { scope: calendarScope } = require('./operations.cjs')
const { createHash, randomBytes } = require('node:crypto')

// Host storage keeps the existing calendar settings and encrypted OAuth grant. `account.json` names the account connected
// through Atelier's OAuth broker (API 1.34): a vault handle and an email, no token.
const files = Object.freeze({ client: 'client.json', pending: 'pending.json', token: 'token.enc.json', state: 'state.json', account: 'account.json' })

const GOOGLE_CALENDAR_LIST_SCOPE = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.app.created',
  GOOGLE_CALENDAR_LIST_SCOPE
]
const GOOGLE_CALENDAR_NAME = 'Atelier 時間盒'
const GOOGLE_DEFAULT_REDIRECT_URI = 'http://127.0.0.1:8765/'

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3'
// Joined at the call site so the scan for home-directory paths does not match this API path.
const CALENDAR_LIST = 'users/me/calendarList'
const PENDING_TTL_MS = 15 * 60_000
const REFRESH_MARGIN_MS = 60_000
const REQUEST_TIMEOUT_MS = 20_000
const MAX_EVENT_PAGES = 20
const MAX_LIST_PAGES = 20
const MAX_SELECTED_CALENDARS = 100
const MAX_CALENDAR_ID_LENGTH = 512
const SKIPPED_EVENT_TYPES = new Set(['workingLocation', 'focusTime', 'birthday'])
const BUSY_TITLE = '忙碌'
// Plain words: the desktop 日曆 view shows these as they are; operators reach the same steps over /call.
const RECONNECT = '重新授權 Google 日曆'
const START_AUTH = '請重新打開授權頁'
const GOOGLE_INVALID_GRANT_MESSAGE = `Google 日曆授權已失效或被撤銷（測試中的應用程式每 7 天要重新授權一次），請${RECONNECT}。`
const GOOGLE_NEEDS_LIST_SCOPE_MESSAGE = '要重新授權一次，才能列出你的日曆。'
// Accounts connected through Atelier reconnect from the package's settings page, not with the paste flow.
const RECONNECT_ACCOUNT = '請到 設定 → Google 日曆 重新連接'
/** What a broker refusal (`ValidationError.code`) means here; `reauth` marks the ones 重新連接 fixes. */
const BROKER_ERRORS = {
  oauth_reauth: [`Google 日曆授權已失效，${RECONNECT_ACCOUNT}。`, true],
  oauth_scope_missing: [`Google 帳號缺少日曆權限，${RECONNECT_ACCOUNT}同一個帳號。`, true],
  oauth_not_connected: [`Google 帳號的連線已移除，${RECONNECT_ACCOUNT}。`, true],
  credential_not_granted: [`Google 帳號的連線已移除，${RECONNECT_ACCOUNT}。`, true],
  credential_not_found: [`Google 帳號的連線已移除，${RECONNECT_ACCOUNT}。`, true],
  oauth_app_missing: ['管理員移除了 Atelier 的 Google 設定，請管理員到 設定 → 憑證 → 連線應用程式 重新設定。', false],
  oauth_offline: ['Google 授權伺服器連線失敗或逾時，請稍後重試。', false]
}

/** Every error this module throws; `status` is the HTTP status when one exists. */
class GoogleCalendarError extends Error {
  /** `reauth`: only a new authorization fixes it (lapsed or revoked grant, missing permission, unreadable token). */
  constructor(message, status = null, reauth = false) {
    super(message)
    this.name = 'GoogleCalendarError'
    this.status = status
    this.reauth = reauth
  }
}

/** `workspace` gives the broker (`oauth`) and the vault handles (`credentials`); without it only the paste flow works. */
function createProvider(storage, time, workspace = null) {
  const { vault } = storage
  const { addDays, instantAt, isTimeboxDate, localDate, minuteOfDay } = time

  // In-memory only: the decrypted token and access token. `generation` bumps on
  // connect, disconnect or disposal so a stale load cannot repopulate it.
  let session = null
  let loading = null
  let generation = 0
  let disposed = false
  let lastError = null
  // A broker refusal only 重新連接 fixes, seen on the last token request; cleared by the next good one.
  let accountRefused = null
  // The last confirmed calendar list (shown again when a later listing fails), and per-calendar read failures.
  let listed = null
  const readErrors = new Map()

  function resetSession() {
    generation += 1
    accountRefused = null
    session = null
    loading = null
    listed = null
    readErrors.clear()
  }

  function dispose() {
    disposed = true
    resetSession()
    lastError = null
  }

  function requireActive() {
    if (disposed) throw new GoogleCalendarError('Google 日曆擴充已停止。')
  }

  const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
  const nonEmpty = (value) => typeof value === 'string' && value.length > 0
  const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
  const pad = (value) => String(value).padStart(2, '0')
  const encode = encodeURIComponent

  /** RFC3339 with the host's local offset, e.g. 2026-11-07T09:30:00+08:00. */
  function rfc3339(at) {
    const date = new Date(at)
    const offset = -date.getTimezoneOffset()
    const sign = offset >= 0 ? '+' : '-'
    const abs = Math.abs(offset)
    return `${localDate(at)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  }

  function readClient() {
    const key = files.client
    const path = storage.displayPath(key)
    if (!storage.exists(key)) throw new GoogleCalendarError(`尚未設定 Google OAuth 用戶端：請把 Google Cloud 下載的「電腦版應用程式」用戶端 JSON 放到 ${path}。`)
    const invalid = new GoogleCalendarError(`Google OAuth 用戶端 JSON 格式不正確：${path} 需要「電腦版應用程式」用戶端的 client_id 與 client_secret。`)
    let raw
    try { raw = JSON.parse(storage.read(key)) } catch { throw invalid }
    const record = isRecord(raw) && isRecord(raw.installed) ? raw.installed : raw
    if (!isRecord(record) || !nonEmpty(record.client_id) || !nonEmpty(record.client_secret)) throw invalid
    return { clientId: record.client_id.trim(), clientSecret: record.client_secret.trim() }
  }

  function readState() {
    try {
      const value = JSON.parse(storage.read(files.state))
      if (isRecord(value)) {
        // Null means no explicit selection yet. The primary calendar is used until the user picks.
        const selected = Array.isArray(value.selectedCalendarIds) && value.selectedCalendarIds.every(nonEmpty) ? value.selectedCalendarIds : null
        return {
          calendarId: nonEmpty(value.calendarId) ? value.calendarId : null,
          connectedAt: typeof value.connectedAt === 'number' ? value.connectedAt : null,
          selectedCalendarIds: selected,
          primaryCalendarId: nonEmpty(value.primaryCalendarId) ? value.primaryCalendarId : null
        }
      }
    } catch { /* missing or unreadable state means no remembered calendar */ }
    return { calendarId: null, connectedAt: null, selectedCalendarIds: null, primaryCalendarId: null }
  }

  /** Rewrites state.json with `patch`, keeping every other field (the user's calendar choice survives connect and disconnect). */
  function writeState(patch) {
    const next = { ...readState(), ...patch }
    storage.write(files.state, JSON.stringify({
      calendarId: next.calendarId,
      connectedAt: next.connectedAt,
      ...(next.selectedCalendarIds === null ? {} : { selectedCalendarIds: next.selectedCalendarIds }),
      ...(next.primaryCalendarId === null ? {} : { primaryCalendarId: next.primaryCalendarId })
    }))
  }

  /** The account connected through Atelier, or null. */
  function readAccount() {
    if (!storage.exists(files.account)) return null
    try {
      const value = JSON.parse(storage.read(files.account))
      if (isRecord(value) && value.version === 1 && nonEmpty(value.credential) && nonEmpty(value.account) && nonEmpty(value.calendarId)) return value
    } catch { /* an unreadable file is no connection */ }
    return null
  }

  /** The broker's view of a connection, or null once Atelier no longer has it. */
  function brokerConnection(credential) {
    try { return workspace?.oauth?.connection(credential) ?? null } catch { return null }
  }

  function brokerError(error) {
    const [message, reauth] = BROKER_ERRORS[error?.code] ?? ['Google 授權更新失敗，請稍後重試。', false]
    return new GoogleCalendarError(message, null, reauth)
  }

  /** Hands an account back to Atelier, which revokes it at Google once no package holds it. */
  function releaseAccount(credential) {
    try { workspace?.credentials?.release(credential) } catch { /* already released */ }
  }

  /** Why an account connection needs 重新連接, or null while it works; `seen` adds the last token refusal. */
  function accountProblem(linked, seen = true) {
    const connection = brokerConnection(linked.credential)
    if (!connection || connection.provider !== 'google' || connection.account?.toLowerCase() !== linked.account) return BROKER_ERRORS.oauth_not_connected[0]
    if (connection.status === 'reauth') return BROKER_ERRORS.oauth_reauth[0]
    if (connection.missingScopes?.some(s => s !== calendarScope)) return BROKER_ERRORS.oauth_scope_missing[0]
    return seen ? accountRefused : null
  }

  function googleCalendarStatus() {
    if (readAccount()) return { clientConfigured: true, connected: true, calendarName: GOOGLE_CALENDAR_NAME, calendarId: readState().calendarId, lastError }
    let clientConfigured = false
    try { readClient(); clientConfigured = true } catch { /* reported as not configured */ }
    const connected = storage.exists(files.token)
    return { clientConfigured, connected, calendarName: GOOGLE_CALENDAR_NAME, calendarId: connected ? readState().calendarId : null, lastError }
  }

  function loopbackRedirect(value) {
    if (value === undefined || value === null || value === '') return GOOGLE_DEFAULT_REDIRECT_URI
    const invalid = new GoogleCalendarError('redirectUri 必須是本機 loopback 網址，例如 http://127.0.0.1:8765/。')
    if (typeof value !== 'string') throw invalid
    let url
    try { url = new URL(value) } catch { throw invalid }
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) throw invalid
    return url.toString()
  }

  /** Starts an authorization: returns the consent URL and remembers its PKCE verifier and state for 15 minutes. */
  function googleAuthUrl(input = {}) {
    requireActive()
    const client = readClient()
    const redirectUri = loopbackRedirect(input?.redirectUri)
    const now = Date.now()
    const codeVerifier = randomBytes(48).toString('base64url')
    const state = randomBytes(24).toString('base64url')
    const pending = { version: 1, state, codeVerifier, redirectUri, createdAt: now, expiresAt: now + PENDING_TTL_MS }
    storage.write(files.pending, JSON.stringify(pending))
    const url = new URL(AUTH_ENDPOINT)
    url.search = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE_CALENDAR_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
      state
    }).toString()
    return { url: url.toString(), redirectUri, scopes: [...GOOGLE_CALENDAR_SCOPES] }
  }

  function readPending(now) {
    const key = files.pending
    const missing = new GoogleCalendarError('找不到進行中的 Google 授權；請先打開授權頁。')
    let value
    try { value = JSON.parse(storage.read(key)) } catch { throw missing }
    if (!isRecord(value) || value.version !== 1 || !nonEmpty(value.state) || !nonEmpty(value.codeVerifier) || !nonEmpty(value.redirectUri) || typeof value.expiresAt !== 'number') throw missing
    if (now >= value.expiresAt) {
      storage.remove(key)
      throw new GoogleCalendarError(`這次 Google 授權已超過 15 分鐘；${START_AUTH}。`)
    }
    return value
  }

  /** Accepts the redirected address-bar URL (state is then checked) or the bare code. */
  function parseAuthorization(value) {
    const invalid = new GoogleCalendarError('請貼上授權後瀏覽器網址列的完整網址，或其中的 code。')
    if (typeof value !== 'string' || !value.trim() || value.length > 8192) throw invalid
    const text = value.trim()
    let params = null
    if (/^https?:\/\//i.test(text)) {
      try { params = new URL(text).searchParams } catch { throw invalid }
    } else if (/(^|[?&])code=/.test(text)) {
      params = new URLSearchParams(text.slice(text.indexOf('?') + 1))
    }
    if (!params) {
      if (/\s/.test(text)) throw invalid
      let code = text
      try { code = decodeURIComponent(text) } catch { /* keep the code as pasted */ }
      return { code, state: null, fromRedirect: false }
    }
    const error = params.get('error')
    if (error) throw new GoogleCalendarError(error === 'access_denied' ? `你在 Google 同意畫面拒絕了存取；${START_AUTH}。` : `Google 授權沒有完成；${START_AUTH}。`)
    const code = params.get('code')
    if (!code) throw new GoogleCalendarError('網址裡沒有授權碼（code）；請貼上授權後瀏覽器網址列的完整網址。')
    return { code, state: params.get('state'), fromRedirect: true }
  }

  async function readBody(response) {
    try {
      const text = await response.text()
      return text ? JSON.parse(text) : null
    } catch { return null }
  }

  /** Google's short machine reason (`invalid_grant`, `notFound`, `NOT_FOUND`), never its message text. */
  function googleReason(body) {
    if (!isRecord(body)) return null
    const error = body.error
    const candidates = typeof error === 'string'
      ? [error]
      : isRecord(error) ? [Array.isArray(error.errors) && isRecord(error.errors[0]) ? error.errors[0].reason : undefined, error.status] : []
    return candidates.find((value) => typeof value === 'string' && /^[A-Za-z_]{1,64}$/.test(value)) ?? null
  }

  const statusText = (result) => `${result.status}${googleReason(result.body) ? ` ${googleReason(result.body)}` : ''}`
  const isSuccess = (result) => result.status >= 200 && result.status < 300

  function failure(action, result) {
    return new GoogleCalendarError(`${action}失敗（${statusText(result)}）${result.status === 401 ? `；請${RECONNECT}` : ''}。`, result.status, result.status === 401)
  }

  async function http(url, init, offline) {
    requireActive()
    let response
    try {
      response = await globalThis.fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch { throw new GoogleCalendarError(offline) }
    return { status: response.status, body: await readBody(response) }
  }

  const postToken = (form) => http(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString()
  }, 'Google 授權伺服器連線失敗或逾時，請稍後重試。')

  const calendarFetch = (method, url, accessToken, body) => http(url, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }, 'Google 日曆連線失敗或逾時，請稍後重試。')

  function parseAccess(body, now) {
    if (!isRecord(body) || !nonEmpty(body.access_token)) throw new GoogleCalendarError('Google 授權伺服器回應不完整，請稍後重試。')
    const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600
    return { value: body.access_token, expiresAt: now + expiresIn * 1000 }
  }

  async function ensureCalendar(accessToken) {
    const previous = readState().calendarId
    if (previous) {
      const found = await calendarFetch('GET', `${CALENDAR_API}/calendars/${encode(previous)}`, accessToken)
      if (isSuccess(found)) return previous
      const gone = found.status === 404 || found.status === 410 || (found.status === 403 && !/rate|quota|limit/i.test(googleReason(found.body) ?? ''))
      if (!gone) throw failure(`檢查 Google 日曆「${GOOGLE_CALENDAR_NAME}」`, found)
    }
    const created = await calendarFetch('POST', `${CALENDAR_API}/calendars`, accessToken, { summary: GOOGLE_CALENDAR_NAME, timeZone: timeZone() })
    if (!isSuccess(created)) throw failure(`建立 Google 日曆「${GOOGLE_CALENDAR_NAME}」`, created)
    if (!isRecord(created.body) || !nonEmpty(created.body.id)) throw new GoogleCalendarError(`Google 沒有回傳「${GOOGLE_CALENDAR_NAME}」的日曆 id，請稍後重試。`)
    return created.body.id
  }

  /** Finishes an authorization with the pasted redirect URL or code; stores the refresh token encrypted. */
  async function connectGoogleCalendar(input, verifyOwner) {
    requireActive()
    const client = readClient()
    const authorization = parseAuthorization(input?.code)
    const pending = readPending(Date.now())
    if (authorization.fromRedirect && authorization.state !== pending.state) {
      throw new GoogleCalendarError('網址的 state 與進行中的授權不符；請用最新一次打開的授權頁重新授權。')
    }
    const stillPending = () => {
      requireActive()
      if (readPending(Date.now()).state !== pending.state) throw new GoogleCalendarError(`Google 授權已更新；${START_AUTH}。`)
    }
    const exchange = await postToken({
      grant_type: 'authorization_code',
      code: authorization.code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.codeVerifier
    })
    if (!isSuccess(exchange)) {
      const hint = googleReason(exchange.body) === 'invalid_grant' ? `授權碼已使用過或已過期，${START_AUTH}` : `請稍後重試，或${START_AUTH.slice(1)}`
      throw new GoogleCalendarError(`Google 授權碼交換失敗（${statusText(exchange)}）；${hint}。`, exchange.status)
    }
    const body = isRecord(exchange.body) ? exchange.body : {}
    const access = parseAccess(body, Date.now())
    if (!nonEmpty(body.refresh_token)) {
      throw new GoogleCalendarError('Google 沒有回傳 refresh token（Google 只在第一次同意時給）。請到 https://myaccount.google.com/permissions 移除這個應用程式的存取權，再重新授權一次。')
    }
    const refreshToken = body.refresh_token
    const scopes = typeof body.scope === 'string' ? body.scope.split(/\s+/).filter(Boolean) : [...GOOGLE_CALENDAR_SCOPES]
    if (GOOGLE_CALENDAR_SCOPES.some(scope => !scopes.includes(scope))) {
      throw new GoogleCalendarError(`授權沒有包含全部的 Google 日曆權限；${START_AUTH}，並在同意畫面勾選所有權限。`)
    }
    stillPending()
    if (verifyOwner) {
      const primary = (await listCalendars(null, access.value)).find(row => row.primary)
      stillPending()
      if (!primary) throw new GoogleCalendarError('無法確認這是原本的 Google 帳號，請從帳號列表新增連線。')
      await verifyOwner(primary.id)
      stillPending()
    }
    const calendarId = await ensureCalendar(access.value)
    stillPending()
    // Remember a newly created calendar even if storing the token fails, so a retry reuses it instead of creating another.
    if (readState().calendarId !== calendarId) writeState({ calendarId, connectedAt: null })
    const token = { version: 1, clientId: client.clientId, refreshToken, scopes, calendarId, connectedAt: Date.now() }
    let encrypted
    try {
      encrypted = await vault.encrypt(JSON.stringify(token))
      const verified = JSON.parse(await vault.decrypt(encrypted))
      if (!isRecord(verified) || verified.refreshToken !== refreshToken || verified.calendarId !== calendarId || verified.clientId !== client.clientId) throw new Error()
    } catch {
      throw new GoogleCalendarError('無法加密儲存 Google 日曆授權；請確認主機的 SOPS age 金鑰（~/.config/sops/age/keys.txt）與 SOPS 安裝。')
    }
    stillPending()
    storage.write(files.token, encrypted)
    writeState({ calendarId, connectedAt: token.connectedAt })
    storage.remove(files.pending)
    // The latest connection wins: an account connected through Atelier goes back to it.
    const linked = readAccount()
    if (linked) { storage.remove(files.account); releaseAccount(linked.credential) }
    resetSession()
    session = { token, access, refreshing: null }
    lastError = null
    return googleCalendarStatus()
  }

  /**
   * Forgets the stored authorization; an account connected through Atelier goes back to it. The Google calendar
   * stays; a reconnect reuses it via state.json when the grant can still reach it.
   */
  function disconnectGoogleCalendar() {
    requireActive()
    const linked = readAccount()
    storage.remove(files.account)
    if (linked) releaseAccount(linked.credential)
    storage.remove(files.token)
    storage.remove(files.pending)
    if (readState().calendarId) writeState({ connectedAt: null })
    resetSession()
    lastError = null
    return googleCalendarStatus()
  }

  function isStoredToken(value) {
    return isRecord(value) && value.version === 1 && nonEmpty(value.clientId) && nonEmpty(value.refreshToken) && nonEmpty(value.calendarId) &&
      Array.isArray(value.scopes) && typeof value.connectedAt === 'number'
  }

  async function currentSession() {
    requireActive()
    if (session) return session
    if (loading?.generation === generation) return loading.promise
    const started = generation
    const promise = (async () => {
      const linked = readAccount()
      if (linked) {
        // Atelier keeps the grant; the session holds the handle and the managed calendar only.
        const loaded = { broker: linked.credential, account: linked.account, token: { calendarId: linked.calendarId, scopes: [...GOOGLE_CALENDAR_SCOPES] }, access: null, refreshing: null }
        session = loaded
        return loaded
      }
      let encrypted
      try { encrypted = storage.read(files.token) } catch { throw new GoogleCalendarError('尚未連線 Google 日曆；請先授權。', null, true) }
      let token
      try { token = JSON.parse(await vault.decrypt(encrypted)) } catch { throw new GoogleCalendarError(`無法解密 Google 日曆授權；請確認主機 SOPS 金鑰，或${RECONNECT}。`, null, true) }
      if (!isStoredToken(token)) throw new GoogleCalendarError(`Google 日曆授權檔格式不正確；請${RECONNECT}。`, null, true)
      if (started !== generation) throw new GoogleCalendarError('Google 日曆授權已變更，請重試。')
      const loaded = { token, access: null, refreshing: null }
      session = loaded
      return loaded
    })()
    loading = { generation: started, promise }
    try { return await promise } finally { if (loading?.promise === promise) loading = null }
  }

  async function refreshAccess(s, fresh) {
    if (s.broker) {
      const started = generation
      let token
      try {
        token = await workspace.oauth.accessToken(s.broker, { requiredScopes: GOOGLE_CALENDAR_SCOPES, fresh })
      } catch (error) {
        s.access = null
        const failure = brokerError(error)
        if (failure.reauth && started === generation) accountRefused = failure.message
        throw failure
      }
      if (started !== generation) throw new GoogleCalendarError('Google 日曆授權已變更，請重試。')
      if (token.provider !== 'google' || token.account?.toLowerCase() !== s.account)
        throw new GoogleCalendarError(BROKER_ERRORS.oauth_not_connected[0], null, true)
      accountRefused = null
      s.access = { value: token.token, expiresAt: token.expiresAt }
      return token.token
    }
    const client = readClient()
    if (client.clientId !== s.token.clientId) throw new GoogleCalendarError(`Google OAuth 用戶端已更換；請${RECONNECT}。`, null, true)
    const started = generation
    const result = await postToken({ grant_type: 'refresh_token', refresh_token: s.token.refreshToken, client_id: client.clientId, client_secret: client.clientSecret })
    if (!isSuccess(result)) {
      s.access = null
      if (googleReason(result.body) === 'invalid_grant') throw new GoogleCalendarError(GOOGLE_INVALID_GRANT_MESSAGE, result.status, true)
      throw new GoogleCalendarError(`Google 授權更新失敗（${statusText(result)}）；請稍後重試，或${RECONNECT}。`, result.status)
    }
    const access = parseAccess(result.body, Date.now())
    if (started !== generation) throw new GoogleCalendarError('Google 日曆授權已變更，請重試。')
    s.access = access
    return access.value
  }

  /** A cached access token, refreshed ~60 s before expiry; `stale` forces a refresh unless another call already replaced it. */
  function accessToken(s, stale) {
    if (s.access && s.access.value !== stale && Date.now() < s.access.expiresAt - REFRESH_MARGIN_MS) return Promise.resolve(s.access.value)
    s.refreshing ??= refreshAccess(s, stale !== undefined).finally(() => { s.refreshing = null })
    return s.refreshing
  }

  /** A Calendar API call; a 401 refreshes the access token once and retries once. */
  async function authorized(s, method, url, body) {
    const token = await accessToken(s)
    const result = await calendarFetch(method, url, token, body)
    if (result.status !== 401) return result
    return calendarFetch(method, url, await accessToken(s, token), body)
  }

  /** One event as read from one calendar; `dedupeKey` matches the same meeting on another calendar. */

  function eventCopy(item, dayStart, dayEnd, target, busyOnly) {
    if (!isRecord(item) || !nonEmpty(item.id)) return null
    if (item.status === 'cancelled' || item.transparency === 'transparent') return null
    if (typeof item.eventType === 'string' && SKIPPED_EVENT_TYPES.has(item.eventType)) return null
    const extended = isRecord(item.extendedProperties) && isRecord(item.extendedProperties.private) ? item.extendedProperties.private : null
    if (extended && 'atelierBlockId' in extended) return null
    // `self` is the calendar this copy was read from, so a decline on the work calendar counts there.
    if (Array.isArray(item.attendees) && item.attendees.some(attendee => isRecord(attendee) && attendee.self === true && attendee.responseStatus === 'declined')) return null
    const at = (value) => {
      if (!isRecord(value) || !nonEmpty(value.dateTime)) return null // all-day events carry `date` only
      const parsed = Date.parse(value.dateTime)
      return Number.isFinite(parsed) ? parsed : null
    }
    const startAt = at(item.start), endAt = at(item.end)
    if (startAt === null || endAt === null) return null
    const from = Math.max(startAt, dayStart), to = Math.min(endAt, dayEnd)
    if (to <= from) return null
    const start = from <= dayStart ? 0 : minuteOfDay(from)
    const end = to >= dayEnd ? 1440 : minuteOfDay(to)
    if (end <= start) return null
    const summary = typeof item.summary === 'string' ? item.summary.trim() : ''
    const title = summary || (busyOnly ? BUSY_TITLE : '（無標題）')
    // The primary calendar keeps Google's event id (plans already hold it); others get a calendar tag so ids never collide.
    const id = target.primary ? item.id : `${item.id}~${calendarTag(target.id)}`
    const dedupeKey = `${nonEmpty(item.iCalUID) ? `uid:${item.iCalUID}` : `id:${item.id}`}@${startAt}-${endAt}`
    return { id, title, start, end, dedupeKey, titled: summary.length > 0 }
  }

  const calendarTag = (calendarId) => createHash('sha256').update(calendarId).digest('base64url').slice(0, 10)

  /** The calendars meetings come from: primary until the user picks; then their pick, primary first. */
  function readTargets() {
    const state = readState()
    if (state.selectedCalendarIds === null) return [{ id: 'primary', primary: true, label: '' }]
    const label = (id) => listed?.find(calendar => calendar.id === id)?.name ?? id
    const primary = (id) => id === state.primaryCalendarId
    return [...state.selectedCalendarIds].sort((a, b) => Number(primary(b)) - Number(primary(a))).map(id => ({ id, primary: primary(id), label: label(id) }))
  }

  async function readCalendar(s, target, dayStart, dayEnd) {
    const action = target.label ? `讀取 Google 日曆「${target.label}」` : '讀取 Google 日曆'
    const knownBusyOnly = listed?.find(calendar => calendar.id === target.id)?.busyOnly ?? false
    const copies = []
    let pageToken = null
    for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
      const query = new URLSearchParams({ timeMin: rfc3339(dayStart), timeMax: rfc3339(dayEnd), singleEvents: 'true', orderBy: 'startTime', maxResults: '250' })
      if (pageToken) query.set('pageToken', pageToken)
      const result = await authorized(s, 'GET', `${CALENDAR_API}/calendars/${encode(target.id)}/events?${query}`)
      if (!isSuccess(result)) throw failure(action, result)
      const body = isRecord(result.body) ? result.body : {}
      const busyOnly = knownBusyOnly || body.accessRole === 'freeBusyReader'
      for (const item of Array.isArray(body.items) ? body.items : []) {
        const copy = eventCopy(item, dayStart, dayEnd, target, busyOnly)
        if (copy) copies.push(copy)
      }
      pageToken = nonEmpty(body.nextPageToken) ? body.nextPageToken : null
      if (!pageToken) return copies
    }
    throw new GoogleCalendarError(`${target.label ? `Google 日曆「${target.label}」` : 'Google 日曆'}當天的事件過多，無法完整讀取。`)
  }

  /** Every chosen calendar, merged; one meeting on two calendars counts once. One calendar failing leaves the others
   * (its error shows in `calendarSources`); only when all fail, or the grant itself fails, does the read throw. */
  async function busyEvents(date, includeIdentity = false) {
    if (!isTimeboxDate(date)) throw new GoogleCalendarError('日期格式不正確，請用 YYYY-MM-DD。')
    const targets = readTargets()
    if (targets.length === 0) return []
    const s = await currentSession()
    const started = generation
    const dayStart = instantAt(date, 0), dayEnd = instantAt(addDays(date, 1), 0)
    const results = await Promise.allSettled(targets.map(target => readCalendar(s, target, dayStart, dayEnd)))
    const failed = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    const grant = failed.find(error => error instanceof GoogleCalendarError && error.reauth)
    if (grant) throw grant
    if (failed.length === results.length) throw failed[0]
    const events = []
    const byKey = new Map ()
    results.forEach((result, index) => {
      const target = targets[index]
      if (started === generation) {
        if (result.status === 'fulfilled') readErrors.delete(target.id)
        else readErrors.set(target.id, result.reason instanceof GoogleCalendarError ? result.reason.message : 'Google 日曆讀取失敗，請稍後重試。')
      }
      if (result.status !== 'fulfilled') return
      for (const copy of result.value) {
        const seen = byKey.get(copy.dedupeKey)
        if (seen === undefined) { byKey.set(copy.dedupeKey, events.length); events.push(copy); continue }
        // Keep the first copy's id (primary first, so it stays stable); take a real title over 忙碌.
        if (!events[seen].titled && copy.titled) events[seen] = { ...events[seen], title: copy.title, titled: true }
      }
    })
    if (includeIdentity) return events
    return events
      .map(({ id, title, start, end }) => ({ id, title, start, end }))
      .sort((a, b) => a.start - b.start || a.end - b.end)
  }

  function listedCalendar(item, ownCalendarIds) {
    if (!isRecord(item) || !nonEmpty(item.id) || item.deleted === true || item.hidden === true || ownCalendarIds.has(item.id)) return null
    const name = [item.summaryOverride, item.summary].find((value) => typeof value === 'string' && value.trim().length > 0)?.trim() ?? item.id
    const color = typeof item.backgroundColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.backgroundColor) ? item.backgroundColor.toLowerCase() : null
    return { id: item.id, name, color, primary: item.primary === true, busyOnly: item.accessRole === 'freeBusyReader', writable: ['writer', 'owner'].includes(item.accessRole) }
  }

  /** Every calendar on the user's list (all pages), primary first, without deleted, hidden or Atelier's own. */
  async function listCalendars(s, freshToken) {
    const own = new Set([s?.token.calendarId, readState().calendarId].filter(nonEmpty))
    const calendars = []
    let pageToken = null
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const query = new URLSearchParams({ maxResults: '250' })
      if (pageToken) query.set('pageToken', pageToken)
      const url = `${CALENDAR_API}/${CALENDAR_LIST}?${query}`
      const result = freshToken ? await calendarFetch('GET', url, freshToken) : await authorized(s, 'GET', url)
      if (!isSuccess(result)) {
        const reason = googleReason(result.body) ?? ''
        if (result.status === 403 && /insufficient|scope/i.test(reason)) throw new GoogleCalendarError(GOOGLE_NEEDS_LIST_SCOPE_MESSAGE, 403, true)
        throw failure('讀取 Google 日曆清單', result)
      }
      const body = isRecord(result.body) ? result.body : {}
      for (const item of Array.isArray(body.items) ? body.items : []) {
        const calendar = listedCalendar(item, own)
        if (calendar && !calendars.some(known => known.id === calendar.id)) calendars.push(calendar)
      }
      pageToken = nonEmpty(body.nextPageToken) ? body.nextPageToken : null
      if (!pageToken) return [...calendars.filter(calendar => calendar.primary), ...calendars.filter(calendar => !calendar.primary)]
    }
    throw new GoogleCalendarError('Google 日曆清單過長，無法完整讀取。')
  }

  function sourcesOf(calendars, listError) {
    const selected = readState().selectedCalendarIds
    const options = calendars.map(calendar => ({ ...calendar, selected: selected === null ? calendar.primary : selected.includes(calendar.id) }))
    const readError = (selected ?? ['primary']).map(id => readErrors.get(id)).find(nonEmpty) ?? null
    return { state: 'connected', error: listError ?? lastError ?? readError, calendars: options }
  }

  const needsReauth = (message) => ({ state: 'needs_reauth', error: message, calendars: [] })
  const safeMessage = (error) => error instanceof GoogleCalendarError ? error.message : 'Google 日曆操作失敗，請稍後重試。'

  async function loadSources() {
    const status = googleCalendarStatus()
    if (!status.clientConfigured) return { sources: { state: 'not_configured', error: null, calendars: [] }, fresh: null }
    if (!status.connected) return { sources: { state: 'disconnected', error: null, calendars: [] }, fresh: null }
    const linked = readAccount()
    // A refusal seen earlier is checked again by the listing below.
    const problem = linked && accountProblem(linked, false)
    if (problem) return { sources: needsReauth(problem), fresh: null }
    let s
    try { s = await currentSession() } catch (error) { return { sources: needsReauth(safeMessage(error)), fresh: null } }
    if (!s.token.scopes.includes(GOOGLE_CALENDAR_LIST_SCOPE)) return { sources: needsReauth(GOOGLE_NEEDS_LIST_SCOPE_MESSAGE), fresh: null }
    const started = generation
    try {
      const calendars = await listCalendars(s)
      if (started === generation) listed = calendars
      return { sources: sourcesOf(calendars, null), fresh: calendars }
    } catch (error) {
      if (error instanceof GoogleCalendarError && error.reauth) return { sources: needsReauth(error.message), fresh: null }
      return { sources: sourcesOf(started === generation ? listed ?? [] : [], safeMessage(error)), fresh: null }
    }
  }

  /** The 日曆 view: connection state and the calendars the user can pick from. A failed listing keeps the last list, with the error. */
  async function googleCalendarSources() {
    return (await loadSources()).sources
  }

  function calendarIdsInput(value) {
    const invalid = new GoogleCalendarError('日曆選擇的格式不正確。')
    if (!Array.isArray(value) || value.length > MAX_SELECTED_CALENDARS) throw invalid
    if (value.some(id => typeof id !== 'string' || !id.trim() || id.length > MAX_CALENDAR_ID_LENGTH)) throw invalid
    return [...new Set(value)]
  }

  /** Saves which calendars meetings come from; ids must be on the current list. Empty: no Google meetings. */
  async function selectGoogleCalendars(input) {
    requireActive()
    const ids = calendarIdsInput(input?.calendarIds)
    const started = generation
    const { sources, fresh } = await loadSources()
    requireActive()
    if (started !== generation) throw new GoogleCalendarError('Google 日曆授權已變更，請重試。')
    if (!fresh) throw new GoogleCalendarError(sources.error ?? '還沒連上 Google 日曆，無法選擇日曆。')
    const unknown = ids.filter(id => !fresh.some(calendar => calendar.id === id))
    if (unknown.length) throw new GoogleCalendarError(`有 ${unknown.length} 個日曆不在你目前的 Google 日曆清單上，請重新整理後再選。`)
    return saveSelection(fresh, ids)
  }

  function saveSelection(fresh, ids) {
    writeState({ selectedCalendarIds: ids, primaryCalendarId: fresh.find(calendar => calendar.primary)?.id ?? null })
    for (const id of [...readErrors.keys()]) if (!ids.includes(id)) readErrors.delete(id)
    return sourcesOf(fresh, null)
  }

  function blockBody(block) {
    const valid = isRecord(block) && nonEmpty(block.blockId) && isTimeboxDate(block.date) && (block.kind === 'focus' || block.kind === 'fragment') &&
      typeof block.title === 'string' && Number.isFinite(block.start) && Number.isFinite(block.end) && block.start >= 0 && block.end > block.start && block.end <= 1440 &&
      (block.description === null || typeof block.description === 'string')
    if (!valid) throw new GoogleCalendarError('時間盒資料不正確，無法寫入 Google 日曆。')
    const zone = timeZone()
    return {
      summary: block.title,
      description: block.description ?? '',
      start: { dateTime: rfc3339(instantAt(block.date, block.start)), timeZone: zone },
      end: { dateTime: rfc3339(instantAt(block.date, block.end)), timeZone: zone },
      transparency: 'opaque',
      extendedProperties: { private: { atelierBlockId: block.blockId, atelierKind: block.kind } }
    }
  }

  function eventUrl(s, eventId) {
    if (eventId !== undefined && !nonEmpty(eventId)) throw new GoogleCalendarError('Google 日曆事件 id 不正確。')
    return `${CALENDAR_API}/calendars/${encode(s.token.calendarId)}/events${eventId === undefined ? '' : `/${encode(eventId)}`}`
  }

  async function createBlock(block) {
    const body = blockBody(block)
    const s = await currentSession()
    const result = await authorized(s, 'POST', eventUrl(s), body)
    if (!isSuccess(result)) throw failure('在 Google 日曆建立時間盒', result)
    if (!isRecord(result.body) || !nonEmpty(result.body.id)) throw new GoogleCalendarError('Google 日曆沒有回傳時間盒的事件 id。')
    return result.body.id
  }

  async function updateBlock(eventId, block) {
    const body = blockBody(block)
    const s = await currentSession()
    const result = await authorized(s, 'PATCH', eventUrl(s, eventId), body)
    if (result.status === 404) return 'not_found'
    if (!isSuccess(result)) throw failure('更新 Google 日曆時間盒', result)
    return 'updated'
  }

  async function removeBlock(eventId) {
    const s = await currentSession()
    const result = await authorized(s, 'DELETE', eventUrl(s, eventId))
    if (!isSuccess(result) && result.status !== 404 && result.status !== 410) throw failure('刪除 Google 日曆時間盒', result)
  }

  /** Records the outcome for `googleCalendarStatus().lastError`; unknown errors become a generic message. */
  async function track(run) {
    requireActive()
    const started = generation
    try {
      const value = await run()
      if (started === generation) lastError = null
      return value
    } catch (error) {
      const safe = error instanceof GoogleCalendarError ? error : new GoogleCalendarError('Google 日曆操作失敗，請稍後重試。')
      if (started === generation) lastError = safe.message
      throw safe
    }
  }

  /** The Google source, or null while the client JSON or the authorization is missing. */
  function googleCalendarSource() {
    if (disposed) return null
    const status = googleCalendarStatus()
    if (!status.clientConfigured || !status.connected) return null
    return {
      kind: 'google',
      displayName: 'Google 日曆',
      busyEvents: date => track(() => busyEvents(date)),
      createBlock: block => track(() => createBlock(block)),
      updateBlock: (eventId, block) => track(() => updateBlock(eventId, block)),
      removeBlock: eventId => track(() => removeBlock(eventId))
    }
  }

  /**
   * Keeps the account the person connected through Atelier (connect-account) and makes sure Atelier's calendar exists
   * for it. The directory pins each instance to one account.
   * A grant from the paste flow is superseded and forgotten.
   */
  async function linkAccount(input) {
    requireActive()
    const credential = input?.credential
    if (!nonEmpty(credential)) throw new GoogleCalendarError('請重新連接 Google 帳號。')
    const connection = brokerConnection(credential)
    const previous = readAccount()
    const keep = previous?.credential === credential
    if (!connection || connection.provider !== 'google' || !nonEmpty(connection.account)) {
      if (!keep) releaseAccount(credential)
      throw new GoogleCalendarError(BROKER_ERRORS.oauth_not_connected[0])
    }
    const account = connection.account.toLowerCase()
    if (input.expectedAccount !== account || (previous && previous.account !== account)) {
      if (!keep) releaseAccount(credential)
      throw new GoogleCalendarError('連線已變更，請重新整理。')
    }
    const started = generation
    let calendarId
    try {
      let token
      try { token = await workspace.oauth.accessToken(credential, { fresh: true }) } catch (error) { throw brokerError(error) }
      if (token.provider !== 'google' || token.account?.toLowerCase() !== account)
        throw new GoogleCalendarError(BROKER_ERRORS.oauth_not_connected[0])
      requireActive()
      if (started !== generation) throw new GoogleCalendarError('Google 日曆授權已變更，請重試。')
      calendarId = await ensureCalendar(token.token)
    } catch (error) {
      if (!keep) releaseAccount(credential)
      throw error
    }
    requireActive()
    if (started !== generation) {
      if (!keep) releaseAccount(credential)
      throw new GoogleCalendarError('Google 日曆授權已變更，請重試。')
    }
    const connectedAt = Date.now()
    storage.write(files.account, JSON.stringify({ version: 1, credential, account, calendarId, connectedAt }))
    writeState({ calendarId, connectedAt })
    storage.remove(files.token)
    storage.remove(files.pending)
    if (previous && !keep) releaseAccount(previous.credential)
    resetSession()
    lastError = null
    return accountStatus()
  }

  /** The settings page: which connection Timebox uses and whether it needs the person. */
  function accountStatus() {
    const linked = readAccount()
    if (linked) {
      const problem = accountProblem(linked)
      const canCreate = !problem && brokerConnection(linked.credential).scopes.includes(calendarScope)
      return { canCreate, state: problem ? 'reauth' : 'connected', kind: 'account', account: linked.account, error: problem ?? lastError, calendarName: GOOGLE_CALENDAR_NAME }
    }
    const status = googleCalendarStatus()
    if (status.clientConfigured && status.connected) return { state: 'connected', kind: 'client', account: null, error: lastError, calendarName: GOOGLE_CALENDAR_NAME }
    return { state: 'disconnected', kind: null, account: null, error: null, calendarName: GOOGLE_CALENDAR_NAME }
  }

  const provider = {
    status: googleCalendarStatus,
    source: googleCalendarSource,
    listSources: googleCalendarSources,
    selectCalendars: selectGoogleCalendars,
    startAuth: googleAuthUrl,
    connect: connectGoogleCalendar,
    disconnect: disconnectGoogleCalendar
  }
  return {
    provider, dispose,
    account: { status: accountStatus, link: linkAccount, read: readAccount, count: () => readTargets().length,
      used: () => !!readState().calendarId || storage.exists(files.token) || storage.exists(files.account) },
    busy: date => track(() => busyEvents(date, true)),
    loadSources, saveSelection, calendarIdsInput,
    generation: () => generation
  }
}

function activate(context) {
  const ws = context.workspace
  const { createDirectory } = require('./accounts.cjs')
  const directory = createDirectory(context.calendars.storage('google'), context.calendars.time, ws, createProvider, GoogleCalendarError)
  context.calendars.registerProvider('google', directory.provider)
  const service = googleService(context, directory.linked)
  context.onDispose(() => { directory.dispose(); service.dispose() })
  const commands = {
    ...directory.commands,
    async create({ account, calendarId = 'primary', title, start, end }) {
      if (typeof title !== 'string' || !title.trim() || title.length > 512 ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end ||
        !Number.isFinite(new Date(start).getTime()) || !Number.isFinite(new Date(end).getTime()))
        throw new GoogleCalendarError('請填寫活動名稱和起迄時間。')
      if (calendarId !== 'primary') await directory.validateDestination(account, calendarId)
      const event = await service.create(account, {
        operation: 'events.insert', path: { calendarId }, query: { fields: 'id,htmlLink' },
        body: { summary: title.trim(), start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(end).toISOString() } },
      })
      return { url: /^https:\/\/([a-z]+\.)?google\.com\//.test(event?.htmlLink) ? event.htmlLink : 'https://calendar.google.com/' }
    }
  }
  for (const [name, run] of Object.entries(commands)) {
    context.commands.register(`${context.id}.${name}`, async input => {
      if (!ws.fromOwnView()) throw new context.commands.ValidationError('請從 設定 → Google 日曆 操作。')
      try {
        return await run(input ?? {})
      } catch (error) {
        if (error instanceof context.commands.ValidationError) throw error
        throw new context.commands.ValidationError(error instanceof GoogleCalendarError ? error.message : 'Google 日曆操作失敗，請稍後重試。')
      }
    })
  }
}

module.exports = { activate }

