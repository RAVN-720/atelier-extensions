const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { JSDOM } = require('jsdom')

async function waitFor(read) {
  for (let i = 0; i < 200; i++) {
    if (read()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.fail('The expected row change did not arrive')
}

test('only live membership changes animate, and removed rows cannot be selected', async t => {
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  w.CSS ??= { escape: value => String(value), supports: () => false }
  let reduced = false, revision = 0, update, ids = ['alpha', 'beta']
  w.matchMedia = () => ({ matches: reduced })
  w.atelierView = {
    onState(cb) {
      update = () => cb({ active: true, params: { mode: 'mobile' }, revision: ++revision })
      update()
      return () => {}
    },
    async call(path) {
      assert.equal(path, 'atelier-outbox.list')
      return { items: [], requests: { failed: [], items: ids.map(id => ({
        packageId: 'atelier-slack-triage', id, taskId: 'task', project: 'Example',
        task: 'Inspect a thread', account: 'Example account', createdAt: revision,
        request: { operation: id }
      })) } }
    }
  }
  w.eval(readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const row = id => [...w.document.querySelectorAll('.row-wrap')].find(el => el.querySelector('strong').textContent === id)
  const animated = () => w.document.querySelector('[data-append]')
  await waitFor(() => row('alpha') && row('beta'))
  assert.equal(animated(), null)
  const beta = row('beta')
  ids = ['beta', 'gamma']
  update()
  await waitFor(() => row('gamma'))
  assert.equal(row('beta'), beta)
  assert.equal(beta.dataset.append, undefined)
  assert.equal(row('alpha').dataset.append, 'exit')
  assert.ok(row('alpha').hasAttribute('inert'))
  assert.equal(row('gamma').dataset.append, 'enter')
  await waitFor(() => !animated())
  assert.ok(!row('alpha'))
  const field = w.document.querySelector('input[type=search]')
  function search(value) {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(field, value)
    field.dispatchEvent(new w.Event('input', { bubbles: true }))
  }
  search('gamma')
  await waitFor(() => !row('beta'))
  assert.equal(animated(), null)
  search('')
  await waitFor(() => row('beta'))
  assert.equal(animated(), null)
  reduced = true
  ids = ['beta', 'delta']
  update()
  await waitFor(() => row('delta'))
  assert.equal(animated(), null)
  assert.ok(!row('gamma'))
})
