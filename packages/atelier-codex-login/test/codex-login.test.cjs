'use strict'

const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const http = require('node:http')
const { test } = require('node:test')
const { activate } = require('../index.cjs')
const manifest = require('../package.json')

const complete = 'account/login/completed'
const startRequest = 'account/login/start'
const cancelRequest = 'account/login/cancel'

class LoginInputError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

function fixture(t, method, responses) {
  const events = new EventEmitter()
  const history = []
  const calls = []
  const homes = []
  let driver
  let notifications
  let stops = 0
  activate({
    accountLogins: {
      registerDriver(id, registered) {
        assert.equal(id, 'codex')
        assert.equal(driver, undefined)
        driver = registered
      }
    }
  })
  const dispatch = (name, ...args) => {
    history.push([name, ...args])
    events.emit(name, ...args)
  }
  const process = driver.start({ home: '/fake-host-lease-home', method }, {
    page: (...args) => dispatch('page', ...args),
    signedIn: () => dispatch('signedIn'),
    ended: () => dispatch('ended')
  }, {
    LoginInputError,
    openRpc(home, callbacks) {
      notifications = callbacks
      homes.push(home)
      return {
        async request(...args) {
          calls.push(args)
          if (args[0] === startRequest) {
            assert.ok(responses.length > 0)
            const value = responses.shift()
            if (value instanceof Error) throw value
            return value
          }
          if (args[0] !== cancelRequest) throw new Error('Unexpected RPC request')
          return {}
        },
        async stop() { stops++ }
      }
    }
  })
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await process.stop()
  }
  t.after(stop)
  return {
    homes, history, calls, stop, stops: () => stops,
    submit: process.submit,
    event: name => once(events, name),
    complete: params => notifications.onNotification(complete, params),
    loseRpc: notifications.onEnd
  }
}

function device(loginId = 'device-1') {
  return { type: 'chatgptDeviceCode', loginId, verificationUrl: 'https://login.example.test/device', userCode: 'ABC-DEFG' }
}

function web(port, id = 'web-1', state = 'state-1') {
  const url = new URL('https://login.example.test/authorize')
  url.searchParams.set('redirect_uri', 'http://localhost:' + port + '/auth/callback')
  url.searchParams.set('state', state)
  return { type: 'chatgpt', loginId: id, authUrl: url.toString() }
}

function paste(response, code = 'mock-login-code', host = 'localhost') {
  const auth = new URL(response.authUrl)
  const callback = new URL(auth.searchParams.get('redirect_uri'))
  callback.hostname = host
  callback.searchParams.set('state', auth.searchParams.get('state'))
  callback.searchParams.set('code', code)
  return callback.toString()
}

async function listen(t, handler) {
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return server.address().port
}

function inputError(code) {
  return error => error instanceof LoginInputError && error.code === code && !error.message.includes('mock-login-code')
}

test('declares a Codex driver and uses a leased device RPC without submitting a code', { timeout: 3000 }, async t => {
  assert.equal(manifest.engines.atelier, '1.6.0')
  assert.deepEqual(manifest.contributes.accountLoginDrivers, ['codex'])
  const response = device()
  const login = fixture(t, 'device', [response])
  assert.deepEqual(await login.event('page'), [{ url: response.verificationUrl, userCode: response.userCode }, undefined])
  assert.deepEqual(login.homes, ['/fake-host-lease-home'])
  assert.throws(() => login.submit('mock-login-code'), inputError('login_takes_no_code'))
  login.complete({ loginId: 'stale', success: true })
  assert.equal(login.history.length, 1)
  login.complete({ loginId: response.loginId, success: true })
  login.complete({ loginId: response.loginId, success: true })
  login.loseRpc()
  await login.stop()
  assert.deepEqual(login.history.map(([name]) => name), ['page', 'signedIn'])
  assert.deepEqual(login.calls, [[startRequest, { type: 'chatgptDeviceCode' }]])
  assert.equal(login.stops(), 1)
})

