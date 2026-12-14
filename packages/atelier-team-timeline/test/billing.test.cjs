'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { loadBilling } = require('../billing.cjs')

const env = { AWS_ACCESS_KEY_ID: 'example', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_SESSION_TOKEN: 'sample' }
const cost = (Start, Amount, Estimated = false, Unit = 'USD') => ({
  TimePeriod: { Start }, Total: { UnblendedCost: { Unit, Amount } }, Estimated
})
const page = (...ResultsByTime) => Response.json({ ResultsByTime })

test('signs fixed account-wide cost reads, detects partial coverage and keeps later zeroes', async () => {
  const calls = []
  const rows = await loadBilling(env, '2026-04-07', async (url, options) => {
    assert.equal(url, 'https://ce.us-east-1.amazonaws.com/')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers['x-amz-target'], 'AWSInsightsIndexService.GetCostAndUsage')
    assert.equal(options.headers['x-amz-security-token'], 'sample')
    assert.match(options.headers.authorization, /^AWS4-HMAC-SHA256 Credential=example\/\d{8}\/us-east-1\/ce\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target, Signature=[a-f0-9]{64}$/)
    const query = JSON.parse(options.body)
    calls.push(query)
    if (query.Granularity === 'DAILY') return page(cost('2026-02-01', '0'), cost('2026-02-02', '4.254'))
    return page(cost('2026-01-01', '0', true), cost('2026-02-01', '4.254'), cost('2026-03-01', '0'), cost('2026-04-01', '2', true))
  })
  assert.deepEqual(calls, [
    { TimePeriod: { Start: '2026-01-01', End: '2026-04-08' }, Granularity: 'MONTHLY', Metrics: ['UnblendedCost'] },
    { TimePeriod: { Start: '2026-02-01', End: '2026-03-01' }, Granularity: 'DAILY', Metrics: ['UnblendedCost'] }
  ])
  assert.deepEqual(rows, [
    { month: '2026-02', value: 4.25, estimated: false, partial: true },
    { month: '2026-03', value: 0, estimated: false, partial: false },
    { month: '2026-04', value: 2, estimated: true, partial: true }
  ])
})

test('rolls the monthly window and never reports missing history as zero spend', async () => {
  const empty = await loadBilling(env, '2027-03-31', async (_, options) => {
    assert.deepEqual(JSON.parse(options.body).TimePeriod, { Start: '2026-04-01', End: '2027-04-01' })
    return page(cost('2026-04-01', '0'))
  })
  assert.deepEqual(empty, [])
  const complete = await loadBilling(env, '2027-03-31', async () => page(cost('2026-04-01', '42')))
  assert.equal(complete[0].partial, false)
})

test('rejects missing credentials, malformed amounts, unexpected units and service failures', async () => {
  const today = '2026-02-01'
  await assert.rejects(loadBilling({}, today), /Missing billing credentials/)
  await assert.rejects(loadBilling(env, today, async () => page(cost(today, ''))), /Invalid cost data/)
  await assert.rejects(loadBilling(env, today, async () => page(cost(today, '2', false, 'EUR'))), /Invalid cost data/)
  await assert.rejects(loadBilling(env, today, async () => new Response('private', { status: 403 })), { message: 'Cost Explorer HTTP 403' })
})
