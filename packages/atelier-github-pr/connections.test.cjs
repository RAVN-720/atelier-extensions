'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { install, createGitHub, people, owner, repository } = require('./fixture.cjs')
const manifest = require('./package.json')
const { mei, kai } = people

function world(t) {
  const github = createGitHub()
  const repo = github.repo(1, 'harbor/ship')
  github.pull(repo, 5, mei)
  return { g: github, repo, h: install(t, { github }) }
}

test('every declared contribution is registered, the publication reader included', (t) => {
  const { h } = world(t)
  assert.deepEqual(Object.keys(h.registered).sort(), ['feature:github-mentions', 'feature:github-pr-events', 'publication:github', 'status:github', 'verifier:github-commit-status'])
  const { contributes } = manifest
  assert.deepEqual(contributes.pullRequestStatusProviders, ['github'])
  assert.deepEqual(contributes.repositoryPublicationProviders, ['github'])
  assert.deepEqual(contributes.features, ['github-pr-events', 'github-mentions'])
  assert.equal(typeof h.registered['feature:github-mentions'].mentions, 'function')
  assert.deepEqual(contributes.deploymentVerifiers, ['github-commit-status'])
  assert.deepEqual(Object.keys(h.commands).map((c) => 'atelier-github-pr.' + c).sort(), [...contributes.commands].sort())
  // Task commands and Outbox reviews are unavailable to the settings view.
  assert.deepEqual([...contributes.views[0].procedures, 'atelier-github-pr.requests', 'atelier-github-pr.review', 'atelier-github-pr.skipRules', ...['read', 'operations', 'request', 'result'].map(name => 'atelier-github-pr.agent.' + name)].sort(), [...contributes.commands].sort())
  assert.deepEqual(contributes.shareCredentialsWith, ['atelier-outbox'])
})

test('without a connection nothing is asked of GitHub', async (t) => {
  const { g, h } = world(t)
  await h.read()
  assert.deepEqual(await h.list(), [])
  assert.deepEqual(g.calls, [])
})

test('either way gives the same connection, and one replaces the other on the same account', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.connect('vault-mei')
  let [c] = await h.list()
  assert.deepEqual([c.login, c.kind, c.rules, c.installUrl, c.credential.name, c.available, c.owners], ['mei', 'token', [], null, 'VAULT-MEI', [{ id: 1, name: 'harbor/ship', private: true, owner: 501 }], [{ id: 501, name: 'harbor' }]])
  const rule = await h.configure(id, { enabled: true })
  g.now += 60_000
  const comment = g.comment(repo, 5, kai, 'one')
  // From the list page, without naming the connection.
  assert.equal(await h.connect(h.authorize()), id)
  await h.settle()
  ;[c] = await h.list()
  assert.equal((await h.list()).length, 1)
  assert.deepEqual([c.kind, c.credential, c.rules.map((r) => [r.id, r.enabled])], ['oauth', null, [[rule, true]]])
  assert.match(c.installUrl, /^https:\/\/github\.com\/apps\//)
  assert.deepEqual(h.released, ['vault-mei'])
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + comment.id])
  assert.equal(await h.connect('vault-mei', id), id)
  assert.deepEqual(h.withdrawn, [])
  assert.deepEqual(h.released, ['vault-mei', 'oauth-mei'])
  // Reconnecting with the handle in use keeps it.
  await h.connect('vault-mei', id)
  assert.deepEqual(h.released, ['vault-mei', 'oauth-mei'])
})

