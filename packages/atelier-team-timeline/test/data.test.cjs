'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { loadTimeline } = require('../data.cjs')

const first = { gid: '10', name: 'Slot A', start: '2026-01-01', end: '2026-01-07' }
const second = { gid: '20', name: 'Slot B', start: '2026-01-08', end: '2026-01-14' }
const config = { workspace: '1', sprints: [first] }
const task = (gid, rest) => ({ gid, name: 'Draft', workspace: { gid: '1' }, completed: false, ...rest })
const member = (gid, name) => ({ project: { gid }, section: { name } })
const page = (data, offset) => Response.json({
  data, next_page: offset ? { offset, uri: 'https://invalid.example/' } : null
})

test('read-only pagination deduplicates subtasks and multi-project work, preserving separate estimates', async () => {
  const calls = []
  const child = task('42', {
    parent: { gid: '41', memberships: [member('30', 'Ready')] },
    assignee: { gid: '51', name: 'Echo', private: 'ignored' },
    custom_fields: [{ name: 'Cost', display_value: 'XS（1）' }, { name: 'estimate', number_value: 0.5 }],
    due_on: '2026-01-10'
  })
  const result = await loadTimeline({
    ...config, sprints: [second, first], projects: [{ gid: '30', team: 'Blue', lookupOnly: true }]
  }, 'test', async (href, options) => {
    const url = new URL(href)
    assert.equal(url.origin, 'https://app.asana.com')
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, 'Bearer test')
    assert.equal(url.searchParams.has('completed_since'), false)
    calls.push(url.pathname)
    if (url.pathname.endsWith('/20/tasks')) return page([{ ...child, memberships: [member('20', 'Review')] }])
    if (url.searchParams.get('offset') === 'next/1') return page([child])
    return page([task('41', { completed: true, start_on: first.start })], 'next/1')
  })
  assert.equal(calls.length, 3)
  assert.deepEqual(result.sprints, [first, second])
  assert.equal(result.tasks.length, 2)
  assert.equal(result.tasks[0].completed, true)
  assert.deepEqual(result.tasks[1], {
    gid: '42', name: 'Draft', parentGid: '41', assignee: { gid: '51', name: 'Echo' },
    start: null, due: '2026-01-10', sprints: ['10', '20'], completed: false, section: 'Review',
    team: 'Blue', cost: 1, estimate: 0.5, url: 'https://app.asana.com/1/1/project/20/task/42'
  })
})

test('extra projects retain open unassigned demand and skip people outside the roster', async () => {
  const { tasks } = await loadTimeline({
    ...config, people: ['51'], projects: [{ gid: '30', team: 'Blue' }]
  }, 'test', async href => {
    const url = new URL(href)
    if (url.pathname.endsWith('/10/tasks')) return page([])
    assert.equal(url.searchParams.get('completed_since'), 'now')
    return page([
      task('41', { completed: true }),
      task('42', { assignee: { gid: '50' } }),
      task('43', { custom_fields: [{ name: 'Cost', display_value: 'XXS (0.5)' }] }),
      task('44', { assignee: { gid: '51', name: 'Echo' }, custom_fields: [
        { name: 'Cost', display_value: 'L' }, { name: 'estimate', number_value: 0 }
      ] })
    ])
  })
  assert.deepEqual(tasks.map(t => t.gid), ['43', '44'])
  assert.deepEqual(tasks[0].sprints, [])
  assert.equal(tasks[0].assignee, null)
  assert.equal(tasks[0].team, 'Blue')
  assert.equal(tasks[0].cost, 0.5)
  assert.equal(tasks[0].estimate, null)
  assert.equal(tasks[1].cost, null)
  assert.equal(tasks[1].estimate, 0)
})

test('bad sources, foreign tasks, failed pages and repeated cursors never return partial data', async () => {
  await assert.rejects(loadTimeline({ ...config, projects: [{ gid: '../' }] }, 'test', assert.fail), /identifier/)
  await assert.rejects(loadTimeline(config, 'test', async () => page([task('44', { workspace: { gid: '2' } })])), /scope/)
  await assert.rejects(loadTimeline(config, 'test', async () => page([], 'same')), /cursor/)
  await assert.rejects(loadTimeline(config, 'test', async href =>
    href.includes('offset=') ? new Response('private', { status: 429 }) : page([task('42')], 'next')
  ), { message: 'Asana GET returned HTTP 429' })
})
