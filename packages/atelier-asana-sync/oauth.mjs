import { createHash, randomBytes } from 'node:crypto'

export const AUTHORIZE_URL = 'https://app.asana.com/-/oauth_authorize'
const tokenUrl = 'https://app.asana.com/-/oauth_token'
const revokeUrl = 'https://app.asana.com/-/oauth_revoke'
/** Asana shows the code on its own page; the person pastes it into settings. */
export const REDIRECT_URI = 'urn:ietf:wg:oauth:2.0:oob'
/** Reading options, tasks and their comments, and completing a task on writeback. */
export const SCOPES = 'users:read workspaces:read projects:read tasks:read stories:read tasks:write'
export const PENDING_TTL_MS = 10 * 60_000

const base64url = bytes => Buffer.from(bytes).toString('base64url')

/** Asana's error answer for a code or refresh token it no longer honors. */
export const rejectedGrant = error => error?.status === 400 || error?.status === 401

export function beginAuthorization(app, now = Date.now()) {
  const verifier = base64url(randomBytes(48))
  const state = base64url(randomBytes(24))
  const url = new URL(AUTHORIZE_URL)
  url.searchParams.set('client_id', app.clientId)
  url.searchParams.set('redirect_uri', REDIRECT_URI)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', base64url(createHash('sha256').update(verifier).digest()))
  url.searchParams.set('code_challenge_method', 'S256')
  // A full-permission app may not name scopes; a scoped app must.
  url.searchParams.set('scope', app.scopeMode === 'full' ? 'default' : SCOPES)
  return { url: url.toString(), pending: { verifier, state, createdAt: now } }
}

async function post(network, url, form) {
  const response = await network(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString()
  })
  if (!response.ok) throw Object.assign(new Error(`Asana authorization returned HTTP ${response.status}`), { status: response.status })
  return response
}

function tokens(body, previousRefresh, now) {
  if (typeof body?.access_token !== 'string' || !body.access_token || !Number.isFinite(body.expires_in)) {
    throw new Error('Invalid Asana token response')
  }
  const refreshToken = typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : previousRefresh
  if (!refreshToken) throw new Error('Asana did not return a refresh token')
  return { accessToken: body.access_token, refreshToken, expiresAt: now + body.expires_in * 1000 }
}

export async function exchangeCode(app, pending, code, network = fetch, now = Date.now()) {
  const response = await post(network, tokenUrl, {
    grant_type: 'authorization_code', client_id: app.clientId, client_secret: app.clientSecret,
    redirect_uri: REDIRECT_URI, code, code_verifier: pending.verifier
  })
  const body = await response.json()
  const user = body?.data
  if (typeof user?.gid !== 'string' || !/^\d{1,30}$/.test(user.gid)) throw new Error('Invalid Asana token response')
  return { tokens: tokens(body, null, now), user: { gid: user.gid, name: typeof user.name === 'string' ? user.name : null, email: typeof user.email === 'string' ? user.email : null } }
}

export async function refreshTokens(app, refreshToken, network = fetch, now = Date.now()) {
  const response = await post(network, tokenUrl, {
    grant_type: 'refresh_token', client_id: app.clientId, client_secret: app.clientSecret, refresh_token: refreshToken
  })
  return tokens(await response.json(), refreshToken, now)
}

/** Asana revokes the grant through its refresh token. */
export async function revokeGrant(app, refreshToken, network = fetch) {
  await post(network, revokeUrl, { client_id: app.clientId, client_secret: app.clientSecret, token: refreshToken })
}
