'use strict'

const { createHash } = require('node:crypto')
const review = /[?？]|\b(?:credentials?|pass(?:word|code)s?|otp|secrets?|tokens?|keys?|sensitive|private data|confidential|personal data|medical|diagnos\w*|health|hospital|illness|sick|leave|pto|time off|hr|security|financ\w*|payroll|bank|salary|payments?|refunds?|contracts?|legal|approv\w*|permissions?|decisions?|commit\w*|promise\w*|deadlines?|deploy\w*|releases?|incidents?|urgent|uncertain|ambiguous|unsure|attachments?)\b|密碼|金鑰|敏感|機密|隱私|個資|醫療|病歷|診斷|健康|生病|住院|請假|休假|病假|特休|人事|人資|資安|財務|薪資|薪水|付款|轉帳|匯款|退款|合約|法律|核准|批准|授權|權限|決定|決策|承諾|期限|上線|部署|緊急|不確定|附件/iu
const sha = s => createHash('sha256').update(s).digest('hex')
const timestamp = value => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value)
const dmKey = key => typeof key === 'string' && /^slack-(?:dm|review)-[a-f0-9]{64}$/.test(key)
function check(value, message = '無法核對原始 Slack 私訊與帳號。') {
  if (!value) throw new Error(message)
}
function parseDM(target) {
  if (typeof target !== 'string') return
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.slack\.com)\/archives\/(D[A-Z0-9]{1,32})\/p([1-9]\d{15})(?:\?thread_ts=([1-9]\d{9}\.\d{6})(?:&cid=\2)?)?$/.exec(target)
  if (!match || match[0] !== target || match[1] === 'app.slack.com') return
  const [,workspace,channel,stamp,thread] = match
  const ts = stamp.slice(0,10) + '.' + stamp.slice(10)
  if (thread && thread > ts) return
  return {workspace, channel, stamp, ts, root:thread || ts}
}
function isDM(draft, proof) {
  if (dmKey(proof?.key) || parseDM(proof?.target) || parseDM(draft.target)) return true
  // Only explicit Slack channels may use the generic agent handoff.
  return /slack/i.test(draft.service) &&
    !/^https:\/\/[a-z0-9-]+\.slack\.com\/(?:archives\/[CG][A-Z0-9]+\/p\d+|client\/T[A-Z0-9]+\/[CG][A-Z0-9]+)(?:\?[^#\s]*)?$/.test(draft.target)
}
function verified(draft, proof, key) {
  const source = parseDM(draft.target)
  if (!source || draft.service !== 'Slack' || proof?.packageId !== 'atelier-slack-triage' ||
      !dmKey(key) || proof.key !== key || draft.target !== proof.target) return
  return source
}
function binding(account, proof) {
  const dm = verified({service:'Slack',target:proof?.target}, proof, proof?.key)
  if (!dm || !account || account.workspace !== dm.workspace) return
  const digest = sha([account.teamId,account.userId,dm.channel,dm.ts].join(':'))
  if (proof.key.endsWith('-' + digest)) return dm
}
const secretName = (projectId,workspace) => 'slack.' + sha(JSON.stringify([projectId, workspace]))

function createSlackDM({accounts,fetch = globalThis.fetch}) {
  async function request(token, method, params) {
    const writing = method === 'chat.postMessage'
    const response = await fetch('https://slack.com/api/' + method, {
      method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{ Authorization:'Bearer ' + token,
        'Content-Type':writing ? 'application/json; charset=utf-8' : 'application/x-www-form-urlencoded' },
      body:writing ? JSON.stringify(params) : new URLSearchParams(params).toString()
    })
    check(response.ok)
    if (method === 'auth.test') {
      const scopes = response.headers.get('x-oauth-scopes')?.split(/,\s*/) || []
      check(scopes.includes('im:history') && scopes.includes('chat:write'), '私訊需授權 im:history 和 chat:write。')
    }
    const data = await response.json()
    check(data.ok === true)
    return data
  }
  async function identify(token, workspace) {
    check(typeof token === 'string' && /^[!-~]{1,8192}$/.test(token))
    const who = await request(token,'auth.test',{})
    check(!who.bot_id && /^T[A-Z0-9]+$/.test(who.team_id) && /^[UW][A-Z0-9]+$/.test(who.user_id) &&
      [`https://${workspace}`,`https://${workspace}/`].includes(who.url), '請使用原 Slack 工作區的使用者帳號。')
    return {workspace,teamId:who.team_id,userId:who.user_id}
  }
  const read = (projectId,workspace) => accounts.read(secretName(projectId,workspace))
  const known = (projectId,workspace) => accounts.known(secretName(projectId,workspace))
  async function connect({projectId,workspace,credential}, proofs) {
    const name = secretName(projectId,workspace)
    if (credential === null) return accounts.remove(name)
    const who = await identify(await accounts.value(credential),workspace)
    check(proofs.some(proof => binding(who,proof)), '請使用收到原私訊的 Slack 帳號。')
    const old = await known(projectId,workspace)
    check(!old || (old.teamId === who.teamId && old.userId === who.userId), '請先中斷另一個 Slack 帳號的連線。')
    accounts.write(name,{...who,projectId,service:'Slack',credential})
  }
  async function bind(projectId,proof) {
    const dm = parseDM(proof?.target)
    if (!dm) return null
    const a = await read(projectId,dm.workspace)
    return a?.token && a.projectId === projectId && binding(a,proof) ? a.id : null
  }
  /**
   * Without a bound account, connect the Slack item that the package which read the DM shared with the outbox,
   * when its user is the DM's recipient. An account the person connected for another user stays.
   */
  async function adopt(projectId,proof) {
    const dm = verified({service:'Slack',target:proof?.target},proof,proof?.key)
    if (!dm) return null
    let refused = null
    for (const item of accounts.shared(proof.packageId)) {
      let who
      try { who = await identify(await accounts.value(item.id),dm.workspace) }
      catch (error) { if (/chat:write/.test(error?.message || '')) refused = item.sharedBy.name; continue }
      if (!binding(who,proof)) continue
      const old = await known(projectId,dm.workspace)
      if (old && (old.teamId !== who.teamId || old.userId !== who.userId)) return null
      accounts.write(secretName(projectId,dm.workspace),{...who,projectId,service:'Slack',credential:item.id})
      return bind(projectId,proof)
    }
    // The shared item may be the recipient's but unable to send; say so rather than ask for another account.
    if (refused) throw new Error('無法用「' + refused + '」的 Slack 帳號送出：缺少 chat:write 權限。')
    return null
  }
  async function delivery(item) {
    const {projectId,workspace,connectionId,origin,body,attachments} = item
    check(connectionId && workspace && !attachments.length && body.trim() && body.length <= 32000)
    const proof = origin.intakeProposal
    check(verified(item,proof,proof?.key) && origin.projectId === projectId)
    const account = await read(projectId,workspace)
    check(account?.id === connectionId && account.projectId === projectId && account.workspace === workspace)
    const {token} = account
    const who = await identify(token,workspace)
    check(who.teamId === account.teamId && who.userId === account.userId)
    const dm = binding(who,proof)
    check(dm && (!proof.recipient || proof.recipient === who.teamId + ':' + who.userId))
    const {channel, ts, root} = dm
    function checkHints(value) {
      for (const field of ['team','team_id','user_team','source_team'])
        if (Object.hasOwn(value,field)) check(value[field] === who.teamId)
      for (const field of ['channel','channel_id'])
        if (Object.hasOwn(value,field)) check(value[field] === channel)
    }
    const messages = async (thread, oldest, latest) => {
      const data = await request(token,thread ? 'conversations.replies' : 'conversations.history',
        {channel,oldest,inclusive:'true',limit:'15',...(thread ? {ts:root} : {}),...(latest ? {latest} : {})})
      checkHints(data)
      check(!data.has_more && !data.response_metadata?.next_cursor && Array.isArray(data.messages))
      data.messages.forEach(checkHints)
      check(data.messages.every(m => timestamp(m.ts) && (!thread || m.ts === root || m.thread_ts === root)))
      return data.messages
    }
    async function checkAccount() {
      const latest = await read(projectId,workspace)
      check(latest?.id === connectionId && latest.token === token && latest.projectId === projectId &&
        latest.workspace === workspace && latest.teamId === who.teamId && latest.userId === who.userId)
    }
    const text = body.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    async function receipt(id) {
      check(timestamp(id) && id > ts)
      // A later message cannot invalidate a receipt. Request only the acknowledged timestamp.
      const matches = (await messages(root !== ts,id,id)).filter(m=>m.ts === id)
      check(matches.length === 1 && matches[0].user === who.userId && matches[0].text === text &&
        !matches[0].edited && (matches[0].thread_ts || id) === (root === ts ? id : root))
      await checkAccount()
      return {receipt:'https://' + workspace + '/archives/' + channel + '/p' + id.replace('.','') +
        (root === ts ? '' : '?thread_ts=' + root + '&cid=' + channel)}
    }
    return {proof,who,token,channel,ts,root,text,messages,checkHints,checkAccount,receipt}
  }
  async function verifyReceipt(item,{id}) {
    const {receipt} = await delivery(item)
    return receipt(id)
  }
  async function dispatch(item, beforeWrite, checkpoint) {
    const {proof,who,token,channel,ts,root,text,messages,checkHints,checkAccount,receipt} = await delivery(item)
    const thread = await messages(true,ts)
    const history = await messages(false,ts)
    const context = [...thread,...history]
    check(context.every(m => m.ts <= ts && (!m.latest_reply || (timestamp(m.latest_reply) && m.latest_reply <= ts))))
    const originals = thread.filter(m => m.ts === ts)
    check(originals.length === 1)
    const source = originals[0]
    check(source.type === 'message' && /^[UW][A-Z0-9]+$/.test(source.user) && source.user !== who.userId &&
      source.user !== 'USLACKBOT' && !source.bot_id && !source.app_id && !source.bot_profile &&
      (!source.subtype || source.subtype === 'file_share') && (source.thread_ts || ts) === root && !source.edited)
    if (root === ts) {
      check(history.length === 1 && history[0].user === source.user && history[0].text === source.text &&
        !history[0].edited && !history[0].reply_count)
    }
    if (item.automatic) {
      check(proof.key.startsWith('slack-dm-') && item.risk === 'low' && item.eligible)
      // Read adjacent messages too, so the last line of a burst cannot
      // qualify separately from a question, attachment or sensitive request.
      const from = (Number(ts)-120).toFixed(6)
      const burst = await messages(false,from)
      if (root !== ts) burst.push(...await messages(true,from))
      check(burst.every(m=>m.ts<=ts && (!m.latest_reply || (timestamp(m.latest_reply) && m.latest_reply<=ts))))
      check([...context,...burst].every(m => !m.edited && !m.files?.length && !m.attachments?.length &&
        typeof m.text === 'string' && m.text.trim() && !/[<>]|https?:\/\/|不舒服|就醫|發燒|頭暈|假單|生理假|簽核|保密/iu.test(m.text) &&
        !review.test(m.text.normalize('NFKC'))))
    }
    await checkAccount()
    // No await between the durable one-shot claim and the only external write.
    beforeWrite()
    const post = await request(token,'chat.postMessage',{channel,text,mrkdwn:false,parse:'none',
      unfurl_links:false,unfurl_media:false,...(root === ts ? {} : {thread_ts:root})})
    checkHints(post)
    check(post.channel === channel && timestamp(post.ts) && post.ts > ts)
    if (post.message) {
      checkHints(post.message)
      check((!post.message.user || post.message.user === who.userId) &&
        (!post.message.ts || post.message.ts === post.ts) &&
        (!post.message.thread_ts || post.message.thread_ts === (root === ts ? post.ts : root)))
    }
    checkpoint?.({id:post.ts})
    return receipt(post.ts)
  }
  return {connect,known,bind,adopt,dispatch,verifyReceipt}
}
module.exports = {createSlackDM,parseDM,isDM,verified,binding,secretName,review}
