'use strict'

/** Notion allows 180 requests a minute on most plans. Tasks use the same token, so stay below that. */
const spacing = 500
const idPattern = /^[0-9a-f]{32}$/

class NotionError extends Error {
  constructor(code, status) {
    super(code)
    this.code = code
    this.status = status
  }
}
/** Notion mixes dashed and plain ids. Everything here uses the plain form. */
function plain(id) {
  const value = String(id ?? '').replaceAll('-', '')
  if (!idPattern.test(value)) throw new NotionError('invalid_response')
  return value
}
const url = (page, discussion) => 'https://app.notion.com/p/' + page + (discussion ? '?d=' + discussion : '')

function createNotion({ token, signal, fetch: request = globalThis.fetch, wait = delay, now = Date.now }) {
  let next = 0
  async function call(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      const at = Math.max(now(), next)
      next = at + spacing
      await wait(at - now(), signal)
      const response = await request('https://api.notion.com/v1/' + path, {
        method,
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + token,
          'Notion-Version': '2025-09-03',
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
      })
      const data = await response.json().catch(() => ({}))
      if (response.ok) return data
      if ((response.status === 429 || response.status >= 500) && attempt < 3) {
        next = now() + Math.min(60, Number(response.headers.get('retry-after')) || 2 ** attempt) * 1000
        continue
      }
      throw new NotionError(data.code || 'http_' + response.status, response.status)
    }
  }
  async function* list(method, path, input = {}) {
    let cursor
    do {
      const query = { ...input, page_size: 100, ...(cursor && { start_cursor: cursor }) }
      const page =
        method === 'GET'
          ? await call('GET', path + '?' + new URLSearchParams(query))
          : await call('POST', path, query)
      if (!Array.isArray(page.results)) throw new NotionError('invalid_response')
      yield* page.results
      cursor = page.has_more ? page.next_cursor : null
    } while (cursor)
  }
  /** The person behind the token, and every author id that counts as that person. */
  async function identify() {
    const me = await call('GET', 'users/me')
    const person = me.type === 'person' ? me : me.bot?.owner?.user
    if (!person?.id) throw new NotionError('personal_token_required')
    return {
      account: plain(person.id),
      name: person.name || me.name || '',
      workspace: me.bot?.workspace_name || '',
      workspaceId: me.bot?.workspace_id ? plain(me.bot.workspace_id) : null,
      self: [...new Set([plain(me.id), plain(person.id)])],
    }
  }
  return {
    identify,
    /** Newest edits first. */
    pages: () =>
      list('POST', 'search', {
        filter: { property: 'object', value: 'page' },
        sort: { timestamp: 'last_edited_time', direction: 'descending' },
      }),
    page: (id) => call('GET', 'pages/' + id),
    dataSource: (id) => call('GET', 'data_sources/' + id),
    database: (id) => call('GET', 'databases/' + id),
    block: (id) => call('GET', 'blocks/' + id),
    markdown: async (id) => (await call('GET', 'pages/' + id + '/markdown')).markdown || '',
    async comments(id) {
      const rows = []
      for await (const row of list('GET', 'comments', { block_id: id })) rows.push(row)
      return rows
    },
  }
}
function delay(ms, signal) {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const abort = () => (clearTimeout(timer), reject(new NotionError('stopped')))
    const timer = setTimeout(() => (signal?.removeEventListener('abort', abort), resolve()), ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

module.exports = { createNotion, NotionError, plain, url }