test('checks the pasted callback before dialing and reads the CLI success page on the same port', { timeout: 3000 }, async t => {
  const visits = []
  let login
  const port = await listen(t, (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    visits.push(url.pathname)
    if (url.pathname === '/auth/callback') {
      assert.equal(request.headers.host, '127.0.0.1:' + port)
      assert.equal(url.searchParams.get('code'), 'mock-login-code')
      response.writeHead(302, { location: '/success' }).end()
    } else {
      login.complete({ loginId: 'web-1', success: true })
      response.end()
    }
  })
  const response = web(port)
  login = fixture(t, 'web', [response])
  assert.throws(() => login.submit('mock-login-code'), inputError('login_not_waiting'))
  assert.deepEqual(await login.event('page'), [{ url: response.authUrl, userCode: null }, undefined])
  const good = paste(response)
  for (const bad of [
    'mock-login-code',
    good.replace('http:', 'https:'),
    good.replace('localhost', 'untrusted.example'),
    good.replace(':' + port, ':1'),
    good.replace('/auth/callback', '/other'),
    good.replace('state-1', 'different-state'),
    good.replace('&code=mock-login-code', ''),
    good.replace('http://', 'http://user@')
  ]) assert.throws(() => login.submit(bad), inputError('login_code_invalid'))
  assert.deepEqual(visits, [])
  const signedIn = login.event('signedIn')
  login.submit(' ' + paste(response, undefined, '127.0.0.1') + '\n')
  await signedIn
  assert.deepEqual(visits, ['/auth/callback', '/success'])
  assert.deepEqual(login.calls, [[startRequest, { type: 'chatgpt' }]])
  assert.throws(() => login.submit(good), inputError('login_not_waiting'))
})

test('replaces a refused web page and ignores redirects off the original loopback port', { timeout: 3000 }, async t => {
  const offPortVisits = []
  const other = await listen(t, (request, response) => {
    offPortVisits.push(request.url)
    response.end()
  })
  let login
  let firstVisitClosed
  const closed = new Promise(resolve => { firstVisitClosed = resolve })
  const port = await listen(t, (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.searchParams.get('code') === 'bad') {
      login.complete({ loginId: 'web-1', success: false, error: 'HTTP 401' })
      response.once('close', firstVisitClosed)
      response.writeHead(302, { location: 'http://127.0.0.1:' + other + '/off-port' }).end()
    } else {
      login.complete({ loginId: 'web-2', success: true })
      response.end()
    }
  })
  const first = web(port)
  const second = web(port, 'web-2', 'state-2')
  login = fixture(t, 'web', [first, second])
  await login.event('page')
  const newPage = login.event('page')
  login.submit(paste(first, 'bad'))
  assert.deepEqual(await newPage, [{ url: second.authUrl, userCode: null }, 'wrong_code'])
  assert.throws(() => login.submit(paste(first)), inputError('login_code_invalid'))
  await closed
  const signedIn = login.event('signedIn')
  login.submit(paste(second))
  await signedIn
  assert.deepEqual(offPortVisits, [])
  assert.deepEqual(login.calls, [[startRequest, { type: 'chatgpt' }], [startRequest, { type: 'chatgpt' }]])
})

test('cancels the failed callback lease before showing a fresh page and cancels an active page on stop', { timeout: 3000 }, async t => {
  const port = await listen(t, request => request.socket.destroy())
  const first = web(port)
  const second = web(port, 'web-2', 'state-2')
  const login = fixture(t, 'web', [first, second])
  await login.event('page')
  const newPage = login.event('page')
  login.submit(paste(first))
  assert.deepEqual(await newPage, [{ url: second.authUrl, userCode: null }, 'failed'])
  await login.stop()
  login.loseRpc()
  assert.deepEqual(login.history.map(([name]) => name), ['page', 'page'])
  assert.deepEqual(login.calls, [
    [startRequest, { type: 'chatgpt' }],
    [cancelRequest, { loginId: 'web-1' }],
    [startRequest, { type: 'chatgpt' }],
    [cancelRequest, { loginId: 'web-2' }, 2000]
  ])
  assert.equal(login.stops(), 1)
})

test('ends once on untrusted RPC page data or early RPC exit', { timeout: 3000 }, async t => {
  const page = web(12345)
  const authorization = new URL(page.authUrl)
  authorization.searchParams.set('redirect_uri', 'http://untrusted.example:12345/auth/callback')
  for (const [method, response] of [
    ['web', { ...page, authUrl: authorization.toString() }],
    ['device', { ...device(), userCode: 'bad\ncode' }],
    ['web', new Error('App server is unavailable')]
  ]) {
    const login = fixture(t, method, [response])
    await login.event('ended')
    login.loseRpc()
    await login.stop()
    assert.deepEqual(login.history, [['ended']])
    assert.equal(login.calls.length, 1)
  }
})
