const api = 'https://app.asana.com/api/1.0'

/**
 * `token` is a fixed token or an async provider. A provider is asked again with
 * `{ refresh: true }` once when Asana answers 401, so an expired OAuth access
 * token renews mid-run.
 */
export function asanaClient(token, network = fetch, onRefused) {
  if (!token) throw new Error('Missing Asana credential')
  const provide = typeof token === 'function' ? token : async () => token
  async function request(method, path, query, body) {
    if (!/^\/[a-zA-Z0-9/_-]+$/.test(path)) throw new Error('Invalid Asana API path')
    const url = new URL(api + path)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value != null) url.searchParams.set(key, String(value))
    }
    const send = async refresh => network(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${await provide(refresh ? { refresh: true } : undefined)}`,
        ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify({ data: body }) } : {})
    })
    let response
    try {
      response = await send(false)
      if (response.status === 401 && typeof token === 'function') response = await send(true)
    } catch (error) {
      if (error?.account) await onRefused?.()
      throw error
    }
    if (response.status === 401) await onRefused?.()
    if (!response.ok) throw Object.assign(new Error(`Asana ${method} returned HTTP ${response.status}`), { status: response.status })
    const parsed = await response.json()
    if (!parsed || !Object.hasOwn(parsed, 'data')) throw new Error('Invalid Asana response')
    return parsed
  }
  return {
    get: async (path, query) => (await request('GET', path, query)).data,
    put: async (path, data, query) => (await request('PUT', path, query, data)).data,
    async list(path, query) {
      const items = [], offsets = new Set()
      let offset
      do {
        const page = await request('GET', path, { limit: 100, ...query, offset })
        if (!Array.isArray(page.data)) throw new Error('Invalid Asana page')
        items.push(...page.data)
        if (page.next_page == null) break
        offset = page.next_page.offset
        if (typeof offset !== 'string' || !offset || offsets.has(offset)) throw new Error('Invalid Asana pagination cursor')
        offsets.add(offset)
      } while (offset)
      return items
    }
  }
}

export function daemonClient(env, network = fetch) {
  const base = new URL(env.ATELIER_DAEMON_URL || env.ATELIER_URL || `http://127.0.0.1:${env.ATELIER_PORT || 8787}`)
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol)) {
    throw new Error('The sync must run against the local daemon')
  }
  return async (path, input) => {
    const response = await network(new URL('/call', base), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10 * 60_000),
      headers: {
        'content-type': 'application/json',
        'x-atelier-agent-run': '1',
        ...(env.ATELIER_TOKEN ? { authorization: `Bearer ${env.ATELIER_TOKEN}` } : {})
      },
      body: JSON.stringify({ path, input })
    })
    if (!response.ok) throw Object.assign(new Error(`Atelier ${path} returned HTTP ${response.status}`), { status: response.status })
    const body = await response.json()
    // The code classifies the refusal; the message can quote task content and stays out.
    if (body.ok !== true) throw Object.assign(new Error(`Atelier ${path} failed`), typeof body.code === 'string' ? { code: body.code } : {})
    return body.result
  }
}
