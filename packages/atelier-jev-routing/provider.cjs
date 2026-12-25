'use strict'

const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const { timeoutMs, acceptsCount, acceptsAnswer } = require('./routing.cjs')
const model = 'jev-latest'

/** The daemon's auto-routing switch is independent of credential availability. */
function isEnabled({ dataRoot, env }) {
  if (env.ATELIER_JEV_ROUTING !== undefined) return env.ATELIER_JEV_ROUTING === '1'
  try {
    const path = join(dataRoot, 'jev-provider.json')
    return existsSync(path) && JSON.parse(readFileSync(path, 'utf8')).enabled === true
  } catch { return false }
}

/** The shared file and environment are read at the point of use. */
function credential({ dataRoot, env }) {
  const environmentKey = env.TYPESAFE_API_KEY || env.JEV_API_KEY
  if (environmentKey?.trim()) return environmentKey.trim()
  const path = join(dataRoot, 'jev-provider.json')
  let key
  try { if (existsSync(path)) key = JSON.parse(readFileSync(path, 'utf8')).apiKey }
  catch { throw new Error('Jev 設定檔格式不正確') }
  if (typeof key !== 'string' || !key.trim()) throw new Error('Jev 尚未設定 TYPESAFE_API_KEY 或 jev-provider.json 的 apiKey')
  return key.trim()
}

class JevResponseError extends Error {}

async function decide(input, dependencies, context) {
  const key = dependencies.key ?? credential(context)
  for (const question of Object.values(input.questions)) {
    if (!acceptsCount(Object.keys(question.criteria).length)) throw new Error('Jev 候選項目超過 255 個')
  }
  try {
    const response = await (dependencies.request ?? fetch)('https://api.typesafe.ai/v1/systemone', {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, ...input })
    })
    if (!response.ok) {
      const errorType = await response.json().then(body => body?.detail?.error_type, () => undefined)
      const reason = typeof errorType === 'string' && /^[a-z_]{1,64}$/.test(errorType) ? ` ${errorType}` : ''
      throw new JevResponseError(`Jev API 回應失敗（${response.status}${reason}）`)
    }
    const result = await response.json(), choices = {}
    for (const [id, question] of Object.entries(input.questions)) {
      const answer = result?.answers?.[id]
      const text = typeof answer?.choice === 'string'
      if (!acceptsAnswer(answer?.type === 'choice', text, text && Object.hasOwn(question.criteria, answer.choice))) {
        throw new JevResponseError('Jev 回傳無效的路由選項')
      }
      choices[id] = answer.choice
    }
    return choices
  } catch (error) {
    if (error instanceof JevResponseError) throw error
    // Errors from fetch and decoding can contain headers, credentials or response bodies.
    throw new Error('Jev 連線失敗或逾時，請重試')
  }
}

module.exports = Object.freeze({ isEnabled, credential, decide })
