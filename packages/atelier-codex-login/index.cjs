'use strict'

const http = require('node:http')

const CALLBACK_TIMEOUT_MS = 30_000
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

function isLoopback(u) {
  return u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname) && !u.username && !u.password
}

/** Read the browser's final address only if it belongs to this sign-in. */
function codexCallback(pasted, authUrl, LoginInputError) {
  const invalid = message => new LoginInputError(message, 'login_code_invalid')
  const authorize = new URL(authUrl)
  const callback = new URL(authorize.searchParams.get('redirect_uri') ?? '')
  let url
  try {
    url = new URL(pasted.trim())
  } catch {
    throw invalid('請貼上瀏覽器最後停住的完整網址。')
  }
  if (!isLoopback(url) || url.port !== callback.port || url.pathname !== callback.pathname) {
    throw invalid('請貼上以 ' + callback.origin + callback.pathname + ' 開頭的網址。')
  }
  const state = authorize.searchParams.get('state')
  if (!state || url.searchParams.get('state') !== state) {
    throw invalid('這個網址屬於另一次登入，請用目前的授權頁重新登入。')
  }
  if (!url.searchParams.get('code')) throw invalid('網址裡沒有登入代碼，請在授權頁完成登入後再複製。')
  return url
}

/** The CLI may wait until its sign-in result page is read. */
function visitCallback(url, hops = 3) {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error('The sign-in server did not answer'))
    const request = http.get({
      host: '127.0.0.1',
      port: url.port,
      path: url.pathname + url.search,
      headers: { host: url.host },
      timeout: CALLBACK_TIMEOUT_MS
    }, response => {
      response.once('error', failed)
      response.once('end', () => {
        const { location } = response.headers
        let next
        if (location && hops > 0) {
          try { next = new URL(location, url) } catch { /* An invalid Location ends the visit. */ }
        }
        if (next && isLoopback(next) && next.port === url.port) {
          visitCallback(next, hops - 1).then(resolve, reject)
        } else resolve()
      })
      response.resume()
    })
    request.once('timeout', () => request.destroy(new Error('timeout')))
    request.once('error', failed)
  })
}

function startPage(response) {
  const device = response?.type === 'chatgptDeviceCode'
  if ((!device && response?.type !== 'chatgpt') || typeof response.loginId !== 'string') {
    throw new Error('Codex returned no sign-in page')
  }
  const url = device ? response.verificationUrl : response.authUrl
  const authorization = new URL(url)
  if (authorization.protocol !== 'https:') throw new Error('Codex returned no sign-in page')
  if (device && (typeof response.userCode !== 'string' || !/^[A-Z0-9-]{4,32}$/i.test(response.userCode))) {
    throw new Error('Codex returned no code')
  }
  if (!device) {
    const callback = new URL(authorization.searchParams.get('redirect_uri') ?? '')
    if (!isLoopback(callback)) throw new Error('Codex returned an unknown callback')
  }
  return { loginId: response.loginId, url, userCode: device ? response.userCode : null }
}

function start({ home, method }, events, { openRpc, LoginInputError }) {
  let page = null
  let answered = false
  let over = false

  function end() {
    if (over) return
    over = true
    events.ended()
  }

  const server = openRpc(home, {
    onNotification(name, params) {
      if (name !== 'account/login/completed' || !page || params?.loginId !== page.loginId || over) return
      if (params.success === true) {
        over = true
        events.signedIn()
      } else if (answered) {
        open(/\b40[0-9]\b/.test(String(params.error)) ? 'wrong_code' : 'failed')
      } else end()
    },
    onEnd: end
  })

  function open(refused) {
    page = null
    answered = false
    server.request('account/login/start', { type: method === 'device' ? 'chatgptDeviceCode' : 'chatgpt' })
      .then(response => {
        if (over) return
        page = startPage(response)
        events.page({ url: page.url, userCode: page.userCode }, refused)
      })
      .catch(end)
  }

  open()
  return {
    submit(code) {
      if (method === 'device') throw new LoginInputError('請在授權頁輸入代碼，這裡不用貼。', 'login_takes_no_code')
      if (over || !page) throw new LoginInputError('授權頁還沒準備好。', 'login_not_waiting')
      const { loginId } = page
      const url = codexCallback(code, page.url, LoginInputError)
      answered = true
      visitCallback(url).catch(() => {
        if (over || page?.loginId !== loginId) return
        void server.request('account/login/cancel', { loginId }).catch(() => {})
        open('failed')
      })
    },
    async stop() {
      const activePage = !over && page
      over = true
      if (activePage) await server.request('account/login/cancel', { loginId: activePage.loginId }, 2_000).catch(() => {})
      await server.stop()
    }
  }
}

module.exports.activate = function activate(context) {
  context.accountLogins.registerDriver('codex', { start })
}
