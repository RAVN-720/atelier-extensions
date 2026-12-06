/** The daemon RPC and Linear GraphQL used by scheduled writeback. */
import { daemonHeaders } from './daemon-request.mjs'

const LINEAR_API = 'https://api.linear.app/graphql'

export async function callDaemon(daemon, path, input, timeoutMs = 30 * 60_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${daemon}/call`, {
      method: 'POST',
      headers: daemonHeaders(),
      body: JSON.stringify({ path, input }),
      signal: controller.signal
    })
    if (!response.ok) throw new Error(`${path} failed with HTTP ${response.status}`)
    const payload = await response.json()
    if (!payload.ok) throw new Error(`${path} failed: ${payload.error}`)
    return payload.result
  } finally {
    clearTimeout(timer)
  }
}

export async function linearGraphql(query, variables) {
  const key = process.env.LINEAR_API_KEY
  if (!key) throw new Error('LINEAR_API_KEY is not set; pass --snapshot instead')
  const response = await fetch(LINEAR_API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: key },
    body: JSON.stringify({ query, variables })
  })
  const payload = await response.json()
  if (payload.errors?.length) throw new Error(`Linear API: ${payload.errors[0].message}`)
  return payload.data
}
