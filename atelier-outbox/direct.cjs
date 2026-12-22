'use strict'

const { createHash } = require('node:crypto')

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
    const parts = /^https:\/\/github\.com\/[a-zA-Z0-9_-]+\/([a-zA-Z0-9_.-]+)\/pull\/[1-9]\d*\/?(?:#discussion_r[1-9]\d*)?$/.exec(target)
    check(parts && parts[1] !== '.' && parts[1] !== '..')
    return { target, body, action: parts[0].includes('#') ? 'github.reply' : 'github.comment' }
  }
  check(service === 'Asana' && /^https:\/\/app\.asana\.com\/(?:0\/\d+|1\/\d+\/(?:project\/\d+\/)?task)\/[1-9]\d*(?:\/f)?\/?(?:\?[^#\s]*)?$/.test(target))
  const escaped = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return { target, body: '<body>' + escaped + '</body>', action: 'asana.comment' }
}

const RECEIVER = 'atelier-github-pr'
/** The account's item is gone or no longer works. */
const GONE = ['credential_not_granted', 'credential_not_found', 'oauth_not_connected', 'account_missing']
const refuse = message => Object.assign(new Error(message), { code: 'account_missing' })

function createDirect({ github, asana, accounts, fetch = globalThis.fetch }) {
  /** The GitHub user a token belongs to: the numeric id, which a rename keeps. */
  async function identify(token) {
    const response = await fetch('https://api.github.com/user', {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
    })
    if (response.status === 401) throw refuse('這個專案的 GitHub 權杖已失效，請在「直接送出設定」更換。')
    check(response.ok, '無法確認 GitHub 帳號，請稍後再試。')
    const user = await response.json()
    check(Number.isSafeInteger(user?.id) && user.id > 0, '無法確認 GitHub 帳號，請稍後再試。')
    return String(user.id)
  }
  /** A connection's token that GitHub accepts and its user. `get(rejected)` gives the newest; a refused one is replaced once. */
  async function accepted(get) {
    const token = await get()
    try {
      return { token, userId: await identify(token) }
    } catch (error) {
      if (error.code !== 'account_missing') throw error
      const next = await get(token)
      return { token: next, userId: await identify(next) }
    }
  }
  /** What an item can send with: a connection made through Atelier, or a token in the vault. */
  async function open(credential) {
    const link = accounts.link(credential)
    if (!link) {
      const token = await accounts.value(credential)
      check(/^[!-~]{1,8192}$/.test(token), '這個保管庫項目不是有效的權杖。')
      return { token }
    }
    check(link.provider === 'github', '這個連線不能用來送出到 GitHub。')
    return { oauth: link.provider, ...await accepted(rejected => accounts.accessToken(credential, rejected)) }
  }

  async function connect({ projectId, service, credential }) {
    const name = key(projectId, service)
    if (credential === null) return accounts.remove(name)
    check(service === 'GitHub' || !accounts.link(credential), '請選擇保管庫裡的權杖。')
    const { token, ...identity } = await open(credential)
    accounts.write(name, { projectId, service, credential, ...identity })
  }

  /**
   * A reply to a comment the GitHub package received goes out as the account that received it. Without an account for
   * the project, the item that package shared connects itself when it is that account.
   */
  async function receive(projectId, proof) {
    const receiver = proof?.packageId === RECEIVER && /^github:([1-9]\d*):/.exec(proof.key)?.[1]
    if (!receiver) return
    const name = key(projectId, 'GitHub')
    const account = await accounts.known(name)
    if (account) {
      let user = null
      try {
        const current = await accounts.read(name)
        user = current?.oauth ? current.userId : current && await identify(current.token)
      } catch (error) {
        // The item is gone; the shared one may stand in only for the same user.
        if (!GONE.includes(error?.code)) throw error
        if (account.userId !== receiver) throw refuse(error.message)
      }
      if (user === receiver) return
      if (user) throw refuse('這個專案連接的 GitHub 帳號不是收到留言的帳號，請在「直接送出設定」更換。')
    }
    for (const item of accounts.shared(RECEIVER)) {
      const found = await open(item.id).catch(() => null)
      if (!found || (found.userId ?? await identify(found.token).catch(() => null)) !== receiver) continue
      const { token, ...identity } = found
      return accounts.write(name, { projectId, service: 'GitHub', credential: item.id, ...identity })
    }
    throw refuse('找不到收到這則留言的 GitHub 帳號，請在「直接送出設定」連接。')
  }

  const known = (projectId, service) => accounts.known(key(projectId, service))

  // Freeze the account's id in the approval: it stands for the connection, the vault item and its value.
  async function bind(items) {
    const refs = []
    const seen = new Map()
    for (const item of items) {
      const {id, revision} = item
      if (item.mode !== 'direct') {
        refs.push({id, revision})
        continue
      }
      validate(item)
      const name = key(item.projectId, item.service)
      if (!seen.has(name)) seen.set(name, await accounts.read(name))
      const account = seen.get(name)
      check(account?.id && account.token, '請先連接此專案的服務帳號。')
      refs.push({id, revision, connectionId: account.id})
    }
    return refs
  }

  async function dispatch(item) {
    const draft = validate(item)
    const name = key(item.projectId, item.service)
    /** The approved account with its current token, or a refusal. */
    async function approved(rejected) {
      const account = await accounts.read(name, rejected)
      check(item.connectionId && account?.id === item.connectionId && account.token, '原核准的服務連線已變更。')
      return account
    }
    const account = await approved()
    const isGitHub = item.service === 'GitHub'
    const api = isGitHub ? 'https://api.github.com' : 'https://app.asana.com/api/1.0'
    let wrote = false
    async function request(path, method = 'GET', body, rejected) {
      check(typeof path === 'string' && /^\/[a-zA-Z0-9]/.test(path) && !/[\\\s#]/.test(path))
      const url = new URL(api + path)
      check(url.href === api + path && ['GET','POST'].includes(method))
      // A connection's token may rotate at any time and voids the previous one, so every request takes the newest.
      let { token } = account.oauth ? await approved(rejected) : account
      if (method === 'POST') {
        check(!wrote)
        for (let turn = 0; account.oauth; turn++) {
          const current = turn < 3 && await accepted(async refused => refused ? (await approved(refused)).token : token)
          check(current && current.userId === account.userId, '原核准的服務連線已變更。')
          token = (await approved()).token
          if (token === current.token) break
        }
        if (!account.oauth) await approved()
        wrote = true
      }
      const result = await fetch(url.href, {
        method, redirect: 'manual', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify(body) : undefined
      })
      // GitHub does nothing for a token it refuses, so asking again with the new one is safe for a write too.
      if (result.status === 401 && account.oauth && !rejected) {
        if (method === 'POST') wrote = false
        return request(path, method, body, token)
      }
      // GitHub answers a renamed or transferred repository with a redirect. The person approved this address, so the
      // message and its token go nowhere else. After the write a redirect says nothing about what was sent.
      if (isGitHub && (method === 'POST' || !wrote) && result.status >= 300 && result.status < 400)
        throw Object.assign(new Error('這個儲存庫已改名或移轉，訊息沒有送出。請到 GitHub 上的原 PR 直接回覆。'), { code: 'target_moved' })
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

  return {validate, dispatch, connect, known, bind, receive}
}
module.exports = {createDirect}
