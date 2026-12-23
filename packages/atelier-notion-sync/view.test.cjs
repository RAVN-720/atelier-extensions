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
  const projects = [
    { id: 'one', name: 'Harbor', workflows: [{ id: 'review', name: 'Review' }] },
    { id: 'two', name: 'Studio', workflows: [] },
  ]
  const saves = []
  const listeners = new Set()
  const state = (active, locale) => listeners.forEach((listener) => listener({ active, locale, params: {} }))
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
        Object.assign(account, input)
      }
      return []
    },
  }
  w.eval(view)
  const all = (s) => [...w.document.querySelectorAll(s)]
  const button = (title) => all('button').find((node) => node.textContent === title)
  const headings = () => all('[data-part=section-heading] h2').map((h) => h.textContent)
  const row = await waitFor(() => all('[data-part=connection-row]')[0])
  assert.ok(button('Add connection'))
  row.click()
  const project = await waitFor(() => all('select')[0])
  assert.deepEqual(headings(), ['Account settings', 'Sync settings'])
  assert.match(w.document.body.textContent, /Pages 8 · Comments 2/)
  project.value = 'two'
  project.dispatchEvent(new w.Event('change', { bubbles: true }))
  await waitFor(() => button('Save'))
  account.status.pages = 12
  state(false, 'en')
  state(true, 'zh-TW')
  await waitFor(() => w.document.body.textContent.includes('12 頁'))
  assert.deepEqual(headings(), ['帳號設定', '同步設定'])
  assert.equal(all('select')[0], project)
  assert.equal(project.value, 'two')
  button('儲存').click()
  await waitFor(() => !button('儲存'))
  assert.deepEqual(saves, [{ id: 'a', projectId: 'two', workflowId: '', enabled: true }])
})
