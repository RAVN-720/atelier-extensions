const assert = require('node:assert/strict')
const { test } = require('node:test')
const { registerReaders } = require('./index.cjs')

const pull = 'https://github.com/Acme/Ship_Tools/pull/81'
const liveHead = 'aB0123456789abcDEF0123456789abcdef012345'
const merge = 'ab'.repeat(20)
const base = 'B12c345'
const response = { state: 'MERGED', url: pull, headRefOid: liveHead, mergeCommit: { oid: merge }, baseRefName: 'feature/delivery' }
const neverRun = () => assert.fail('must reject before calling the transport')

function registeredProvider() {
  let provider
  registerReaders({
    pullRequests: { registerStatusProvider() {} }, features: { register() {} }, deployments: { helpers: {}, registerVerifier() {} },
    publication: { registerProvider(name, value) {
    assert.equal(name, 'github')
    assert.equal(provider, undefined)
    provider = value
  } } })
  assert.equal(typeof provider?.readPullRequest, 'function')
  assert.equal(typeof provider?.compareCommits, 'function')
  return provider
}
const { readPullRequest, compareCommits } = registeredProvider()

for (const [caseName, fields, cliFields, normalized] of [
  ['mentioned Review PR', ['state', 'url'], 'state,url', { state: 'MERGED', url: pull }],
  ['pending companion PR', ['state', 'headSha', 'baseBranch', 'url'], 'state,headRefOid,baseRefName,url',
    { state: 'MERGED', headSha: liveHead, baseBranch: response.baseRefName, url: pull }],
  ['merge gate', ['state', 'headSha', 'url'], 'state,headRefOid,url', { state: 'MERGED', headSha: liveHead, url: pull }],
  ['normal publication and operator resolution', ['state', 'mergeSha', 'baseBranch', 'url'], 'state,mergeCommit,baseRefName,url',
    { state: 'MERGED', mergeSha: merge, baseBranch: response.baseRefName, url: pull }],
  ['human merge', ['state', 'mergeSha', 'baseBranch', 'url', 'headSha'], 'state,mergeCommit,baseRefName,url,headRefOid',
    { state: 'MERGED', mergeSha: merge, baseBranch: response.baseRefName, url: pull, headSha: liveHead }]
]) {
  test(`reads ${caseName} with the existing CLI argument order and projected fields`, async () => {
    const calls = []
    const result = await readPullRequest({ url: pull, fields, async run(args) {
      calls.push(args)
      return JSON.stringify({ ...response, unrelated: 'incomplete extension field' })
    } })
    assert.deepEqual(calls, [['pr', 'view', pull, '--json', cliFields]])
    assert.deepEqual(result, normalized)
  })
}

test('keeps an OPEN PR readable when optional merge or head evidence is missing', async () => {
  const result = await readPullRequest({
    url: pull,
    fields: ['state', 'headSha', 'mergeSha', 'baseBranch', 'url'],
    run: async () => JSON.stringify({ state: 'OPEN', url: pull, mergeCommit: null, baseRefName: 'main', headRefOid: null })
  })
  assert.deepEqual(result, { state: 'OPEN', url: pull, baseBranch: 'main' })
})

test('keeps release-level identity and SHA checks for the caller', async () => {
  const differentPull = 'https://github.com/Acme/Other/pull/2'
  const result = await readPullRequest({
    url: pull,
    fields: ['state', 'headSha', 'mergeSha', 'baseBranch', 'url'],
    run: async () => JSON.stringify({ state: 'CLOSED', url: differentPull, headRefOid: 'invalid', mergeCommit: {}, baseRefName: '-bad-ref' })
  })
  assert.deepEqual(result, { state: 'CLOSED', url: differentPull, headSha: 'invalid', baseBranch: '-bad-ref' })
})

