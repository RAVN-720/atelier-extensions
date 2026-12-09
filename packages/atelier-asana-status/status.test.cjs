'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { activate } = require('./index.cjs')

let provider
activate({ quickLinks: { registerStatusProvider(name, read) { assert.equal(name, 'asana'); provider = read } } })
const target = { url: 'https://app.asana.com/0/42/123', externalId: '123', projectId: 'example' }
const task = completed => ({ data: { gid: target.externalId, completed } })
const page = (dependencies, offset) => ({
  data: dependencies.map(completed => ({ completed })),
  next_page: offset ? { offset, uri: 'https://example.invalid/unused' } : null
})

async function read(responses, expected, input = target) {
  const urls = []
  const results = await provider({
    targets: [input],
    apiKeyFor: projectId => projectId === target.projectId ? 'project-token' : undefined,
    fetch: async (url, options) => {
      urls.push(new URL(url))
      assert.equal(options.headers.authorization, 'Bearer project-token')
      assert.equal(options.redirect, 'error')
      assert.equal(options.method ?? 'GET', 'GET')
      assert.equal(urls.at(-1).origin, 'https://app.asana.com')
      const result = responses.shift()
      assert.notEqual(result, undefined)
      if (result instanceof Error) throw result
      return typeof result === 'number' ? new Response(null, { status: result }) : Response.json(result)
    }
  })
  assert.deepEqual(results.get(input.url), expected)
  assert.equal(responses.length, 0)
  return urls
}

test('completed tasks do not need a dependency read', async () => {
  const [url] = await read([task(true)], { state: 'done', stateLabel: 'Completed' })
  assert.equal(url.pathname, '/api/1.0/tasks/123')
})

test('incomplete tasks wait for every page before ruling out a blocker', async () => {
  for (const pages of [[page([])], [page([true], 'next'), page([true])]]) {
    await read([task(false), ...pages], { state: 'todo', stateLabel: 'Incomplete' })
  }
  const urls = await read([task(false), page([true], 'a/b'), page([false], 'later')], { state: 'blocked', stateLabel: 'Blocked' })
  assert.equal(urls[2].pathname, '/api/1.0/tasks/123/dependencies')
  assert.equal(urls[2].searchParams.get('offset'), 'a/b')
})

test('unavailable or incomplete dependency evidence cannot clear a cached blocker', async () => {
  for (const [sequence, error] of [
    [[403], 'auth'], [[task(false), 404], 'not_found'], [[task(false), page([true], 'next'), 429], 'rate_limited'],
    [[task(false), new Error('offline')], 'network'], [[task(false), { data: [{}], next_page: null }], 'invalid_response'],
    [[task(false), page([], 'bad'), page([], 'bad')], 'invalid_response'], [[task(false), { data: [], next_page: {} }], 'invalid_response'],
    [[{ data: { gid: '123' } }], 'invalid_response']
  ]) await read(sequence, { error })
})

test('reads only numeric stored Asana IDs and the matching project credential', async () => {
  await read([], { error: 'unsupported_issue_id' }, { ...target, externalId: '123/../../users/me' })
  await read([], { error: 'missing_api_key' }, { ...target, projectId: 'unconfigured' })
})
