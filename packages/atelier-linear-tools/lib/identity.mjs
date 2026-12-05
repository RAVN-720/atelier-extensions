import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The existing Atelier daemon data directory. */
export const dataDir = (env = process.env) => env.ATELIER_DATA || join(homedir(), 'Library', 'Application Support', 'atelier')
export const identityPath = (env = process.env) => join(dataDir(env), 'identity.json')

const line = (value, max) => {
  const text = typeof value === 'string' ? value.trim() : ''
  return text && text.length <= max && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) ? text : null
}
const matching = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : null
const FIELDS = {
  email: value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null,
  workspace: value => matching(value, /^[A-Za-z0-9-]{1,60}$/),
  team: value => matching(value, /^[A-Za-z0-9-]{1,20}$/),
  product: value => line(value, 40)
}
const FLAGS = { email: '--assignee-email', workspace: '--workspace', team: '--team', product: '--product' }

/** The `linear` block of identity.json, or null when the file or the block is missing or unusable. */
export function readLinearIdentity(env = process.env) {
  try {
    const path = identityPath(env)
    if (statSync(path).size > 64 * 1024) return null
    const raw = JSON.parse(readFileSync(path, 'utf8'))?.linear
    const [email, workspace, team, product] = Object.keys(FIELDS).map(name => FIELDS[name](raw?.[name]))
    return email && workspace && team ? { email, workspace, team, ...(product ? { product } : {}) } : null
  } catch { return null }
}

/** Each wanted value from its flag, then identity.json; a missing one stops the run. */
export function linearSettings(flags, wanted, env = process.env) {
  const identity = readLinearIdentity(env) ?? {}
  const settings = {}
  for (const name of wanted) {
    const value = flags[name] === undefined ? identity[name] : FIELDS[name](flags[name])
    if (!value) throw new Error(`Linear ${name} is ${flags[name] === undefined ? 'missing' : 'invalid'}: pass ${FLAGS[name]} or set linear in ${identityPath(env)} (see the package README)`)
    settings[name] = value
  }
  return settings
}