test('rejects non-GitHub and unsafe PR addresses before making a transport call', async () => {
  for (const url of [
    '', 'http://github.com/Acme/Ship_Tools/pull/81', 'https://github.com.example.invalid/Acme/r/pull/9',
    'https://fixture@github.com/Acme/r/pull/9', 'https://github.com/Acme/r/pull/0',
    'https://github.com/Acme/r/pull/9?query=1', 'https://github.com/Acme/r/pull/9#comment',
    'https://github.com/Acme/r/pull/9/', 'https://github.com/Acme/../pull/9', pull + '\n'
  ]) {
    await assert.rejects(readPullRequest({ url, fields: ['state'], run: neverRun }), { message: 'Invalid GitHub pull request URL' })
  }
})

test('rejects unknown, empty, or ambiguous field selection before making a transport call', async () => {
  for (const fields of [[], ['url'], ['state', 'state'], ['state', 'unsupported'], ['state', '__proto__'], 'state,url']) {
    await assert.rejects(readPullRequest({ url: pull, fields, run: neverRun }), { message: 'Invalid GitHub pull request fields' })
  }
})

for (const [caseName, stdout, fields] of [
  ['unparseable output', 'fixture-secret-not-json', ['state']],
  ['a non-object payload', '["fixture-secret"]', ['state']],
  ['an absent state', '{"url":"fixture-secret"}', ['state']],
  ['an unknown state', '{"state":"fixture-secret"}', ['state']],
  ['a non-string optional head', '{"state":"OPEN","headRefOid":42}', ['state', 'headSha']],
  ['a malformed merge object', '{"state":"MERGED","mergeCommit":"fixture-secret"}', ['state', 'mergeSha']],
  ['a malformed merge SHA', '{"state":"MERGED","mergeCommit":{"oid":4}}', ['state', 'mergeSha']]
]) {
  test(`returns a stable PR read error for ${caseName}`, async () => {
    await assert.rejects(readPullRequest({ url: pull, fields, run: async () => stdout }), {
      message: 'Invalid GitHub pull request response'
    })
  })
}

for (const [repository, status, ahead] of [
  ['Acme/Ship_Tools', 'ahead', 4],
  ['github.com/Acme/Ship_Tools', 'diverged', 2],
  ['Acme/Ship_Tools', 'behind', 0],
  ['GitHub.COM/Acme/Ship_Tools', 'identical', 0]
]) {
  test(`reads ${status} comparison evidence without changing the repo or SHA casing`, async () => {
    const calls = []
    const result = await compareCommits({ repository, baseSha: base, headSha: liveHead, async run(args) {
      calls.push(args)
      return JSON.stringify({ status, ahead, unrelated: 1 })
    } })
    assert.deepEqual(calls, [['api', `repos/Acme/Ship_Tools/compare/${base}...${liveHead}`, '--jq', '{status: .status, ahead: .ahead_by}']])
    assert.deepEqual(result, { status, ahead })
  })
}

test('rejects repository paths outside the exact GitHub owner and repo pair', async () => {
  for (const repository of ['https://github.com/Acme/r', 'wrong.example/Acme/r', 'Acme/r/', 'Acme/r/issues', 'Acme/..', 'Acme/r?token=x', 'Acme/r\n']) {
    await assert.rejects(compareCommits({ repository, baseSha: base, headSha: liveHead, run: neverRun }),
      { message: 'Invalid GitHub repository' })
  }
})

test('requires the reviewed SHA and a full hexadecimal live head', async () => {
  for (const [baseSha, headSha] of [
    ['a'.repeat(6), liveHead],
    ['a'.repeat(41), liveHead],
    ['main', liveHead],
    ['refs/heads/main', liveHead],
    [base, liveHead.slice(1)],
    [base, liveHead + '\n'],
    [base, liveHead.slice(1) + 'g']
  ]) {
    await assert.rejects(compareCommits({ repository: 'Acme/Ship_Tools', baseSha, headSha, run: neverRun }),
      { message: 'Invalid GitHub comparison commit' })
  }
})

