'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { JSDOM } = require('jsdom')
const view = readFileSync(__dirname + '/dist/view.js', 'utf8')

async function waitFor(read) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail('Expected view did not appear')
}

test('account and sync settings keep an edited project during refresh and language changes', async (t) => {
  const { window: w } = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(() => w.close())
  const account = {
    id: 'a', name: 'Mei', workspace: 'Studio', credential: { name: 'NORTH', scope: 'global' },
    projectId: 'one', workflowId: 'review', enabled: true, status: { at: 1000, pages: 8, delivered: 2 },
  }
  account.rules = [{ id: 'r1', pageId: 'a'.repeat(32), projectId: 'one', workflowId: 'review', enabled: true, status: account.status }]
  const projects = [
    { id: 'one', name: 'Harbor', workflows: [{ id: 'review', name: 'Review' }] },
    { id: 'two', name: 'Studio', workflows: [] },
  ]
  const saves = []
  const listeners = new Set()
  const state = (active, locale, params = {}) => listeners.forEach((listener) => listener({ active, locale, params }))
  w.atelierView = {
    onState(cb) {
      listeners.add(cb)
      cb({ active: true, locale: 'en', params: {} })
      return () => listeners.delete(cb)
    },
    async call(name, input) {
      if (name === 'atelier-notion-sync.list') return structuredClone({ projects, connections: [account] })
      if (name === 'atelier-notion-sync.configure') {
        saves.push(structuredClone(input))
        Object.assign(account.rules[0], { ...input, id: input.rule })
        return { ok: true }
      }
      return []
    },
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(view)
  const all = (s) => [...w.document.querySelectorAll(s)]
  const button = (title) => all('button').find((node) => node.textContent === title)
  const headings = () => all('[data-part=section-heading] h2').map((h) => h.textContent)
  const row = await waitFor(() => all('[data-part=connection-row]')[0])
  assert.ok(button('Select a Notion token'))
  row.click()
  ;(await waitFor(() => all('[data-part=connection-back]')[0])).click()
  await waitFor(() => all('[data-part=connection-row]')[0])
  state(true, 'en', { connectionId: account.id })
  await waitFor(() => all('[data-part=account-identity] h1')[0]?.textContent === 'Mei · Studio')
  const rule = await waitFor(() => all('[data-part=comment-rules] button')[0])
  assert.ok(button('Add sync rule'))
  assert.match(rule.textContent, /Harbor/)
  rule.click()
  const project = await waitFor(() => all('[name=projectId]')[0])
  assert.deepEqual(headings(), ['Account settings', 'Sync rules'])
  assert.match(w.document.body.textContent, /Pages 8 · Comments 2/)
  project.value = 'two'
  project.dispatchEvent(new w.Event('change', { bubbles: true }))
  await waitFor(() => button('Save'))
  account.status.pages = 12
  state(false, 'en')
  state(true, 'zh-TW')
  await waitFor(() => w.document.body.textContent.includes('12 頁'))
  assert.deepEqual(headings(), ['帳號設定', '同步規則'])
  assert.equal(all('[name=projectId]')[0], project)
  assert.equal(project.value, 'two')
  button('儲存').click()
  await waitFor(() => !button('儲存'))
  assert.deepEqual(saves, [{ id: 'a', rule: 'r1', label: '', pageId: 'a'.repeat(32), projectId: 'two', workflowId: '', enabled: true }])
  button('新增同步規則').click()
  const input = await waitFor(() => all('[name=pageId]')[0])
  assert.equal(input.value, '')
  assert.ok(button('啟用同步').disabled)
  button('取消').click()
  const saved = await waitFor(() => all('[data-part=comment-rules] button')[0])
  assert.match(saved.textContent, /Studio/)
  saved.click()
  ;(await waitFor(() => button('移除規則'))).click()
  assert.equal(saves.length, 1)
  ;(await waitFor(() => button('確認移除規則'))).click()
  await waitFor(() => saves.length === 2)
  assert.deepEqual(saves[1], { id: 'a', rule: 'r1', remove: true })
})
