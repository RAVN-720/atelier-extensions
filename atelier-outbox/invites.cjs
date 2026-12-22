'use strict'
// Calendar invites from a task, including a Slack 同步 wake that may call only agent.propose. Atelier's own task
// outbox (API 1.31 `taskOutbox.draft`) keeps the approval form and sends the invite once through atelier-google;
// this package only checks the wake's source and passes the invite on.

const ACTION = 'calendar.invite'
const FIELDS = ['action', 'service', 'key', 'target', 'title', 'body', 'start', 'end', 'timeZone', 'attendees', 'recurrence',
  'location', 'meet', 'account', 'note']

const isInvite = input => !!input && typeof input === 'object' && input.action === ACTION

/** `{key, target}` name the message the invite answers; in an intake wake they must be that wake's source. */
function proposeInvite(ws, origin, input) {
  const core = ws.taskOutbox
  if (typeof core?.draft !== 'function') throw new Error('請更新 Atelier 後再寄送日曆邀請。')
  if (Object.keys(input).some(field => !FIELDS.includes(field))) throw new Error('請只填日曆邀請的欄位。')
  const { action: _action, service: _service, key, target, ...invite } = input
  const proof = origin.intakeProposal
  if (proof) {
    if (key !== proof.key || target !== proof.target) throw new Error('請使用原來源的 key 和連結。')
    const query = { projectId: origin.projectId, key, target }
    if ((/^(slack|slides|notion):/.test(key) || ws.intake?.tracked?.(query)) && ws.intake?.current?.(query) !== true) throw new Error('來源已更新，請重新閱讀。')
  }
  if (target !== undefined && (typeof target !== 'string' || !/^https:\/\/\S+$/.test(target))) throw new Error('請提供邀請所回覆訊息的連結。')
  // One waiting invite per task: a newer proposal replaces it until the person decides.
  return core.draft({ action: ACTION, ...invite, ...(target ? { conversation: target } : {}) })
}

module.exports = { ACTION, isInvite, proposeInvite }