for (const [caseName, stdout] of [
  ['unparseable output', 'fixture-secret-not-json'],
  ['a non-object body', 'null'],
  ['an unknown comparison state', '{"status":"fixture-secret","ahead":1}'],
  ['a missing ahead count', '{"status":"ahead"}'],
  ['a negative ahead count', '{"status":"behind","ahead":-1}'],
  ['a non-integer ahead count', '{"status":"ahead","ahead":0.25}'],
  ['an unsafe integer', '{"status":"ahead","ahead":9007199254740992}'],
  ['a non-numeric ahead count', '{"status":"behind","ahead":"0"}']
]) {
  test(`returns a stable comparison error for ${caseName}`, async () => {
    await assert.rejects(compareCommits({
      repository: 'Acme/Ship_Tools', baseSha: base, headSha: liveHead, run: async () => stdout
    }), { message: 'Invalid GitHub comparison response' })
  })
}

test('propagates host transport and cancellation errors by identity', async () => {
  const errors = [Object.assign(new Error('fixture host rate limit'), { rateLimited: true, retryAfterMs: 1_000 }),
    new DOMException('fixture host timeout', 'TimeoutError')]
  for (const expected of errors) {
    const run = async () => { throw expected }
    await assert.rejects(readPullRequest({ url: pull, fields: ['state'], run }), actual => actual === expected)
    await assert.rejects(compareCommits({ repository: 'Acme/Ship_Tools', baseSha: base, headSha: liveHead, run }), actual => actual === expected)
  }
})

// Migrated from core repository-deployment-proof tests: cursor restart/head invalidation.
test('resumes interrupted pagination and invalidates pages when the first page changes', async () => {
  const pages = new Map(), calls = []
  let changed = false, remaining = 2
  const reader = () => registeredProvider().createEvidenceReader({ repository: 'github.com/acme/app',
    cache: { read: key => pages.get(key), write: (key, page) => pages.set(key, page) },
    digest: JSON.stringify, invalid: message => new Error(message),
    async run(args) {
      if (!remaining--) throw new Error('budget')
      const page = Number(new URL(`https://api.github.com/${args[1]}`).searchParams.get('page'))
      calls.push(page)
      return JSON.stringify(page < 4 ? Array.from({ length: 100 }, () => ({ state: changed ? 'failure' : 'success' })) : [])
    }
  })
  await assert.rejects(reader().list('commits/abc/statuses'), /budget/)
  assert.equal(pages.get('commits/abc/statuses').nextPage, 3)
  remaining = 4
  const recovered = await reader().list('commits/abc/statuses')
  assert.equal(recovered.length, 300)
  assert.deepEqual(calls, [1, 2, 1, 3, 4])
  changed = true; remaining = 4; calls.length = 0
  const fresh = await reader().list('commits/abc/statuses')
  assert.ok(fresh.every(row => row.state === 'failure'))
  assert.deepEqual(calls, [1, 2, 3, 4])
})

for (const path of ['../other', 'https://evil.example', '/repos/other', '%2e%2e/other']) {
  test(`rejects evidence path outside bound repository: ${path}`, async () => {
    const reader = registeredProvider().createEvidenceReader({ repository: 'github.com/acme/app',
      cache: {}, digest: JSON.stringify, invalid: message => new Error(message), run: neverRun })
    await assert.rejects(reader.api(path))
  })
}

for (const [detail, expected] of [
  ['HTTP 429 retry-after: 12', { kind: 'rate_limited', retryAfterMs: 12000 }],
  ['secondary rate limit', { kind: 'rate_limited' }],
  ['HTTP 401', { kind: 'unauthorized' }],
  ['unexpected network error', undefined]
]) {
  test(`classifies command failure without returning raw error: ${detail}`, () => {
    assert.deepEqual(registeredProvider().classifyCommandError({ stderr: detail }), expected)
  })
}
