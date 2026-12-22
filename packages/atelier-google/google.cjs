'use strict'

const { createHash, randomBytes } = require('node:crypto')

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'
// Desktop clients accept any loopback port. Nothing listens there: the person copies the address from the browser.
const REDIRECT_URI = 'http://127.0.0.1:8765/'
const PENDING_MS = 15 * 60_000
const TIMEOUT_MS = 20_000

/** Asked of every connection: which Google account it is. */
const IDENTITY_SCOPES = ['openid', 'email']
/**
 * What a connection can do, each a set of scopes Google asks the person to grant. A new capability (Gmail send,
 * Drive read for Slides) is added here and reaches a connection only through an explicit re-authorization.
 */
const CAPABILITIES = Object.freeze({
  calendar: Object.freeze({ label: '日曆活動', scopes: Object.freeze(['https://www.googleapis.com/auth/calendar.events']) }),
})
const DEFAULT_CAPABILITIES = Object.freeze(['calendar'])
// Google reports `email` under its long name.
const ALIASES = { email: 'https://www.googleapis.com/auth/userinfo.email' }
const normalScope = (scope) => ALIASES[scope] ?? scope

const MESSAGES = {
  client_invalid: '這個保管庫項目不是 Google OAuth 用戶端 JSON（需要「電腦版應用程式」的 client_id 和 client_secret）。',
  credential_not_granted: '請重新選擇 OAuth 用戶端。',
  credential_not_found: '保管庫項目已刪除，請重新選擇 OAuth 用戶端。',
  credential_vault_unavailable: '保管庫目前無法解密 OAuth 用戶端。',
  pending_missing: '找不到進行中的授權，請重新開始。',
  pending_expired: '這次授權已超過 15 分鐘，請重新開始。',
  address_invalid: '請貼上授權後瀏覽器網址列的完整網址。',
  address_code: '網址裡沒有授權碼，請貼上授權後網址列的完整網址。',
  state_mismatch: '這個網址屬於另一次授權，請用最新打開的授權頁。',
  access_denied: '你在 Google 同意畫面拒絕了存取。',
  consent_failed: 'Google 授權沒有完成，請重新開始。',
  code_used: '授權碼已使用過或已過期，請重新開始。',
  no_refresh: 'Google 沒有回傳長期授權。請到 Google 帳戶的「第三方應用程式」移除這個應用程式後再授權一次。',
  identity_missing: 'Google 沒有回傳帳號身分，請重新授權並允許查看電子郵件地址。',
  expired: 'Google 授權已失效（測試中的應用程式每 7 天失效一次），請重新授權。',
  client_changed: 'OAuth 用戶端已更換，請重新授權。',
  offline: '無法連上 Google，稍後會重試。',
  failed: 'Google 回應錯誤，稍後會重試。',
}

/** `code` names the cause; `reauth` marks a cause only a new authorization fixes; `status` is Google's HTTP status. */
class GoogleError extends Error {
  constructor(code, { status = null, reauth = false, reason = null, message } = {}) {
    super(message ?? MESSAGES[code] ?? MESSAGES.failed)
    this.name = 'GoogleError'
    this.code = code
    this.status = status
    this.reauth = reauth
    this.reason = reason
  }
}

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v) => typeof v === 'string' && v.trim().length > 0

/** The Desktop app client JSON Google Cloud downloads (`{"installed": {...}}`), or its inner object. */
function parseClient(value) {
  let raw
  try {
    raw = typeof value === 'string' ? JSON.parse(value) : value
  } catch {
    throw new GoogleError('client_invalid')
  }
  const record = isRecord(raw) && isRecord(raw.installed) ? raw.installed : raw
  if (!isRecord(record) || !text(record.client_id) || !text(record.client_secret)) throw new GoogleError('client_invalid')
  return { clientId: record.client_id.trim(), clientSecret: record.client_secret.trim() }
}

/** Every scope the given capabilities need, identity first. */
function scopesFor(capabilities) {
  const list = [...IDENTITY_SCOPES]
  for (const name of capabilities) {
    const capability = CAPABILITIES[name]
    if (!capability) throw new GoogleError('failed', { message: '不支援的 Google 權限：' + name })
    for (const scope of capability.scopes) if (!list.includes(scope)) list.push(scope)
  }
  return list
}

/** Capabilities whose scopes are all in `granted`. */
function grantedCapabilities(granted) {
  const have = new Set(granted.map(normalScope))
  return Object.keys(CAPABILITIES).filter((name) => CAPABILITIES[name].scopes.every((s) => have.has(s)))
}

/** A consent URL with PKCE, plus what `finish` needs to keep (secret) until the person pastes the address back. */
function authorization({ client, capabilities, loginHint, now = Date.now() }) {
  const verifier = randomBytes(48).toString('base64url')
  const state = randomBytes(24).toString('base64url')
  const scopes = scopesFor(capabilities)
  const url = new URL(AUTH_ENDPOINT)
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString()
  return {
    url: url.toString(),
    pending: { version: 1, state, verifier, redirectUri: REDIRECT_URI, capabilities: [...capabilities], expiresAt: now + PENDING_MS },
  }
}

