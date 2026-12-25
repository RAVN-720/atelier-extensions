import { it, expect } from 'vitest'
import type { RunTranscriptMessage } from '@atelier-shared/contracts/transcripts'
import { transcriptRows } from '../src/environment-observer'
import { assessIncidentEvidence } from '../src/environment-incident-decision'
import { replayContext, incidentStormCases } from './fixtures/incident-storm'

it('streams deep transcripts in parent-first order without a recursive stack or a flat copy', () => {
  const row = (id: string, children?: RunTranscriptMessage[]): RunTranscriptMessage => ({ id, text: '', kind: 'agent', children })
  let child = row('leaf')
  for (let i = 0; i < 20_000; i++) child = row(String(i), [child])
  const stream = transcriptRows([child, row('sibling')])
  for (let i = 19_999; i >= 0; i--) if (stream.next().value?.id !== String(i)) throw new Error('Unexpected transcript order')
  expect(Array.from(stream, item => item.id)).toEqual(['leaf', 'sibling'])
})

it('keeps the same scope, priority and freshness at the Wasm boundary', () => {
  const now = 1_000_000
  const ctx = { ...replayContext(incidentStormCases[0], now), command: 'node build', exitCode: 1 }
  const check = (message: string, override = {}) => assessIncidentEvidence(message, { ...ctx, ...override }, now)
  expect(check('ENOSPC', { observedAt: now - 900_000 })).toMatchObject({ problem: { type: 'disk_space', resource: ctx.cwd } })
  expect(check('ENOSPC', { observedAt: now - 900_001 })).toMatchObject({ reason: 'stale_evidence' })
  expect(check('429 Too Many Requests', { runtime: null })).toMatchObject({ reason: 'unknown_provider' })
  expect(check('Cannot find module "missing"', { command: 'cd project' })).toMatchObject({ reason: 'unknown_dependency_scope' })
  expect(check('EACCES', { cwd: null })).toMatchObject({ reason: 'unknown_permission_scope' })
  expect(check('ECONNREFUSED')).toMatchObject({ reason: 'service_scope_requires_verification' })
  expect(check('AssertionError ENOSPC')).toMatchObject({ reason: 'mixed_test_failure_requires_probe' })
  expect(check('RESOURCE BLOCKED: memory pressure ENOSPC')).toMatchObject({ problem: { type: 'memory_pressure' } })
})
