#!/usr/bin/env node
/** Create a Linear issue bound to an existing Atelier task or conversation.
 * Usage: atelier-linear-create --input request.json [--assignee-email you@example.com]
 * The assignee comes from the flag, then from linear.email in <dataDir>/identity.json.
 * Required JSON: teamId, title, requestKey, and exactly one taskId/conversationId.
 * Optional: description, priority, stateId, linearProjectId, labelIds.
 * LINEAR_API_KEY and the standard ATELIER_URL / ATELIER_TOKEN environment apply.
 * Retain the request file and reuse it after failure; never change requestKey to retry.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRequest } from './lib/daemon-request.mjs'
import { linearSettings } from './lib/identity.mjs'
import { createLinkedLinearIssue } from './lib/linear-create.mjs'

/** Linear's own error text and validation constraints, bounded and without the key. */
export function linearErrorDetail(errors, secret) {
  const clip = (value, max) => {
    let flat = String(value)
    if (secret) flat = flat.split(secret).join('[redacted]')
    flat = flat.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
    return flat.length > max ? `${flat.slice(0, max)}…` : flat
  }
  const parts = (Array.isArray(errors) ? errors : []).slice(0, 5).map(error => {
    const constraints = (Array.isArray(error?.extensions?.validationErrors) ? error.extensions.validationErrors : [])
      .slice(0, 5)
      .flatMap(item => Object.entries(item?.constraints && typeof item.constraints === 'object' ? item.constraints : {})
        .map(([name, text]) => `${clip(name, 60)}: ${clip(text, 200)}`))
      .slice(0, 5)
    const message = clip(error?.message ?? 'unknown error', 300)
    const shown = error?.extensions?.userPresentableMessage
    const text = shown && clip(shown, 300) !== message ? `${message} — ${clip(shown, 300)}` : message
    return constraints.length ? `${text} (${constraints.join('; ')})` : text
  })
  const detail = parts.join(' | ') || 'no error detail'
  return detail.length > 2000 ? `${detail.slice(0, 2000)}…` : detail
}

export async function run(argv, { env = process.env, fetch: request = fetch, out = console.log, err = console.error } = {}) {
  try {
    const flags = Object.fromEntries(argv.flatMap((flag, i) => i % 2 ? [] : [[flag, argv[i + 1]]]))
    if (argv.length % 2 || argv.length !== Object.keys(flags).length * 2 || !flags['--input']
      || Object.keys(flags).some(flag => !['--input', '--assignee-email'].includes(flag))) throw new Error('Usage: atelier-linear-create --input request.json [--assignee-email you@example.com]')
    if (!env.LINEAR_API_KEY) throw new Error('LINEAR_API_KEY is required')
    const { email } = linearSettings({ email: flags['--assignee-email'] }, ['email'], env)
    const input = JSON.parse(readFileSync(resolve(flags['--input']), 'utf8'))
    const call = async (path, value) => {
      const req = buildRequest([path, JSON.stringify(value)], env)
      const response = await request(req.url, { ...req.init, signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`Daemon ${path} failed with HTTP ${response.status}`)
      const payload = await response.json()
      if (!payload.ok) throw new Error(`Daemon ${path} failed; inspect its response locally before retrying`)
      return payload.result
    }
    const linear = async (query, variables) => {
      const response = await request('https://api.linear.app/graphql', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: env.LINEAR_API_KEY },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30_000)
      })
      const payload = await response.json().catch(() => null)
      if (payload?.errors?.length) {
        throw new Error(`Linear rejected the request${response.ok ? '' : ` with HTTP ${response.status}`}: ${linearErrorDetail(payload.errors, env.LINEAR_API_KEY)}; retain the request file and rerun the same request once the cause is fixed`)
      }
      if (!response.ok) throw new Error(`Linear failed with HTTP ${response.status}; retain the request file and retry the same request`)
      if (!payload?.data) throw new Error('Linear returned no data; retain the request file and retry the same request')
      return payload.data
    }
    out(JSON.stringify(await createLinkedLinearIssue(input, { call, linear, assigneeEmail: email }), null, 2))
    return 0
  } catch (error) {
    err(error instanceof Error ? error.message : String(error))
    return 1
  }
}

const entrypoint = process.argv[1]
if (entrypoint && existsSync(entrypoint) && realpathSync(entrypoint) === fileURLToPath(import.meta.url)) {
  process.exitCode = await run(process.argv.slice(2))
}
