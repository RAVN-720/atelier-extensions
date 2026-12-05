import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const REPAIR_STATUSES = ['queued', 'dispatching', 'running', 'attention']

// One bounded, model-free health probe of the incident sensor, run by hand.
// The daemon owns continuous safety checks and the Atelier Owner wakes on an
// open circuit or stale coverage. Read-only unless `stop` (--stop) is passed,
// which disables new intake on a confirmed anomaly, as the old heartbeat did.
export async function inspectSidecar({ call, health, now = Date.now(), stop = false }) {
  const live = await health()
  if (!live?.ok || !/^[a-f0-9]{40}$/.test(live.bundleCommit ?? '')) throw new Error('Daemon bundle health is unavailable')
  const status = await call('workflowIncident.status', {})
  const legacy = await call('incident.status', {})
  if (typeof status?.settings?.enabled !== 'boolean' || !Array.isArray(status.incidents) || !status.safety) throw new Error('Sidecar status is incomplete')
  const incidents = status.incidents
  const active = incidents.filter(i => ['running', 'dispatching'].includes(i.status))
  // Signals are the owner's triage queue, not unresolved repairs.
  const repairs = incidents.filter(i => REPAIR_STATUSES.includes(i.status))
  const signals = Number.isFinite(status.openSignals) ? status.openSignals : incidents.filter(i => i.status === 'signal').length
  const safety = status.safety
  const reasons = [], warnings = []
  if (active.length > 1) reasons.push('More than one repair owns the host')
  if (repairs.length > (safety.limits?.unresolved ?? 2)) reasons.push('More than two unresolved repair incidents')
  if (safety.circuitOpen || safety.circuit) reasons.push('Sidecar safety circuit is latched')
  if (safety.requests?.filter(t => t > now - 600_000).length > 20 || safety.requests?.filter(t => t > now - 3_600_000).length > 100) reasons.push('Classifier request budget exceeded')
  if (safety.dispatches?.filter(t => t > now - 3_600_000).length > 2) reasons.push('Repair dispatch budget exceeded')
  const establishedRepair = active.some(i => Number.isFinite(i.updatedAt) && now - i.updatedAt > 180_000)
  if (establishedRepair) {
    const watch = status.repairWatch
    if (!watch || !Number.isFinite(watch.checkedAt) || now - watch.checkedAt > 180_000 || watch.repairs < active.length) reasons.push('Accepted repair monitoring is missing or stale')
    if (watch?.issues?.length) reasons.push('Accepted repair output could not be fully inspected')
    if (watch?.pendingBytes > 1_048_576) reasons.push('Accepted repair monitoring backlog exceeded one MiB')
  }
  if (legacy.mode !== 'off') reasons.push('Legacy incident intake is unexpectedly enabled')
  if (status.settings.enabled) {
    const checked = status.coverage?.checkedAt
    if (now - status.settings.since > 180_000 && (!Number.isFinite(checked) || now - checked > 180_000)) reasons.push('Source monitoring has not completed within three minutes')
    if (status.serviceError) reasons.push('Sidecar reports a discovery or processing failure')
  }
  // A full triage queue defers new signals by design; it is not a failure.
  if (signals >= (safety.limits?.openSignals ?? 60)) warnings.push('Open signal cap reached; new signals wait until the owner triages')
  const actions = []
  if (stop && reasons.length && status.settings.enabled) {
    const result = await call('workflowIncident.configure', { enabled: false })
    if (result?.enabled !== false) throw new Error('Sidecar stop could not be verified')
    actions.push('Disabled new sidecar intake; retained signals and accepted repairs')
  }
  if (stop && legacy.mode !== 'off') {
    const result = await call('incident.configure', { mode: 'off' })
    if (result?.mode !== 'off') throw new Error('Legacy intake stop could not be verified')
    actions.push('Disabled overlapping legacy intake')
  }
  return {
    checkedAt: new Date(now).toISOString(), bundleCommit: live.bundleCommit,
    enabled: actions.some(a => a.startsWith('Disabled new')) ? false : status.settings.enabled,
    since: status.settings.since, nativeSources: status.settings.nativeSources ?? false,
    safety: { circuitOpen: Boolean(safety.circuitOpen || safety.circuit), circuit: safety.circuit ?? null,
      requestsLastTenMinutes: safety.requests?.filter(t => t > now - 600_000).length ?? null,
      requestsLastHour: safety.requests?.filter(t => t > now - 3_600_000).length ?? null,
      errorsLastFiveMinutes: safety.errors?.filter(t => t > now - 300_000).length ?? null,
      dispatchesLastHour: safety.dispatches?.filter(t => t > now - 3_600_000).length ?? null,
      limits: safety.limits },
    coverage: status.coverage, repairWatch: status.repairWatch, serviceError: status.serviceError,
    counts: { active: active.length, unresolvedRepairs: repairs.length, openSignals: signals, retainedIncidents: incidents.length },
    incidents: incidents.map(({ id, status, conversationId }) => ({ id, status, conversationId })),
    reasons, warnings, actions,
  }
}

export async function main() {
  const root = resolve(homedir(), 'Library/Application Support/atelier/workflow-incident-watch')
  const statePath = resolve(root, 'state.json')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const request = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:8787${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`Daemon request failed: HTTP ${response.status}`)
    const value = await response.json()
    if (!value.ok) throw new Error('Daemon procedure did not succeed')
    return body ? value.result : value
  }
  let prior = null
  try { prior = JSON.parse(await readFile(statePath, 'utf8')) } catch { /* first observation */ }
  let result
  try {
    result = await inspectSidecar({ health: () => request('/health'), call: (path, input) => request('/call', { path, input }),
      stop: process.argv.includes('--stop') })
  } catch (error) {
    result = { checkedAt: new Date().toISOString(), monitorFailed: true,
      error: error instanceof Error ? error.message : 'Monitor failed', lastSuccessfulCheck: prior?.monitorFailed ? prior.lastSuccessfulCheck : prior?.checkedAt }
    process.exitCode = 1
  }
  const temp = `${statePath}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 })
  await rename(temp, statePath)
  if (result.monitorFailed || result.reasons?.length) {
    await writeFile(resolve(root, `incident-watch-${Date.now()}.json`), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 })
  }
  console.log(JSON.stringify(result))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