test('another account, another provider or a useless item is refused, and only an unused handle goes back', async (t) => {
  const { h } = world(t)
  const id = await h.connect(h.authorize())
  await assert.rejects(h.connect('vault-kai', id), /另一個 GitHub 帳號/)
  assert.deepEqual(h.released, ['vault-kai'])
  // What 訊息匣 got from this pick goes back too.
  assert.deepEqual(h.withdrawn, ['vault-kai'])
  await h.connect('vault-kai')
  await assert.rejects(h.connect('vault-kai', id), /另一個 GitHub 帳號/)
  // Still used by the other connection.
  assert.deepEqual(h.released, ['vault-kai'])
  const other = h.authorize({ id: 9, login: 'nova', type: 'User' })
  h.broker.get(other).provider = 'google'
  await assert.rejects(h.connect(other), /請選擇 GitHub/)
  h.items.set('note', { ...h.items.get('vault-mei'), id: 'note', value: 'two words' })
  await assert.rejects(h.connect('note'), /不是有效的權杖/)
  h.items.set('stale', { ...h.items.get('vault-mei'), id: 'stale', value: 'revoked' })
  await assert.rejects(h.connect('stale'), /不接受這個憑證/)
  await assert.rejects(h.connect('gone'), /重新選擇憑證/)
  assert.equal((await h.list()).length, 2)
})

test('no token reaches the view, the store or a task', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled({}, h.authorize())
  g.comment(repo, 5, kai, 'one')
  await h.read()
  const stored = ['connections', 'state', 'repositories', 'pulls', 'handled', 'pull_tasks', 'queue'].map((name) => h.db.prepare('SELECT * FROM ' + name).all())
  assert.doesNotMatch(JSON.stringify([await h.commands.list(), stored, h.routed]), /ghu-|pat-mei/)
})

test('a broker token that expired early is replaced once; a refused one asks for a new connection', async (t) => {
  const { g, repo, h } = world(t)
  const credential = h.authorize()
  const id = await h.enabled({}, credential)
  g.tokens.delete(h.broker.get(credential).token)
  const c = g.comment(repo, 5, kai, 'one')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
  h.broker.get(credential).status = 'reauth'
  await h.read()
  let [row] = await h.list()
  assert.deepEqual([row.reauth, row.error], [true, 'GitHub 授權已失效，請重新連接。'])
  // What came meanwhile arrives after connecting again.
  const missed = g.comment(repo, 5, kai, 'two')
  await h.connect(h.authorize(), id)
  await h.settle()
  ;[row] = await h.list()
  assert.deepEqual([row.reauth, row.error], [false, null])
  assert.deepEqual(h.keys().slice(1), ['github:1001:comment:' + missed.id])
})

test('two callers of one connection renew a refused token once', async (t) => {
  const { g, repo, h } = world(t)
  const credential = h.authorize()
  await h.enabled({}, credential)
  g.graphql = () => ({ data: { p0: { databaseId: 1, pullRequest: { state: 'OPEN' } } } })
  const target = { url: 'https://github.com/harbor/ship/pull/5', owner: 'harbor', repo: 'ship', number: 5 }
  const status = async () => {
    const reads = await h.registered['status:github']({ projectId: 'one', targets: [target], readGraphql: () => assert.fail(), onRateLimit() {} })
    return reads.get(target.url).state
  }
  const issued = h.tokens
  g.tokens.delete(h.broker.get(credential).token)
  // Both send the old token before either learns that it ended.
  let waiting = 0, open
  const both = new Promise((resolve) => (open = resolve))
  g.before = async () => {
    if (waiting < 2 && ++waiting === 2) open()
    await both
  }
  assert.deepEqual(await Promise.all([status(), status()]), ['open', 'open'])
  assert.equal(h.tokens, issued + 1)
})

test('a vault item is read anew each round: a new token goes on, one of another account stops', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.tokens.delete('pat-mei')
  g.tokens.set('pat-new', mei)
  await h.read()
  assert.match((await h.list())[0].error, /不接受這個憑證/)
  h.items.get('vault-mei').value = 'pat-new'
  const c = g.comment(repo, 5, kai, 'one')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
  h.items.get('vault-mei').value = 'pat-kai'
  g.comment(repo, 5, kai, 'two')
  await h.read()
  assert.match((await h.list())[0].error, /另一個 GitHub 帳號/)
  assert.equal(h.routed.length, 1)
})

test('a renamed login follows the account and its mentions', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled({ triggers: { own: false, mention: true, joined: false, review: false } })
  g.tokens.set('pat-mei', { ...mei, login: 'mei-harbor' })
  g.comment(repo, 5, kai, '@mei is someone else now')
  const c = g.comment(repo, 5, kai, '@mei-harbor hello')
  await h.read()
  assert.equal((await h.list())[0].login, 'mei-harbor')
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
})

