import { describe, it, expect, vi } from 'vitest'
import { inspectSidecar } from '../scripts/workflow-incident-watch.mjs'

const now = 1_800_000_000_000
const healthy = () => ({ settings: { enabled: true, since: now - 300_000 }, incidents: [], openSignals: 0,
  safety: { circuitOpen: false, limits: { unresolved: 2, openSignals: 60 } }, coverage: { checkedAt: now } })
function fixture(status = healthy(), legacy = 'off', stop = false) {
  const call = vi.fn(async (path, input) => {
    if (path === 'workflowIncident.status') return status
    if (path === 'incident.status') return { mode: legacy }
    if (path === 'workflowIncident.configure') return { enabled: input.enabled }
    if (path === 'incident.configure') return { mode: input.mode }
    throw new Error('Unexpected mutation')
  })
  return { call, health: async () => ({ ok: true, bundleCommit: 'a'.repeat(40) }), now, stop }
}
const reads = ['workflowIncident.status', 'incident.status']
const attention = { status: 'attention' }

describe('bounded sensor health probe', () => {
  it('stays read-only and healthy with open signals, unresolved repairs at the limit and a full signal queue, even with stop', async () => {
    const signals = Array.from({ length: 12 }, (_, n) => ({ id: `s${n}`, status: 'signal' }))
    const f = fixture({ ...healthy(), openSignals: 60, incidents: [...signals, attention, attention] }, 'off', true)
    const report = await inspectSidecar(f)
    expect(report.reasons).toEqual([])
    expect(report.warnings).toHaveLength(1)
    expect(report.counts).toMatchObject({ unresolvedRepairs: 2, openSignals: 60 })
    expect(report.enabled).toBe(true)
    expect(f.call.mock.calls.map(c => c[0])).toEqual(reads)
  })

  it.each([
    ['a latched circuit', { safety: { circuitOpen: true } }, 'Sidecar safety circuit is latched'],
    ['stale source monitoring', { coverage: { checkedAt: now - 181_000 } }, 'Source monitoring has not completed within three minutes'],
    ['a service error', { serviceError: { at: now } }, 'Sidecar reports a discovery or processing failure'],
    ['more than two unresolved repairs', { incidents: [attention, attention, { status: 'queued' }] }, 'More than two unresolved repair incidents'],
    ['request overflow even if the built-in circuit failed to latch', { safety: { circuitOpen: false, requests: Array(21).fill(now), dispatches: [] } }, 'Classifier request budget exceeded'],
    ['an established legacy repair with unreadable output', { incidents: [{ status: 'running', updatedAt: now - 181_000 }],
      repairWatch: { checkedAt: now, repairs: 1, inspected: 0, pendingBytes: 0, issues: ['Runtime output unavailable'] } }, 'Accepted repair output could not be fully inspected']
  ])('flags %s read-only by default; stop only disables new intake', async (_name, patch, reason) => {
    const readOnly = fixture({ ...healthy(), ...patch })
    const report = await inspectSidecar(readOnly)
    expect(report.reasons).toContain(reason)
    expect(report.enabled).toBe(true)
    expect(readOnly.call.mock.calls.map(c => c[0])).toEqual(reads)
    const stopped = fixture({ ...healthy(), ...patch }, 'off', true)
    expect((await inspectSidecar(stopped)).enabled).toBe(false)
    expect(stopped.call.mock.calls.map(c => c[0])).toEqual([...reads, 'workflowIncident.configure'])
    expect(stopped.call).toHaveBeenCalledWith('workflowIncident.configure', { enabled: false })
  })

  it('never re-enables a stopped sidecar or treats missing health as healthy', async () => {
    const f = fixture({ ...healthy(), settings: { enabled: false, since: now - 300_000 }, coverage: null }, 'off', true)
    expect((await inspectSidecar(f)).enabled).toBe(false)
    expect(f.call.mock.calls.map(c => c[0])).toEqual(reads)
    await expect(inspectSidecar({ ...f, health: async () => ({ ok: false }) })).rejects.toThrow('health')
  })

  it('flags overlapping legacy intake and excess repair ownership; stop turns legacy intake off', async () => {
    const f = fixture({ ...healthy(), incidents: [{ status: 'running' }, { status: 'dispatching' }] }, 'active', true)
    const report = await inspectSidecar(f)
    expect(report.reasons).toHaveLength(2)
    expect(f.call).toHaveBeenCalledWith('incident.configure', { mode: 'off' })
  })
})
