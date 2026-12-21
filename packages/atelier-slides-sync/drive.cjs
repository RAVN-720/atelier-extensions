'use strict'
const scope = 'https://www.googleapis.com/auth/drive.readonly'

const refuse = (code, status) => {
  throw Object.assign(new Error('Google Drive request failed: ' + code), { code, status })
}
function requireValue(ok) {
  if (!ok) refuse('invalid_response')
}

/** The authorized-user JSON Google's own tools write; its other keys are ignored. */
function authorizedUser(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    refuse('invalid_item')
  }
  const { client_id, client_secret, refresh_token } = value || {}
  if (![client_id, client_secret, refresh_token].every((v) => typeof v === 'string' && v.trim())) refuse('invalid_item')
  return { client_id, client_secret, refresh_token }
}

/** Reads Drive as the person behind `credentials`. Nothing is written to Drive. */
async function openDrive(credentials, signal) {
  async function json(url, options, refused = 'http') {
    const response = await fetch(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    })
    if (!response.ok) refuse([400, 401].includes(response.status) ? refused : 'http', response.status)
    return response.json()
  }
  const token = await json(
    'https://oauth2.googleapis.com/token',
    { method: 'POST', body: new URLSearchParams({ ...credentials, grant_type: 'refresh_token' }) },
    'unauthorized',
  )
  requireValue(token.access_token)
  if (!token.scope?.split(' ').includes(scope)) refuse('scope')
  const get = (path, params) =>
    json('https://www.googleapis.com/drive/v3/' + path + '?' + new URLSearchParams(params), {
      headers: { Authorization: 'Bearer ' + token.access_token },
    })
  const { user } = await get('about', { fields: 'user(permissionId,emailAddress)' })
  requireValue(user?.permissionId && user.emailAddress)
  return { account: user.permissionId, email: user.emailAddress, get }
}

async function pages(get, path, params, key) {
  const rows = []
  let pageToken
  do {
    const page = await get(path, { ...params, pageSize: '100', ...(pageToken ? { pageToken } : {}) })
    requireValue(!page.incompleteSearch && Array.isArray(page[key]))
    rows.push(...page[key])
    pageToken = page.nextPageToken
  } while (pageToken)
  return rows
}

module.exports = { authorizedUser, openDrive, pages, requireValue }
