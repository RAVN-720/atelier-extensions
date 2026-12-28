'use strict'
const { randomUUID } = require('node:crypto')
const { valid } = require('./history.cjs')

// A rule never uses the account that received the message as its author.
function options({ team, channel, user }) {
  const place = channel.startsWith('D') ? '私訊 ' + channel : '頻道 ' + channel
  const where = channel.startsWith('D') ? 'DM ' + channel : 'channel ' + channel
  const all = { kind: 'channel', subject: team + ':' + channel, label: place, labelEn: where }
  if (!/^[UW][A-Z0-9]+$/.test(user)) return [all]
  return [
    { kind: 'sender', subject: team + ':' + user, label: '使用者 ' + user, labelEn: 'User ' + user },
    all,
    { kind: 'channelSender', subject: team + ':' + channel + ':' + user,
      label: place + ' 中的 ' + user, labelEn: user + ' in ' + where },
  ]
}

function matches(rules, projectId, team, channel, user) {
  return rules.some(rule => rule.projectId === projectId &&
    rule.team === team && (!rule.channel || rule.channel === channel) && (!rule.user || rule.user === user))
}

function command(slots, intake, input) {
  const records = () => slots.flatMap(slot => slot.rules().map(rule => ({ slot, rule })))
  if (input.op === 'list') {
    const projects = new Map(intake.projects().map(p => [p.id, p.name]))
    return records().map(({ rule: { id, projectId, label, subject, labelEn } }) =>
      ({ id, project: projects.get(projectId) || projectId, service: 'Slack', label, subject, labelEn }))
  }
  if (input.op === 'remove') {
    const found = records().find(({ rule }) => rule.id === input.id)
    valid(found, '找不到這條略過規則，請重新整理。')
    found.slot.saveRules(found.slot.rules().filter(rule => rule.id !== input.id))
    return { ok: true }
  }
  function lookup(source) {
    for (const slot of slots) {
      const origin = slot.skipSource(source)
      if (origin) return { slot, origin, choices: options(origin) }
    }
  }
  if (input.op === 'options') {
    valid(Array.isArray(input.sources))
    return input.sources.map(source => lookup(source)?.choices || [])
  }
  valid(input.op === 'add')
  const found = lookup(input.source)
  const choice = found?.choices.find(x => x.kind === input.kind && x.subject === input.subject)
  valid(choice, '訊息來源已變更，請重新選擇略過範圍。')
  const { slot, origin: { projectId, team, channel, user, host } } = found
  const prior = records().find(({ rule }) =>
    rule.projectId === projectId && rule.kind === choice.kind && rule.subject === choice.subject)
  if (prior) return { id: prior.rule.id, created: false }
  const id = randomUUID()
  slot.saveRules([...slot.rules(), { ...choice, id, projectId, team,
    label: choice.label + ' · ' + host, labelEn: choice.labelEn + ' · ' + host,
    ...(choice.kind !== 'sender' && { channel }), ...(choice.kind !== 'channel' && { user }) }])
  return { id, created: true }
}

module.exports = { command, matches }
