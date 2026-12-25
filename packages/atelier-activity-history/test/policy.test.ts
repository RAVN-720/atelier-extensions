import { expect, it } from 'vitest'
import { activate, context, policy } from '../dist/index.cjs'
it('owns cadence, retention and reflection content', () => {
  expect(policy(new Date(2026, 11, 10, 12).getTime())).toEqual({ captureIntervalMs: 600000, retentionBefore: '2026-12-03', recordActions: true })
  expect(context('/day/activity.jsonl', '/day/screenshots')).toContain('/day/activity.jsonl')
})
it('registers callable policy and context, with no native capture authority', () => {
  let feature: any; activate({ features: { register: (_id: string, value: unknown) => { feature = value } } })
  expect(feature.context('/manifest', '/screens')).toContain('/manifest'); expect(feature.policy).toBe(policy); expect(feature.capture).toBeUndefined()
})
