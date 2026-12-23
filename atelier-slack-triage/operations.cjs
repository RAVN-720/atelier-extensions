'use strict'
const { service } = require('./requests.cjs')

const reads = [
  'conversations.history', 'conversations.info', 'conversations.list', 'conversations.members', 'conversations.replies',
  'chat.getPermalink', 'chat.scheduledMessages.list', 'emoji.list', 'files.info', 'files.list', 'pins.list',
  'reactions.get', 'reactions.list', 'reminders.info', 'reminders.list', 'search.all', 'search.files', 'search.messages',
  'team.info', 'usergroups.list', 'usergroups.users.list', 'users.conversations', 'users.getPresence', 'users.info',
  'users.list', 'users.lookupByEmail', 'users.profile.get',
]
const writes = [
  'chat.postMessage', 'chat.update', 'chat.delete', 'chat.postEphemeral', 'chat.scheduleMessage', 'chat.deleteScheduledMessage',
  'conversations.archive', 'conversations.close', 'conversations.create', 'conversations.invite', 'conversations.join',
  'conversations.kick', 'conversations.leave', 'conversations.mark', 'conversations.open', 'conversations.rename',
  'conversations.setPurpose', 'conversations.setTopic', 'conversations.unarchive',
  'pins.add', 'pins.remove', 'reactions.add', 'reactions.remove', 'reminders.add', 'reminders.complete',
  'reminders.delete', 'users.profile.set', 'users.setPresence',
]
exports.register = (context, connections, authorize) => service(context, {
  base: 'https://slack.com/api/', connections, authorize,
  routes: Object.fromEntries([...reads.map(name => [name, 'GET ' + name]), ...writes.map(name => [name, 'POST ' + name])]),
  checkResponse(result) {
    if (!result.ok) throw Object.assign(new Error('Slack refused request'), { status: 400 })
  },
})
