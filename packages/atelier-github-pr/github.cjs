'use strict'

const API = 'https://api.github.com'
/** Reading stops with this share of the hourly quota left: the account's other tools use the same one. */
const RESERVE = 0.1

class GitHubError extends Error {
  constructor(code, { status, retryAt } = {}) {
    super(code)
    this.code = code
    this.status = status
    this.retryAt = retryAt
  }
}

/** The URL of a relation in a `Link` header, only when it stays on the API. */
function linked(header, rel) {
  for (const part of (header || '').split(',')) {
    const match = /<([^>]+)>;\s*rel="(\w+)"/.exec(part)
    if (match?.[2] === rel && match[1].startsWith(API + '/')) return match[1].slice(API.length)
  }
  return null
}

/** When a refusal is about quota: the moment to try again. Otherwise null. */
function retryTime(response, message, now) {
  const after = Number(response.headers.get('retry-after'))
  if (after > 0) return now + after * 1000
  if (response.headers.get('x-ratelimit-remaining') === '0') return Number(response.headers.get('x-ratelimit-reset')) * 1000 || now + 60_000
  return response.status === 429 || /rate limit|abuse/i.test(message) ? now + 60_000 : null
}

/**
 * GitHub reads for one connection. `token(refused)` gives the current access token; after a 401
 * `refused` is the token GitHub did not accept.
 * Redirects are never followed: a renamed repository answers with one, and the token must not travel.
 */
function createGitHub({ token, signal, budget = Infinity, fetch: request = globalThis.fetch, now = Date.now, wait = delay }) {
  let left = budget, pausedUntil = 0
  async function call(path, { etag, body } = {}) {
    let refused
    for (let attempt = 0; ; attempt++) {
      if (pausedUntil > now()) throw new GitHubError('rate_limited', { retryAt: pausedUntil })
      if (left-- <= 0) throw new GitHubError('budget')
      const value = await token(refused)
      signal?.throwIfAborted()
      let response, data
      try {
        response = await request(API + path, {
          method: body ? 'POST' : 'GET',
          redirect: 'manual',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + value,
            'User-Agent': 'Atelier',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(etag && { 'If-None-Match': etag }),
            ...(body && { 'Content-Type': 'application/json' }),
          },
          ...(body && { body: JSON.stringify(body) }),
          signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
        })
        const text = await response.text()
        data = text ? JSON.parse(text) : null
      } catch (error) {
        signal?.throwIfAborted()
        // An unreadable error page still has a status; a broken success or connection is worth another try.
        if (!response || response.ok) {
          if (attempt >= 2) throw new GitHubError('offline')
          await wait(1000 * 2 ** attempt, signal)
          continue
        }
      }
      const { status, headers } = response
      const limit = Number(headers.get('x-ratelimit-limit')), remaining = headers.get('x-ratelimit-remaining')
      if (limit && remaining !== null && Number(remaining) < limit * RESERVE)
        pausedUntil = Number(headers.get('x-ratelimit-reset')) * 1000 || now() + 60_000
      if (status === 304) return { notModified: true }
      if (response.ok) return { data, etag: headers.get('etag'), next: linked(headers.get('link'), 'next'), last: linked(headers.get('link'), 'last') }
      if (status === 401) {
        if (refused) throw new GitHubError('unauthorized', { status })
        refused = value
        continue
      }
      if (status === 403 || status === 429) {
        const retryAt = retryTime(response, String(data?.message ?? ''), now())
        if (retryAt) {
          pausedUntil = retryAt
          throw new GitHubError('rate_limited', { status, retryAt })
        }
        throw new GitHubError('forbidden', { status })
      }
      if (status >= 300 && status < 400) throw new GitHubError('moved', { status })
      if (status === 404 || status === 410 || status === 451) throw new GitHubError('not_found', { status })
      if (status >= 500 && attempt < 2) {
        await wait(1000 * 2 ** attempt, signal)
        continue
      }
      throw new GitHubError('http_' + status, { status })
    }
  }
  /** Every row of a listing, page by page. `rows` picks them out of a wrapped answer. */
  async function* pages(path, rows = (data) => data) {
    for (let next = path; next; ) {
      const page = await call(next)
      const items = rows(page.data)
      if (!Array.isArray(items)) throw new GitHubError('invalid_response')
      yield items
      next = page.next
    }
  }
  async function user() {
    const { data } = await call('/user')
    if (!Number.isSafeInteger(data?.id) || typeof data.login !== 'string') throw new GitHubError('invalid_response')
    return { account: data.id, login: data.login }
  }
  /**
   * The repositories the account may read here. A GitHub App's token reaches those of its installations; a personal
   * token those the person belongs to.
   */
  async function repositories(app) {
    const found = new Map()
    const add = (items) => {
      for (const r of items) if (Number.isSafeInteger(r?.id) && typeof r.full_name === 'string') found.set(r.id, { id: r.id, name: r.full_name, private: r.private === true, owner: Number.isSafeInteger(r.owner?.id) ? r.owner.id : null })
    }
    if (!app) for await (const items of pages('/user/repos?per_page=100&sort=full_name')) add(items)
    else
      for await (const installs of pages('/user/installations?per_page=100', (d) => d?.installations))
        for (const install of installs) {
          if (install.suspended_at) continue
          for await (const items of pages(`/user/installations/${Number(install.id)}/repositories?per_page=100`, (d) => d?.repositories)) add(items)
        }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
  return { call, pages, user, repositories }
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => (clearTimeout(timer), reject(signal.reason))
    const timer = setTimeout(() => (signal?.removeEventListener('abort', abort), resolve()), ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

module.exports = { createGitHub, GitHubError }
