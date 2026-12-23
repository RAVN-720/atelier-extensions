'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { JSDOM } = require('jsdom')

async function waitFor(read) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail('Expected view did not appear')
}

test('only a custom client needs the redirect URL, and its existing consent page can be reopened', async (t) => {
  const { window: w } = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(() => w.close())
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=sample'
  const opened = [], requests = [], calls = []
  let pending = null
  w.atelierView = {
    onState(cb) { cb({ active: true, locale: 'zh-TW', params: {} }); return () => {} },
    async requestHost(name) {
      requests.push(name)
      return name === 'pick-credential' ? { id: 'custom' } : null
    },
    openExternal(href) { opened.push(href) },
    async call(name) {
      calls.push(name)
      if (name === 'atelier-google.list') return { projects: [], connections: [], pending }
      if (name === 'atelier-google.begin') return (pending = { url, credential: { name: 'CUSTOM' } })
      if (name === 'atelier-google.cancel') pending = null
    }
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const button = (title) => [...w.document.querySelectorAll('button')].find(node => node.textContent === title)
  const standard = await waitFor(() => button('連接 Google 帳號'))
  standard.click()
  assert.deepEqual(requests, ['connect-account'])
  assert.equal(w.document.querySelector('input'), null)
  const advanced = w.document.querySelector('details')
  assert.equal(advanced.open, false)
  advanced.open = true
  button('用 OAuth 用戶端新增連線').click()
  const retry = await waitFor(() => button('開啟 Google 授權頁'))
  assert.deepEqual(requests, ['connect-account', 'pick-credential'])
  assert.match(w.document.body.textContent, /等待 Google 授權/)
  assert.equal(w.document.querySelector('input').autocomplete, 'off')
  assert.ok(button('完成連線').disabled)
  retry.click()
  assert.deepEqual(opened, [url, url])
  assert.equal(calls.filter(name => name.endsWith('.begin')).length, 1)
  button('取消').click()
  await waitFor(() => button('連接 Google 帳號'))
  assert.equal(w.document.querySelector('input'), null)
})
