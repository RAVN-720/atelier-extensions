'use strict'
const { readFile } = require('node:fs/promises')
const { join, dirname } = require('node:path')
const { id, version } = require('./extension.json')
const { discover } = require('./schedule.cjs')
const { loadTimeline } = require('./data.cjs')

function register(host) {
  const { ValidationError } = host.errors
  const path = join(host.paths.dataDir(), 'extension-data', id, 'config.json')
  let pending, cache
  async function read(config, today) {
    const token = host.projects.loadProjectEnvironment(config.atelierProjectId)[config.credentialName]
    if (!token) throw Error('Missing credential')
    const sprints = config.sprints ?? await discover(config, token, today)
    return loadTimeline({ ...config, sprints }, token)
  }
  host.hooks.handlers({
    [id + '.record']: require('./metrics.cjs').recorder(host, dirname(path)),
    [id + '.monthly']: require('./metrics.cjs').monthly(host, dirname(path)),
    [id + '.read']: async () => {
      if (!host.caller?.fromOwnView()) throw new ValidationError('只能從團隊時間軸讀取。')
      const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date())
      const raw = await readFile(path, 'utf8').catch(() => null)
      if (!raw) throw new ValidationError('團隊時間軸尚未設定 Asana 來源。')
      const key = today + raw
      if (cache?.key === key && Date.now() < cache.until) return cache.data
      if (pending?.key === key) return pending.promise
      const promise = Promise.resolve().then(() => read(JSON.parse(raw),today)).then(data => {
        if (pending?.key === key) cache = { key, data, until:Date.now()+60000 }
        return data
      }).catch(() => {
        throw new ValidationError('團隊時間軸讀取失敗，請檢查 Asana 權限與 Sprint 日期。')
      }).finally(() => { if (pending?.promise === promise) pending = undefined })
      pending = { key, promise }
      return promise
    }
  })
}
module.exports = { apiVersion:1, version, register }
