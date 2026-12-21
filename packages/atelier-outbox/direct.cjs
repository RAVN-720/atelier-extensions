'use strict'

const { createHash, randomUUID } = require('node:crypto')

function check(condition, message = '請確認服務、目標網址及文字內容。') {
  if (!condition) throw new Error(message)
}

function key(projectId, service) {
  check(typeof projectId === 'string' && projectId.trim() && projectId.length <= 500)
  check(service === 'GitHub' || service === 'Asana')
  return service.toLowerCase() + '.' + createHash('sha256').update(projectId).digest('hex')
}

function validate({ service, body, target, attachments }) {
  check(typeof body === 'string' && body.trim() && body.length <= 32000 && !body.includes('\0'))
  check(typeof target === 'string' && target.length <= 4000 && !/[\s\\\x00-\x1f\x7f]/.test(target))
  check(!attachments || (Array.isArray(attachments) && !attachments.length))
  if (service === 'GitHub') {
    const parts = /^https:\/\/github\.com\/[a-zA-Z0-9-]+\/([a-zA-Z0-9_.-]+)\/pull\/[1-9]\d*\/?(?:#discussion_r[1-9]\d*)?$/.exec(target)
    check(parts && parts[1] !== '.' && parts[1] !== '..')
    return { target, body, action: parts[0].includes('#') ? 'github.reply' : 'github.comment' }
  }
  check(service === 'Asana' && /^https:\/\/app\.asana\.com\/(?:0\/\d+|1\/\d+\/(?:project\/\d+\/)?task)\/[1-9]\d*(?:\/f)?\/?(?:\?[^#\s]*)?$/.test(target))
  const escaped = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return { target, body: '<body>' + escaped + '</body>', action: 'asana.comment' }
}

function createDirect({ github, asana, secrets, fetch = globalThis.fetch }) {
  async function connect({ projectId, service, token }) {
    const name = key(projectId,service)
    check(typeof token === 'string' && /^[!-~]{0,8192}$/.test(token), '請確認憑證內容。')
    if (token) await secrets.write(name, { token, id: randomUUID() })
    else await secrets.remove(name)
    return { connected: Boolean(token) }
  }

  async function connections(items) {
    const projects = new Map(items.map(item => [item.projectId, item.project]))
    const result = []
    for (const [id, name] of projects) {
      const connected = async service => Boolean((await secrets.read(key(id, service)))?.token)
      result.push({ id, name, github: await connected('GitHub'), asana: await connected('Asana') })
    }
    return { projects: result }
  }

  // Freeze the credential generation, never the secret, in the approval.
  async function bind(items) {
    const refs = []
    const accounts = new Map()
    for (const item of items) {
      const {id, revision} = item
      if (item.mode !== 'direct') {
        refs.push({id, revision})
        continue
      }
      validate(item)
      const name = key(item.projectId, item.service)
      if (!accounts.has(name)) accounts.set(name, await secrets.read(name))
      const account = accounts.get(name)
      check(account?.id && account.token, '請先連接此專案的服務帳號。')
      refs.push({id, revision, connectionId: account.id})
    }
    return refs
  }

  async function dispatch(item) {
    const draft = validate(item)
    const name = key(item.projectId, item.service)
    const account = await secrets.read(name)
    check(item.connectionId && account?.id === item.connectionId && account.token, '原核准的服務連線已變更。')
    const isGitHub = item.service === 'GitHub'
    const api = isGitHub ? 'https://api.github.com' : 'https://app.asana.com/api/1.0'
    let wrote = false
    async function request(path, method = 'GET', body) {
      check(typeof path === 'string' && /^\/[a-zA-Z0-9]/.test(path) && !/[\\\s#]/.test(path))
      const url = new URL(api + path)
      check(url.href === api + path && ['GET','POST'].includes(method))
      if (method === 'POST') {
        check(!wrote)
        check((await secrets.read(name))?.id === item.connectionId, '原核准的服務連線已變更。')
        wrote = true
      }
      const result = await fetch(url.href, {
        method, redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify(body) : undefined
      })
      check(result.ok, '無法確認服務回應。')
      return result.json()
    }
    const execute = isGitHub ? github : asana
    const sent = await execute({ draft, request, mode:'send' })
    check(wrote && sent?.id)
    const read = await execute({ draft, request, mode:'read', externalId:sent.id })
    check(read?.match === true && read.id === sent.id && read.url === sent.url && read.url, '訊息核對失敗。')
    return { receipt:read.url }
  }

  const account = (projectId, service) => secrets.read(key(projectId, service))
  return {validate, dispatch, connect, connections, bind, account}
}
module.exports = {createDirect}
