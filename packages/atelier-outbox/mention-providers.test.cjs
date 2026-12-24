'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { githubMentions, githubQuery } = require('./github-mentions.cjs')
const { asanaMentions } = require('./asana-mentions.cjs')
const { slackMentions } = require('./slack-mentions.cjs')

const pull = 'https://github.com/example/ship/pull/7#discussion_r80'
const task = 'https://app.asana.com/1/5/project/2/task/3?view=compact'
const channel = 'https://orbit.slack.com/archives/C01234567/p1767225600000200?thread_ts=1767225600.000100&cid=C01234567'

test('GitHub sends a fixed repository mention query on this connection, never a global search', async () => {
  const query = 'Jo") { name } #'
  for (const login of ['Juno-code', 'Juno_2']) {
    const request = async (path, method, body) => {
      assert.deepEqual([path, method, body], ['/graphql', 'POST', {
        query: githubQuery, variables: { owner: 'example', name: 'ship', query }
      }])
      assert.match(body.query, /mentionableUsers\(first:10,query:\$query\)/)
      assert.ok(!body.query.includes(query))
      const nodes = [{ login, name: 'Juno' }, { login: 'two words' }, { login: 'team/person' }, null, { login: 'no-name', name: null }]
      return { data: { repository: { nameWithOwner: 'Example/Ship', mentionableUsers: { nodes } } } }
    }
    assert.deepEqual(await githubMentions({ target: pull, query, request }), [
      { id: login, label: '@' + login, detail: 'Juno' }, { id: 'no-name', label: '@no-name' }
    ])
  }
})

test('GitHub refuses a redirected repository, absent data or partial results with GraphQL errors', async () => {
  const repo = { nameWithOwner: 'example/ship', mentionableUsers: { nodes: [{ login: 'juno' }] } }
  for (const response of [
    { data: { repository: { ...repo, nameWithOwner: 'elsewhere/ship' } } },
    { data: { repository: null } },
    { data: { repository: repo }, errors: [{ message: 'denied' }] }
  ]) await assert.rejects(githubMentions({ target: pull, query: '', request: async () => response }), /GitHub/)
})

test('Asana checks the task with the sender and uses only that workspace for user typeahead', async () => {
  for (const target of [task, 'https://app.asana.com/0/17/3/f']) {
    const calls = []
    const request = async (...args) => {
      calls.push(args)
      if (calls.length === 1) return { data: { gid: '3', workspace: { gid: '5' } } }
      return { data: [
        { gid: '71', name: '小明', resource_type: 'user' }, { gid: '72', name: '小明' },
        { gid: '73', name: 'Other', resource_type: 'project' }, { gid: '5"', name: 'No' }, { gid: '9', name: ' ' }
      ] }
    }
    const query = '小明 &count=100'
    assert.deepEqual(await asanaMentions({ target, query, request }), [
      { id: '71', label: '@小明', detail: '71' }, { id: '72', label: '@小明', detail: '72' }
    ])
    assert.deepEqual(calls, [
      ['/tasks/3?opt_fields=workspace.gid'], ['/workspaces/5/typeahead?resource_type=user&count=10&query=' + encodeURIComponent(query)]
    ])
  }
})

test('No workspace lookup follows a missing or mismatched Asana task', async () => {
  for (const data of [null, { gid: '9', workspace: { gid: '5' } }, { gid: '3', workspace: { gid: '../other' } }]) {
    const calls = []
    await assert.rejects(asanaMentions({ target: task, query: '', request: async path => { calls.push(path); return { data } } }))
    assert.deepEqual(calls, ['/tasks/3?opt_fields=workspace.gid'])
  }
})

const who = { ok: true, url: 'https://orbit.slack.com/', user_id: 'U12345678' }
const members = '/conversations.members?channel=C01234567&limit=200'
const directory = '/users.list?limit=200'
const page = (members, next_cursor) => ({ ok: true, members, response_metadata: { next_cursor } })

test('Slack intersects cursor-paged channel members with active people and searches by name or handle', async () => {
  const responses = new Map([
    ['/auth.test', who],
    [members, page(['U12345678', 'U12345679', 'W12345671'], 'a/b=')], [members + '&cursor=a%2Fb%3D', page(['W12345672'])],
    [directory, page([
      { id: 'U12345670', name: 'juno-outside' }, { id: 'U12345678', name: 'juno-bot', is_bot: true },
      { id: 'U12345679', name: 'juno-deleted', deleted: true }, { id: 'W12345671', name: 'not-a-match' }
    ], 'c&d')],
    [directory + '&cursor=c%26d', page([{ id: 'W12345672', profile: { display_name: '小明' }, real_name: 'Juno Z', name: 'moon' }])]
  ])
  for (const query of ['明', 'JU', 'mooN']) {
    const calls = []
    const request = async (...args) => {
      assert.equal(args.length, 1)
      calls.push(args[0])
      return responses.get(args[0])
    }
    assert.deepEqual(await slackMentions({ target: channel, query, request }), [{ id: 'W12345672', label: '@小明', detail: 'Juno Z' }])
    assert.deepEqual(calls, [...responses.keys()])
  }
})

test('Slack reuses only a single credential and channel directory, rechecking authorization and membership', async () => {
  let ids = ['U12345678'], reads = 0, auth = 0, name = 'First'
  const request = async path => {
    if (path === '/auth.test') { auth++; return who }
    if (path === members) return page(ids)
    assert.equal(path, directory)
    reads++
    return page(ids.map(id => ({ id, name })))
  }
  const search = scope => slackMentions({ target: channel, query: '', request, scope })
  assert.equal((await search('one'))[0].label, '@First')
  assert.equal((await search('one'))[0].label, '@First')
  assert.equal(reads, 1)
  name = 'Second'
  assert.equal((await search('two'))[0].label, '@Second')
  ids = ['W12345672']
  assert.equal((await search('two'))[0].id, ids[0])
  ids = []
  assert.deepEqual(await search('two'), [])
  assert.equal(reads, 3)
  assert.equal(auth, 5)
})

test('Slack checks workspace before membership and does not query a directory without channel access', async () => {
  for (const me of [{ ...who, url: 'https://another.slack.com/' }, who]) {
    const calls = []
    const request = async path => { calls.push(path); return path === '/auth.test' ? me : { ok: false } }
    await assert.rejects(slackMentions({ target: channel, query: '', request }), /Slack/)
    assert.deepEqual(calls, me === who ? ['/auth.test', members] : ['/auth.test'])
  }
})

test('Malformed targets never reach a platform', async () => {
  const calls = []
  for (const [search, target] of [
    [githubMentions, pull.replace('ship', '..')], [githubMentions, pull.replace('github.com', 'github.com.example.org')],
    [asanaMentions, task.replace('/task/3', '/task/3/4')], [slackMentions, channel.replace('orbit', 'app')],
    [slackMentions, channel.replace('cid=C', 'cid=G')]
  ]) await assert.rejects(search({ target, query: '', request: async path => calls.push(path) }))
  assert.deepEqual(calls, [])
})
