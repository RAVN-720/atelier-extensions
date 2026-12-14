'use strict'

const { createHash, createHmac } = require('node:crypto')
const hash = text => createHash('sha256').update(text).digest('hex')
const mac = (key, text) => createHmac('sha256', key).update(text).digest()
const iso = date => date.toISOString().slice(0, 10)

// Sign only the Cost Explorer read operation, at a fixed endpoint. Credentials
// and service error bodies never leave the host.
async function costs(env, network, Start, End, Granularity) {
  const body = JSON.stringify({ TimePeriod: { Start, End }, Granularity, Metrics: ['UnblendedCost'] })
  const stamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '')
  const date = stamp.slice(0, 8)
  const scope = date + '/us-east-1/ce/aws4_request'
  const headers = {
    'content-type': 'application/x-amz-json-1.1',
    host: 'ce.us-east-1.amazonaws.com',
    'x-amz-date': stamp,
    ...(env.AWS_SESSION_TOKEN ? { 'x-amz-security-token': env.AWS_SESSION_TOKEN } : {}),
    'x-amz-target': 'AWSInsightsIndexService.GetCostAndUsage'
  }
  const fields = Object.keys(headers).sort()
  const signed = fields.join(';')
  const canonical = ['POST', '/', '', fields.map(k => k + ':' + headers[k] + '\n').join(''), signed, hash(body)].join('\n')
  const key = scope.split('/').reduce(mac, 'AWS4' + env.AWS_SECRET_ACCESS_KEY)
  const signature = mac(key, ['AWS4-HMAC-SHA256', stamp, scope, hash(canonical)].join('\n')).toString('hex')
  headers.authorization = 'AWS4-HMAC-SHA256 Credential=' + env.AWS_ACCESS_KEY_ID + '/' + scope + ', SignedHeaders=' + signed + ', Signature=' + signature
  const response = await network('https://' + headers.host + '/', {
    method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error('Cost Explorer HTTP ' + response.status)
  const data = await response.json()
  // Ungrouped totals are bounded to twelve monthly or thirty-one daily rows.
  if (!Array.isArray(data.ResultsByTime) || data.NextPageToken) throw new Error('Incomplete cost data')
  return data.ResultsByTime.map(row => {
    const total = row.Total?.UnblendedCost
    const start = row.TimePeriod?.Start
    if (!start || start < Start || start >= End || total?.Unit !== 'USD' ||
        typeof total.Amount !== 'string' || !total.Amount.trim() || !Number.isFinite(Number(total.Amount))) {
      throw new Error('Invalid cost data')
    }
    return { start, amount: Number(total.Amount), estimated: row.Estimated === true }
  })
}

async function loadBilling(env, today, network = fetch) {
  if (!env?.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new Error('Missing billing credentials')
  const now = new Date(today + 'T00:00:00Z')
  if (!Number.isFinite(+now) || iso(now) !== today || today < '2026-01-01') throw new Error('Invalid billing date')
  const start = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)))
  const end = iso(new Date(+now + 86400000))
  const months = await costs(env, network, start < '2026-01-01' ? '2026-01-01' : start, end, 'MONTHLY')
  const first = months.findIndex(row => row.amount !== 0)
  if (first === -1) return []
  // A billing account can start mid-month even when AWS marks it final.
  const firstDay = months[first].start
  const daily = await costs(env, network, firstDay, months[first + 1]?.start ?? end, 'DAILY')
  const partialStart = daily.find(row => row.amount !== 0)?.start !== firstDay
  return months.slice(first).map(({ start, amount, estimated }, index) => ({
    month: start.slice(0, 7), value: Number(amount.toFixed(2)), estimated,
    partial: (index === 0 && partialStart) || start.slice(0, 7) === today.slice(0, 7)
  }))
}

module.exports = { loadBilling }