function checkPending(pending, now = Date.now()) {
  if (!isRecord(pending) || pending.version !== 1 || !text(pending.state) || !text(pending.verifier)) throw new GoogleError('pending_missing')
  if (now >= pending.expiresAt) throw new GoogleError('pending_expired')
  return pending
}

/** The address the browser could not load after consent; `state` must match the pending authorization. */
function parseRedirect(address, pending) {
  if (typeof address !== 'string' || !address.trim() || address.length > 8192) throw new GoogleError('address_invalid')
  let params
  try {
    const url = new URL(address.trim())
    if (!/^https?:$/.test(url.protocol)) throw new Error()
    params = url.searchParams
  } catch {
    throw new GoogleError('address_invalid')
  }
  const error = params.get('error')
  if (error) throw new GoogleError(error === 'access_denied' ? 'access_denied' : 'consent_failed')
  const code = params.get('code')
  if (!code) throw new GoogleError('address_code')
  if (params.get('state') !== pending.state) throw new GoogleError('state_mismatch')
  return code
}

/** Google's short machine reason (`invalid_grant`, `notFound`), never its message text. */
function reasonOf(body) {
  if (!isRecord(body)) return null
  const e = body.error
  const candidates = typeof e === 'string' ? [e] : isRecord(e) ? [e.errors?.[0]?.reason, e.status] : []
  return candidates.find((v) => typeof v === 'string' && /^[A-Za-z_]{1,64}$/.test(v)) ?? null
}

async function call(url, init, { fetch = globalThis.fetch, signal } = {}) {
  let response
  try {
    response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
    })
  } catch {
    throw new GoogleError('offline')
  }
  let body = null
  try {
    const raw = await response.text()
    body = raw ? JSON.parse(raw) : null
  } catch {
    body = null
  }
  return { status: response.status, ok: response.ok, body }
}

const postForm = (url, form, options) =>
  call(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  }, options)

function access(body, now) {
  if (!isRecord(body) || !text(body.access_token)) throw new GoogleError('failed')
  const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600
  return { value: body.access_token, expiresAt: now + seconds * 1000 }
}

/** Who signed in, from the ID token Google returned on this TLS exchange (OpenID Connect 3.1.3.7 allows skipping its signature here). */
function identity(idToken, clientId) {
  try {
    const claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'))
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || !audience.includes(clientId)) throw new Error()
    if (!text(claims.sub) || !text(claims.email) || claims.email_verified === false) throw new Error()
    return { sub: claims.sub, email: claims.email.toLowerCase() }
  } catch {
    throw new GoogleError('identity_missing')
  }
}

/** Trades the pasted code for tokens and names the account. */
async function exchange({ client, pending, code, now = Date.now, ...options }) {
  const result = await postForm(TOKEN_ENDPOINT, {
    grant_type: 'authorization_code',
    code,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  }, options)
  if (!result.ok) {
    const reason = reasonOf(result.body)
    throw new GoogleError(reason === 'invalid_grant' ? 'code_used' : 'failed', { status: result.status, reason })
  }
  const body = result.body
  const token = access(body, now())
  const who = identity(body.id_token, client.clientId)
  const scopes = typeof body.scope === 'string' ? body.scope.split(/\s+/).filter(Boolean).map(normalScope) : []
  return { ...who, access: token, refreshToken: text(body.refresh_token) ? body.refresh_token : null, scopes }
}

/** A new access token for a stored grant. A lapsed or revoked grant asks for re-authorization. */
async function refresh({ client, refreshToken, now = Date.now, ...options }) {
  const result = await postForm(TOKEN_ENDPOINT, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: client.clientId,
    client_secret: client.clientSecret,
  }, options)
  if (!result.ok) {
    const reason = reasonOf(result.body)
    if (reason === 'invalid_grant' || reason === 'unauthorized_client' || reason === 'invalid_client')
      throw new GoogleError('expired', { status: result.status, reason, reauth: true })
    throw new GoogleError('failed', { status: result.status, reason })
  }
  return access(result.body, now())
}

/** Asks Google to forget a grant. Best effort: a grant Google already dropped is fine. */
async function revoke(token, options) {
  try {
    await postForm(REVOKE_ENDPOINT, { token }, options)
  } catch {
    // Removing the connection locally still stops all use.
  }
}

module.exports = {
  AUTH_ENDPOINT, TOKEN_ENDPOINT, REVOKE_ENDPOINT, REDIRECT_URI, IDENTITY_SCOPES, CAPABILITIES, DEFAULT_CAPABILITIES,
  GoogleError, MESSAGES, parseClient, scopesFor, grantedCapabilities, normalScope, authorization, checkPending,
  parseRedirect, exchange, refresh, revoke, reasonOf, call,
}
