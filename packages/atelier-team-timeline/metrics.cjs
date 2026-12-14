'use strict'
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { loadPoints } = require('./points.cjs')
const { loadBilling } = require('./billing.cjs')

function monthly(host, root, loaders = { points:loadPoints, billing:loadBilling }) {
  const cache = new Map()
  async function cached(source, key, read, ttl) {
    const previous = cache.get(source)
    if (previous?.key === key && previous.until > Date.now()) return previous.promise
    const item = {key, until:Infinity}
    item.promise = Promise.resolve().then(read).then(rows => {
      item.until = Date.now() + ttl
      return rows
    }).catch(() => {
      item.until = Date.now() + 30000
      return null
    })
    cache.set(source, item)
    return item.promise
  }
  return async () => {
    const { ValidationError } = host.errors
    if (!host.caller?.fromOwnView()) throw new ValidationError('只能從團隊時間軸讀取。')
    try {
      const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date())
      const raw = await readFile(join(root,'config.json'),'utf8')
      const config = JSON.parse(raw)
      const values = await readLedger(root)
      const { metrics, title, pointsProjectId } = JSON.parse(await readFile(join(root,'metrics.json'),'utf8'))
      if (!Array.isArray(metrics) || !metrics.length) throw Error()
      const env = host.projects.loadProjectEnvironment(config.atelierProjectId)
      const key = today + raw + pointsProjectId
      const sources = [
        cached('points',key,()=>loaders.points({...config,pointsProjectId},env[config.credentialName],today),10800000),
        cached('billing',key,()=>loaders.billing(env,today),86400000)
      ]
      // The initial sprint history can exceed the view RPC timeout.
      const [points,billing] = await Promise.all(sources.map(async source => {
        let timer
        try {
          return await Promise.race([source,new Promise(resolve => {timer = setTimeout(()=>resolve(undefined),2500)})])
        } finally { clearTimeout(timer) }
      }))
      return { today, title, metrics, values, points, billing }
    } catch {
      throw new ValidationError('無法讀取每月 KPI 設定。')
    }
  }
}
module.exports = { monthly }

// The private ledger is independent of both external services.
const ledger = root => join(root, 'monthly-values.json')
async function readLedger(root) {
  try { return JSON.parse(await readFile(ledger(root),'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error }
}
function recorder(host,root) {
  const { writeFile, rename } = require('node:fs/promises')
  let queue = Promise.resolve()
  return input => {
    const fail = message => new host.errors.ValidationError(message)
    if (!host.caller?.fromOwnView()) throw fail('只能從團隊時間軸記錄。')
    const save = async () => {
      const { month, changes } = input || {}
      const now = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date()).slice(0,7)
      if (typeof month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month > now ||
          !Array.isArray(changes) || !changes.length || changes.length > 16) throw fail('請檢查月份與數值。')
      const {metrics} = JSON.parse(await readFile(join(root,'metrics.json'),'utf8'))
      const values = await readLedger(root)
      const row = values[month] ??= {}
      for (const {id,previous,value} of changes) {
        const metric = metrics.find(m => m.id === id)
        if (!metric || !/^[a-z][a-z0-9_]*$/.test(id) || ['points','billing','constructor'].includes(id) ||
          (value !== null && (!Number.isFinite(value) || value < 0 || (metric.integer && !Number.isInteger(value)) ||
            (metric.unit === '%' && value > 100)))) throw fail('請檢查數值。')
        if ((row[id] ?? null) !== previous) throw fail('資料已變更，請重新讀取。')
        if (value === null) delete row[id]
        else row[id] = value
      }
      const file = ledger(root)
      await writeFile(file+'.tmp',JSON.stringify(values),{mode:0o600})
      await rename(file+'.tmp',file)
      return values
    }
    const result = queue.then(save)
    queue = result.catch(()=>{})
    return result
  }
}
module.exports.recorder = recorder
