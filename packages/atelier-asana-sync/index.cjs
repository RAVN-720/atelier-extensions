'use strict'

const { join } = require('node:path')
const manifest = require('./extension.json')
const intervalMs = 15 * 60_000
const writebackDelayMs = 10_000
const id = manifest.id

function noArguments(input) {
  if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
    throw new Error('This procedure accepts no arguments')
  }
}

function register(host) {
  const dir = join(host.paths.dataDir(), 'extension-data', id)
  const { ValidationError } = host.errors
  // Hosts before managed views and extension secrets keep the version 1 account running.
  const secrets = host.secrets ?? null
  // Hosts before the vault picker connect over OAuth only.
  const credentials = host.credentials ?? null
  const fromOwnView = () => host.caller?.fromOwnView() === true
  let engine
  let timer, writebackTimer

  async function load() {
    if (engine) return engine
    const [{ createEngine }, { daemonClient }] = await Promise.all([import('./engine.mjs'), import('./client.mjs')])
    engine ??= createEngine({
      dir, secrets, credentials, notifications: host.notifications, skips, call: daemonClient(process.env), intake: host.intake ?? null,
      legacyToken: account => host.projects.loadProjectEnvironment(account.atelierProjectId)[account.credentialName]
    })
    return engine
  }

  /**
   * Settings procedures answer only the admin's own clicks on this page. A
   * refusal the page can show passes through; anything else becomes a plain
   * message, because Asana or Atelier text can quote workspace content.
   */
  function fromView(action) {
    return async input => {
      if (!fromOwnView()) throw new ValidationError('只能從 Asana 的設定頁操作。')
      const current = await load()
      try {
        return await action(current, input ?? {})
      } catch (error) {
        const { UserError } = await import('./rules.mjs')
        if (error instanceof UserError) throw new ValidationError(error.message)
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? `（HTTP ${error.status}）` : ''
        throw new ValidationError(error?.account ? '這個 Asana 帳號需要重新連結。' : `Asana 同步沒有完成${status}，請稍後再試。`)
      }
    }
  }

  const serviceCommands = {}
  const { allowed } = require('./requests.cjs')
  const context = { id, workspace: host.caller,
    commands: { ValidationError, register(name, handler) { serviceCommands[name] = handler } } }
  const skips = require('./source-skips.cjs').createSkipRules({
    ...context, workspace: { fromOwnView, secrets, intake: host.intake }
  }, 'Asana', async source => {
    const { skipOptions } = await import('./mentions.mjs')
    return skipOptions(await (await load()).store.read(), source)
  })
  const stop = require('./operations.cjs').register(context, async origin => {
    const { accounts, rules } = await (await load()).load()
    return accounts.filter(c => {
      if (!c.connected || c.needsReconnect || !c.userGid || c.kind === 'legacy') return false
      const projects = rules.filter(rule => rule.accountId === c.id).map(rule => rule.atelierProjectId)
      return c.kind === 'vault' ? allowed(host, origin, c.credential, projects)
        : !projects.length || projects.includes(origin.projectId)
    }).map(c => ({ account: c.id, credential: c.credential ?? c.kind, userGid: c.userGid, label: c.email || c.name }))
  }, async c => (await load()).authorizeService(c))
  host.caller?.onDispose?.(stop)

  host.hooks.handlers({
    ...serviceCommands,
    [`${id}.state`]: fromView(current => current.view()),
    [`${id}.saveApp`]: fromView((current, input) => current.saveApp(input)),
    [`${id}.startConnect`]: fromView((current, input) => current.startConnect(input)),
    [`${id}.finishConnect`]: fromView((current, input) => current.finishConnect(input)),
    [`${id}.connectItem`]: fromView((current, input) => current.connectItem(input)),
    [`${id}.disconnect`]: fromView((current, input) => current.disconnect(input)),
    [`${id}.options`]: fromView((current, input) => current.options(input)),
    [`${id}.preview`]: fromView((current, input) => current.preview(input)),
    [`${id}.saveRules`]: fromView((current, input) => current.saveRules(input)),
    [`${id}.runNow`]: fromView(async current => { await current.run('manual'); return current.view() }),
    // Agents and scripts read counts only; rule names and task text stay on the settings page.
    'asanaSync.status': async input => {
      noArguments(input)
      const state = await (await load()).store.read()
      return { configured: Boolean(state?.rules.length), enabled: Boolean(state?.rules.some(rule => rule.enabled)), intervalMs,
        running: engine.isRunning(), lastScheduled: state?.lastRun ?? null }
    }
  })

  function scheduleWriteback() {
    if (writebackTimer) return
    writebackTimer = setTimeout(() => {
      writebackTimer = null
      void load().then(current => current.writebackOnly()).catch(() => {})
    }, writebackDelayMs)
    writebackTimer.unref()
  }

  host.hooks.start(() => {
    if (timer) return
    const later = ms => { timer = setTimeout(round, ms); timer.unref() }
    const round = () => { void load().then(current => current.run('scheduled')).catch(() => {}).finally(() => later(intervalMs)) }
    later(intervalMs)
    // The host restarts many times a day: count from the last stored round, not from this start.
    void load().then(current => current.store.read()).then(state => {
      const since = Date.now() - (+new Date(state?.lastRun?.at ?? 0) || 0)
      if (since > 0 && since < intervalMs) { clearTimeout(timer); later(intervalMs - since) }
      else { clearTimeout(timer); round() }
    }).catch(() => {})
    // A task finishing moves its workflow; writeback follows within seconds instead of the next round.
    host.events.onEvent(event => { if (event?.channel === 'task:workflow_update') scheduleWriteback() })
  })
}

module.exports = { apiVersion: 1, version: manifest.version, register }
