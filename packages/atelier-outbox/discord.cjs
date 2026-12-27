'use strict'

const targetPattern = /^https:\/\/discord\.com\/channels\/([1-9]\d{16,19})\/([1-9]\d{16,19})(?:\/([1-9]\d{16,19}))?$/
const hookPattern = /^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/([1-9]\d{16,19})\/[\w.-]{20,256}$/
const botPattern = /^[\w-]{16,64}\.[\w-]{4,16}\.[\w-]{16,128}$/
const api = 'https://discord.com/api/v10'
const hookService = 'Discord Webhook'
const botService = 'Discord Bot'

function check(ok, message = '無法核對 Discord 訊息及發送位置。') {
  if (!ok) throw new Error(message)
}

function discordDraft({ target, body, mentions }) {
  const match = targetPattern.exec(target)
  check(match && !mentions?.length && body.length <= 2000 && !/\/webhooks\/\d+\//i.test(body),
    '請使用 Discord 頻道或訊息連結，內容限 2000 字元，不能包含 Webhook 金鑰。')
  const [,guild,channel,parent] = match
  return { target, body, guild, channel, parent, service: parent ? botService : hookService }
}

function checkCredential(service, value) {
  if (service === hookService) check(hookPattern.test(value), '請選擇 Discord Webhook 網址。')
  if (service === botService) check(botPattern.test(value), '請選擇 Discord Bot 權杖。')
}

async function deliverDiscord(draft, { approved, beforeWrite, checkpoint, readOnly, receipt, fetch }) {
  const { guild, channel, parent, service, body } = draft
  const { token } = await approved()
  checkCredential(service, token)
  const url = 'https://discord.com/channels/' + guild + '/' + channel + '/'
  const room = api + '/channels/' + channel
  const messages = room + '/messages'
  const hook = !parent && hookPattern.exec(token)[1]
  const base = parent ? messages : token + '/messages'
  function reference(id) {
    check(typeof id === 'string' && /^[1-9]\d{16,19}$/.test(id))
    return { id, url: url + id }
  }
  async function request(path, payload) {
    try {
      const response = await fetch(path, {
        method: payload ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type':'application/json', ...(parent ? { Authorization:'Bot ' + token } : {}) },
        body: payload ? JSON.stringify(payload) : undefined
      })
      if (response.ok) return await response.json()
    } catch { /* Fetch errors may contain the full webhook. */ }
    throw new Error('無法確認 Discord 回應，請先檢查原頻道。')
  }
  let author
  if (parent) {
    const user = await request(api + '/users/@me')
    check(user?.bot === true && /^[1-9]\d{16,19}$/.test(user.id))
    author = user.id
    const destination = await request(room)
    check(destination?.id === channel && destination.guild_id === guild)
  } else {
    const destination = await request(token)
    check(destination?.type === 1 && destination.id === hook &&
      destination.guild_id === guild && destination.channel_id === channel)
  }
  let sent
  if (readOnly) {
    sent = reference(receipt?.id)
    check(sent.url === receipt.url)
  } else {
    const payload = { content:body, allowed_mentions:{ parse:[], replied_user:false }, flags:4 }
    if (parent) {
      const original = await request(messages + '/' + parent)
      check(original?.id === parent && original.channel_id === channel && !original.author?.bot && !original.webhook_id)
      payload.message_reference = { guild_id:guild, channel_id:channel, message_id:parent, fail_if_not_exists:true }
    }
    check((await approved()).token === token, '原核准的服務連線已變更。')
    beforeWrite?.()
    const result = await request(parent ? messages : token + '?wait=true', payload)
    check(result?.channel_id === channel)
    sent = reference(result.id)
    checkpoint?.({ ...sent })
  }
  const read = await request(base + '/' + sent.id)
  check(read?.id === sent.id && read.channel_id === channel && read.content === body)
  check(parent ? read.author?.id === author && read.message_reference?.message_id === parent &&
    read.message_reference.channel_id === channel : read.webhook_id === hook)
  await approved()
  return { receipt:sent.url }
}
module.exports = { discordDraft, checkCredential, deliverDiscord, hookService, botService }
