const assert = require('node:assert/strict')
const { setImmediate: settle } = require('node:timers/promises')
const { it } = require('node:test')
const { activate } = require('./index.cjs')

const callback = 'https://platform.claude.com/oauth/code/callback'
const code = 'fixture-code._~-'
function authorization(state, base = 'https://claude.com/cai/oauth/authorize') {
  const url = new URL(base)
  url.searchParams.set('redirect_uri', callback)
  if (state) url.searchParams.set('state', state)
  return { manualUrl: url.href }
}

class LoginInputError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((success, failure) => {
    resolve = success
    reject = failure
  })
  return { promise, resolve, reject }
}

function fixture({ home = null, answers = [], classifier = true } = {}) {
  const requests = []
  const events = []
  const stops = []
  const opens = []
  const privateReasons = new WeakMap()
  const refusal = reason => {
    const error = new Error('CLI refused the request')
    privateReasons.set(error, reason)
    return error
  }
  const classification = []
  let driver
  activate({ accountLogins: { registerDriver(name, value) {
    assert.equal(name, 'claude')
    assert.equal(driver, undefined)
    driver = value
  } } })
  assert.deepEqual(opens, [])
  const process = driver.start({ home, method: 'code' }, {
    page: (page, refused) => events.push({ page, refused }),
    ended: () => events.push('ended'),
    signedIn: () => events.push('signedIn')
  }, {
    LoginInputError,
    openRpc(here, callbacks) {
      opens.push({ here, callbacks })
      return {
        request(...args) {
          requests.push(args)
          assert.ok(answers.length, 'unexpected RPC request')
          return answers.shift().promise
        },
        async stop(...args) {
          stops.push(args)
        }
      }
    },
    ...(classifier ? { isRefusal(error, pattern) {
      classification.push({ error, pattern })
      const reason = privateReasons.get(error)
      return reason !== undefined && (pattern === undefined || pattern.test(reason))
    } } : {})
  })
  assert.deepEqual(opens.map(({ here }) => here), [home])
  return { process, requests, events, stops, refusal, classification, end: opens[0].callbacks.onEnd }
}

function codeError(expected) {
  return error => error instanceof LoginInputError &&
    error.code === expected && !error.message.includes(code)
}

it('opens the default account without a named home and applies the legacy request timeouts', async () => {
  const initialized = deferred()
  const page = deferred()
  const exchange = deferred()
  const { process, requests, events, end } = fixture({ answers: [initialized, page, exchange] })

  assert.deepEqual(requests, [['initialize', undefined, 60_000]])
  assert.throws(() => process.submit(code), codeError('login_not_waiting'))
  initialized.resolve({})
  await settle()
  assert.deepEqual(requests[1], ['claude_authenticate', { loginWithClaudeAi: true }])
  assert.throws(() => process.submit(code), codeError('login_not_waiting'))

  page.resolve({ ...authorization('state-1'), automaticUrl: 'https://ignored.example.invalid/' })
  await settle()
  assert.deepEqual(events, [{ page: { url: authorization('state-1').manualUrl, userCode: null }, refused: undefined }])

  assert.equal(process.submit(`  ${code}#state-1\n`), undefined)
  assert.deepEqual(requests[2], ['claude_oauth_callback', { authorizationCode: code, state: 'state-1' }, 120_000])
  exchange.resolve({ ignored: true })
  await settle()
  end()
  assert.deepEqual(events.slice(1), ['signedIn'])
})

it('keeps the account home and URL-decodes a callback for the declared HTTPS host', async () => {
  const initialized = deferred()
  const page = deferred()
  const exchange = deferred()
  const home = '/fixture/claude-account'
  const { process, requests } = fixture({ home, answers: [initialized, page, exchange] })
  initialized.resolve({})
  page.resolve(authorization('value-2', 'https://auth.anthropic.com/authorize'))
  await settle()
  process.submit(callback + '?code=fake%2Bcode%2Fvalue&state=value-2')
  assert.deepEqual(requests[2], ['claude_oauth_callback', { authorizationCode: 'fake+code/value', state: 'value-2' }, 120_000])
  exchange.resolve({})
  await settle()
})

