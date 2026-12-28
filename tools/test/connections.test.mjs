import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const root = resolve(import.meta.dirname, '../..')

// A page built only from the shared connection components; the test drives its connection ids.
const harness = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionDetail, ConnectionList, RemoveConnection } from './view-ui/Connections'
import { useInboxConnectionNav } from './view-ui/useInboxConnectionNav'

function App() {
  const [ids, setIds] = useState(globalThis.initial)
  const nav = useInboxConnectionNav(ids)
  globalThis.page = { setIds, nav }
  if (nav.selected)
    return (
      <ConnectionDetail title="Sample sync" name={'Account ' + nav.selected} state="已連線" onBack={nav.back}
        alerts={<p role="alert">Token expired</p>}
        remove={<RemoveConnection note="Clears this connection, 無法復原。" onRemove={() => globalThis.removed.push(nav.selected)} />}>
        <label>Name<input /></label>
      </ConnectionDetail>
    )
  return (
    <ConnectionList title="Sample sync" onOpen={nav.open} focus={nav.returnTo}
      rows={ids.map((id) => ({ id, name: 'Account ' + id, state: id === 'b' ? '需要重新授權' : '已連線', attention: id === 'b',
        project: 'Harbor', synced: id === 'a' ? Date.UTC(2026, 0, 2, 3, 4) : null, error: id === 'b' ? 'Token expired' : '' }))}
      add={<button onClick={() => globalThis.page.nav.expectNew()}>新增連線</button>} />
  )
}
createRoot(document.getElementById('root')).render(<App />)
`

const bundle = (
  await build({
    stdin: { contents: harness, loader: 'jsx', resolveDir: root },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  })
).outputFiles[0].text

async function waitFor(read) {
  for (let i = 0; i < 100; i++) {
    const value = read()
    if (value) return value
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail('Expected page did not appear')
}

async function mount(t, initial = ['a', 'b']) {
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  w.initial = initial
  const subscribers = new Set()
  w.atelierView = { onState(fn) { subscribers.add(fn); return () => subscribers.delete(fn) } }
  w.update = (state) => subscribers.forEach(fn => fn(state))
  w.removed = []
  w.eval(bundle)
  const $ = (selector) => w.document.querySelector(selector)
  const rows = () => [...w.document.querySelectorAll('[data-part=connection-row]')]
  const button = (text) => [...w.document.querySelectorAll('button')].find((b) => b.textContent === text)
  const heading = () => $('h1')?.textContent
  const act = async (fn) => {
    fn()
    await new Promise((r) => setTimeout(r, 20))
  }
  await waitFor(() => $('main'))
  return { w, $, rows, button, heading, act }
}

test('the list shows one row per connection with its state, project, last sync and error', async (t) => {
  const { $, rows, heading } = await mount(t)
  assert.equal(heading(), 'Sample sync')
  assert.equal(rows().length, 2)
  assert.match(rows()[0].textContent, /^Account aHarbor · 上次同步 .+已連線$/)
  assert.equal(rows()[1].textContent, 'Account bHarborToken expired需要重新授權')
  assert.equal(rows()[1].querySelector('[data-part=connection-state]').dataset.tone, 'error')
  assert.equal(rows()[1].querySelector('[data-tone=error]').textContent, 'Token expired')
  assert.equal($('[data-part=connection-detail]'), null)
})

test('a row opens its page; back, Escape and refreshes behave', async (t) => {
  const { w, $, rows, button, heading, act } = await mount(t)
  await act(() => rows()[1].click())
  assert.equal(heading(), 'Account b')
  assert.equal(w.document.activeElement, $('[data-part=connection-back]'))
  assert.equal($('[data-part=connection-back]').getAttribute('aria-label'), '返回連線帳號')
  // Alerts come before the settings, removal last.
  const parts = [...$('[data-part=connection-detail]').children].map((n) => n.getAttribute('role') || n.dataset.part || n.tagName)
  assert.deepEqual(parts, ['page-header', 'alert', 'LABEL', 'connection-remove'])

  // A refresh that reorders or adds others keeps the page open.
  await act(() => w.page.setIds(['c', 'b', 'a']))
  assert.equal(heading(), 'Account b')

  // Escape inside a field belongs to the field.
  const input = $('input')
  input.focus()
  await act(() => input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(heading(), 'Account b')
  await act(() => w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(heading(), 'Sample sync')
  assert.equal(w.document.activeElement, rows()[1])

  await act(() => rows()[2].click())
  assert.equal(heading(), 'Account a')
  await act(() => button('連線帳號').click())
  assert.equal(heading(), 'Sample sync')
  assert.equal(w.document.activeElement, rows()[2])
})

test('adding a connection opens the new one', async (t) => {
  const { w, button, heading, act } = await mount(t)
  await act(() => button('新增連線').click())
  // A refresh without the new connection stays on the list.
  await act(() => w.page.setIds(['a', 'b']))
  assert.equal(heading(), 'Sample sync')
  await act(() => w.page.setIds(['a', 'b', 'c']))
  assert.equal(heading(), 'Account c')
})

test('a removed connection returns to the list; one replaced by a single new connection opens that one', async (t) => {
  const { w, rows, button, heading, act } = await mount(t)
  await act(() => rows()[0].click())
  await act(() => button('移除連線').click())
  assert.match(w.document.querySelector('[role=status]').textContent, /無法復原/)
  assert.deepEqual([...w.removed], [])
  await act(() => button('確認移除').click())
  assert.deepEqual([...w.removed], ['a'])
  await act(() => w.page.setIds(['b']))
  assert.equal(heading(), 'Sample sync')
  assert.equal(rows().length, 1)

  // A pending authorization that finishes becomes the connection it created.
  await act(() => w.page.setIds(['b', 'pending']))
  await act(() => rows()[1].click())
  assert.equal(heading(), 'Account pending')
  await act(() => w.page.setIds(['b', 'd']))
  assert.equal(heading(), 'Account d')
})

test('an empty account group keeps its single connect action visible', async (t) => {
  const { $, rows, button } = await mount(t, [])
  assert.equal(rows().length, 0)
  assert.equal($('ul'), null)
  assert.ok(button('新增連線'))
  assert.equal($('[data-part=settings-section] h2').textContent, '連線帳號')
  assert.equal($('[data-part=connection-empty]').textContent, '新增連線')
})


test('a host title avoids double headings and locale changes retain the account and edit', async t => {
  const { w, $, act, rows, heading, button } = await mount(t)
  await act(() => w.update({ locale: 'en', params: { settingsTitleVisible: '1' } }))
  assert.ok(w.document.documentElement.hasAttribute('data-settings-titled'))
  assert.equal($('h2').textContent, 'Connected accounts')
  await act(() => rows()[0].click())
  const input = $('input')
  input.value = 'Edited'
  assert.equal(heading(), 'Account a')
  assert.ok(button('Disconnect'))
  await act(() => w.update({ locale: 'zh-TW', params: {} }))
  assert.equal(w.document.documentElement.hasAttribute('data-settings-titled'), false)
  assert.equal($('input').value, 'Edited')
  assert.ok(button('移除連線'))
  assert.match(w.document.getElementById(button('移除連線').getAttribute('aria-describedby')).textContent, /無法復原/)
})

test('an inbox link waits for its account without reopening it on refresh or overriding a manual choice', async t => {
  const { w, heading, act, rows, button } = await mount(t, ['a'])
  const link = connectionId => w.update({ params: { connectionId } })
  await act(() => link('b'))
  assert.equal(heading(), 'Sample sync')
  await act(() => w.page.setIds(['a', 'b']))
  assert.equal(heading(), 'Account b')
  await act(() => button('連線帳號').click())
  await act(() => link('b'))
  assert.equal(heading(), 'Sample sync')
  await act(() => link('c'))
  await act(() => rows()[0].click())
  await act(() => w.page.setIds(['a', 'b', 'c']))
  assert.equal(heading(), 'Account a')
  await act(() => link('b'))
  assert.equal(heading(), 'Account b')
})
