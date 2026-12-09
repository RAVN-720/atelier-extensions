import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const repository = 'RAVN-720/atelier-extensions'
const repositoryId = 1484715650
export const dataDir = join(homedir(), 'Library/Application Support/atelier')

export function assertTrustedJob(env, event) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== repository ||
      env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_WORKFLOW_REF !== `${repository}/.github/workflows/dist.yml@refs/heads/main` ||
      !['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) ||
      event.repository?.id !== repositoryId || event.repository.full_name !== repository || event.repository.private !== true ||
      event.repository?.fork !== false || event.pull_request || event.deleted === true) {
    throw new Error('Only the private repository main dist workflow may use this runner')
  }
}

export function publisherConfig(data = dataDir) {
  let config
  try { config = JSON.parse(readFileSync(join(data, 'extensions-dist/config.json'), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return {}; throw new Error('Unreadable local publisher configuration') }
  if (config.enabled !== false) throw new Error('Disable the local dist publisher before using CI')
  if (config.repository !== `https://github.com/${repository}.git`) throw new Error('Unexpected publisher repository')
  if (!Array.isArray(config.allow ?? []) || (config.allow ?? []).some(value => typeof value !== 'string')) {
    throw new Error('Invalid host scan allow list')
  }
  return config
}

export function checkJob() {
  assertTrustedJob(process.env, JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')))
  publisherConfig()
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { checkJob() } catch { console.error('Runner admission denied: expected private main dist workflow and disabled local publisher'); process.exitCode = 1 }
}