it('rejects malformed codes, old state and callback hosts without forwarding the input', async () => {
  const initialized = deferred()
  const page = deferred()
  const { process, requests } = fixture({ answers: [initialized, page] })
  initialized.resolve({})
  page.resolve(authorization('state-1', 'https://claude.ai/authorize'))
  await settle()
  for (const value of [
    '', code, `${code}#`, `${code} #state-1`, 'https://[invalid',
    `https://platform.claude.com.example.invalid/callback?code=${code}&state=state-1`,
    `https://platform.claude.com:444/callback?code=${code}&state=state-1`,
    `http://platform.claude.com/callback?code=${code}&state=state-1`,
    callback + `?code=${code}`
  ]) assert.throws(() => process.submit(value), codeError('login_code_invalid'))

  assert.throws(() => process.submit(`${code}#old-state`), codeError('login_code_other'))
  assert.throws(() => process.submit(callback + `?code=${code}&state=old-state`), codeError('login_code_other'))
  assert.equal(requests.length, 2)
})

it('ends for an absent or unsafe authorization page', async () => {
  for (const auth of [
    {}, { manualUrl: 'not a URL' }, authorization(null),
    authorization('state-1', 'http://claude.com/authorize'),
    authorization('state-1', 'https://claude.com.example.invalid/authorize'),
    authorization('state-1', 'https://fakeclaude.com/authorize')
  ]) {
    const initialized = deferred()
    const page = deferred()
    const { process, events, end } = fixture({ answers: [initialized, page] })
    initialized.resolve({})
    page.resolve(auth)
    await settle()
    end()
    assert.deepEqual(events, ['ended'])
    assert.throws(() => process.submit(code), codeError('login_not_waiting'))
  }
})

for (const [reason, expected] of [
  ['Request failed with status code 400', 'wrong_code'],
  ['Request failed with status code 401', 'wrong_code'],
  ['Invalid Authorization Code', 'wrong_code'],
  ['Host lookup failed', 'failed'],
  ['Opaque identifier 4012', 'failed']
]) {
  it(`reopens the authorization page after a refusal classified as ${expected} (${reason})`, async () => {
    const initialized = deferred()
    const firstPage = deferred()
    const firstExchange = deferred()
    const replacementPage = deferred()
    const retry = deferred()
    const { process, requests, events, refusal, classification } = fixture({ answers: [initialized, firstPage, firstExchange, replacementPage, retry] })
    initialized.resolve({})
    firstPage.resolve(authorization('state-1'))
    await settle()

    process.submit(code + '#state-1')
    const error = refusal(reason)
    firstExchange.reject(error)
    await settle()
    assert.equal(classification.length, 2)
    assert.equal(classification[0].error, error)
    assert.equal(classification[0].pattern, undefined)
    assert.ok(classification[1].pattern instanceof RegExp)
    assert.deepEqual(requests[3], ['claude_authenticate', { loginWithClaudeAi: true }])
    assert.throws(() => process.submit(code + '#state-1'), codeError('login_not_waiting'))

    replacementPage.resolve(authorization('state-2'))
    await settle()
    assert.deepEqual(events[1], { page: { url: authorization('state-2').manualUrl, userCode: null }, refused: expected })
    assert.throws(() => process.submit(code + '#state-1'), codeError('login_code_other'))
    process.submit(code + '#state-2')
    retry.resolve({})
    await settle()
    assert.equal(events.at(-1), 'signedIn')
  })
}

it('ends on a timeout without treating an unclassified error as a refusal', async () => {
  for (const classifier of [true, false]) {
    const initialized = deferred()
    const page = deferred()
    const exchange = deferred()
    const { process, requests, events, end } = fixture({ answers: [initialized, page, exchange], classifier })
    initialized.resolve({})
    page.resolve(authorization('state-1'))
    await settle()
    process.submit(code + '#state-1')
    exchange.reject(new Error('request timed out with fixture identifier 401'))
    await settle()
    end()
    assert.deepEqual(events.slice(1), ['ended'])
    assert.equal(requests.length, 3)
  }
})

it('emits one end when initialization fails and the host session closes', async () => {
  const initialized = deferred()
  const { requests, events, end } = fixture({ answers: [initialized] })
  initialized.reject(new Error('initialize failed'))
  end()
  await settle()
  assert.deepEqual(events, ['ended'])
  assert.equal(requests.length, 1)
})

it('forwards shutdown grace and keep and suppresses late close and sign-in events', async () => {
  const initialized = deferred()
  const page = deferred()
  const exchange = deferred()
  const { process, events, stops, end } = fixture({ answers: [initialized, page, exchange] })
  initialized.resolve({})
  page.resolve(authorization('state-1'))
  await settle()
  process.submit(code + '#state-1')

  await process.stop(4000, true)
  assert.deepEqual(stops, [[4000, true]])
  end()
  exchange.resolve({})
  await settle()
  assert.equal(events.length, 1)
})