test('settings are checked, and project access goes with the last rule that uses it', async (t) => {
  const { h } = world(t)
  const id = await h.connect(), second = await h.connect('vault-kai')
  await assert.rejects(h.configure(id, { enabled: true, projectId: 'gone' }), /選擇專案/)
  await assert.rejects(h.configure(id, { enabled: true, workflowId: 'gone' }), /工作流程/)
  for (const scope of [repository(99), owner(99), owner(null), { type: 'team', id: 1 }, { type: 'repository', id: '1' }, null, undefined])
    await assert.rejects(h.add(id, scope), /選擇同步對象/)
  await assert.rejects(h.add(id, repository(1), { projectId: undefined, enabled: false }), /選擇專案/)
  await assert.rejects(h.add(id, repository(1), { bots: 'yes' }), /重新選擇開任務/)
  await assert.rejects(h.commands.configure({ id, rule: 'gone', projectId: 'one' }), /重新整理/)
  await assert.rejects(h.commands.configure({ id: 'gone', scopes: [owner(501)], projectId: 'one' }), /重新整理/)
  await assert.rejects(h.configure(id, { enabled: true, triggers: { own: false, mention: false, joined: false, review: false } }), /至少開啟一個/)
  await h.configure(id, { enabled: true })
  await assert.rejects(h.add(id, owner(501)), /已經有規則/)
  await assert.rejects(h.configure(id, { scopes: [repository(1)] }), /不能更改/)
  await h.configure(second, { enabled: true })
  await h.configure(id, { projectId: 'two' })
  assert.deepEqual([...h.access].sort(), ['one', 'two'])
  await h.commands.disconnect({ id: second })
  assert.deepEqual([...h.access], ['two'])
  assert.deepEqual(h.released, ['vault-kai'])
  h.view = false
  await assert.rejects(h.commands.connect({ credential: 'vault-mei' }), /設定 → GitHub/)
})

test('refreshing the repositories shows what the person just allowed on GitHub', async (t) => {
  const { g, h } = world(t)
  const id = await h.connect(h.authorize())
  g.repo(2, 'harbor/crane')
  await h.commands.repositories({ id })
  assert.deepEqual((await h.list())[0].available.map((r) => r.name), ['harbor/crane', 'harbor/ship'])
  g.installed = []
  await h.commands.repositories({ id })
  assert.deepEqual((await h.list())[0].available, [])
})

test('a connection only the person can use is refused, with what to choose instead; a shared one is not', async (t) => {
  const { h } = world(t)
  const mine = h.authorize()
  h.personal.add(mine)
  await assert.rejects(h.connect(mine), /只有你能使用.*專案共用/)
  assert.deepEqual(await h.list(), [])
  assert.deepEqual([h.withdrawn, h.released], [[mine], [mine]])
  h.personal.clear()
  await h.connect(mine)
  assert.equal((await h.list()).length, 1)
})

test('a removed account says it was disconnected, and only a vault item says it was deleted', async (t) => {
  const { h } = world(t)
  const oauth = h.authorize()
  await h.connect(oauth)
  await h.connect('vault-kai')
  h.items.delete(oauth)
  h.items.delete('vault-kai')
  const rows = await h.list()
  assert.deepEqual(rows.map((c) => [c.login, c.kind, c.reauth, c.error]), [
    ['mei', 'oauth', true, '這個 GitHub 帳號的連線已移除，請重新連接。'],
    ['kai-lin', 'token', true, '保管庫項目已刪除，請重新連接或重新選擇。'],
  ])
})

test('the page knows the broker connection to sign in to again, while there is one', async (t) => {
  const { h } = world(t)
  const credential = h.authorize()
  const id = await h.connect(credential)
  const broker = async () => (await h.list()).find((c) => c.id === id).broker
  assert.equal(await broker(), credential)
  h.broker.get(credential).status = 'reauth'
  assert.equal(await broker(), credential)
  h.items.delete(credential)
  assert.equal(await broker(), null)
  await h.connect('vault-mei', id)
  assert.equal(await broker(), null)
})
