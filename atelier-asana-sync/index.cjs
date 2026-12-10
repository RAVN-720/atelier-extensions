'use strict'

const { open } = require('node:fs/promises')
const { constants } = require('node:fs')
const { join } = require('node:path')
const manifest = require('./extension.json')
const intervalMs = 5 * 60_000

function counts(result, names) {
  return Object.fromEntries(names.filter(key => Number.isSafeInteger(result?.[key]) && result[key] >= 0)
    .map(key => [key, result[key]]))
}

function noArguments(input) {
  if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
    throw new Error('This procedure accepts no arguments')
  }
}

function register(host) {
  const stateDir = join(host.paths.dataDir(), 'extension-data', manifest.id)
  let running = false
  let timer
  let lastScheduled = null

  async function readConfig() {
    let source
    try {
      const file = await open(join(stateDir, 'config.json'), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > 16384 || (stat.mode & 0o022) || stat.uid !== process.getuid()) {
          throw new Error('Invalid local configuration file')
        }
        source = await file.readFile('utf8')
      } finally { await file.close() }
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw new Error('Could not read Asana sync configuration')
    }
    try {
      const config = JSON.parse(source)
      if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error()
      return config
    } catch {
      throw new Error('Invalid Asana sync configuration')
    }
  }

  async function run(dryRun) {
    if (running) {
      if (dryRun) throw new Error('Asana sync is busy')
      return
    }
    running = true
    let failure = 'configuration'
    try {
      const config = await readConfig()
      if (!dryRun && config?.enabled !== true) return
      if (!config || typeof config.atelierProjectId !== 'string' || !config.atelierProjectId.trim()
        || typeof config.credentialName !== 'string' || !/^(?:[A-Z][A-Z0-9_]*_)?ASANA_TOKEN$/.test(config.credentialName)) {
        throw new Error()
      }
      failure = 'credential'
      const environment = host.projects.loadProjectEnvironment(config.atelierProjectId)
      const token = environment[config.credentialName]
      if (typeof token !== 'string' || !token.trim()) throw new Error()
      failure = 'sync'
      const { runSync } = await import('./sync.mjs')
      const { daemonClient } = await import('./client.mjs')
      const result = await runSync({ config, call: daemonClient(process.env), stateDir, token, dryRun })
      const summary = {
        import: counts(result.import, ['fetched', 'eligible', 'alreadyLinked', 'scopeChanged', 'planned', 'imported', 'routed', 'unrouted', 'routingFailed', 'unavailable', 'failed',
          'relationsRead', 'blockerEdges', 'parentEdges', 'relationsUnavailable', 'overBlockerLimit', 'unresolvedBlockers', 'unresolvedParents', 'parentConflicts'])
      }
      if (!dryRun) lastScheduled = { at: Date.now(), ok: !summary.import.failed && !summary.import.parentConflicts, ...summary }
      return summary
    } catch (error) {
      const httpStatus = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : null
      // A missing daemon capability is a fixed name, safe to report: the daemon needs an update.
      if (['trackerAsanaRelations', 'trackerAutoRoute'].includes(error?.daemonCapability)) failure = 'daemon update required: ' + error.daemonCapability
      if (!dryRun) lastScheduled = { at: Date.now(), ok: false, failure, httpStatus }
      // API response bodies and arbitrary thrown text can contain workspace data.
      if (dryRun) throw new Error('Asana dry run failed (' + failure + (httpStatus ? ', HTTP ' + httpStatus : '') + ')')
    } finally {
      running = false
    }
  }

  host.hooks.handlers({
    'asanaSync.dryRun': input => { noArguments(input); return run(true) },
    'asanaSync.status': async input => {
      noArguments(input)
      const config = await readConfig()
      return { configured: Boolean(config), enabled: config?.enabled === true, intervalMs, running, lastScheduled }
    }
  })
  host.hooks.start(() => {
    if (timer) return
    timer = setInterval(() => { void run(false) }, intervalMs)
    timer.unref()
  })
}

module.exports = { apiVersion: 1, version: manifest.version, register }
