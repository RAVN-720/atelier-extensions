const START_TIMEOUT_MS = 60_000
// The CLI's 30-second exchange can be followed by storing the login.
const EXCHANGE_TIMEOUT_MS = 120_000
const PAGE_HOST = /(?:^|\.)(?:claude\.com|claude\.ai|anthropic\.com)$/
const WRONG_CODE = /\b40[01]\b|invalid authorization code/i

/** The page shows code#state, and the address of that page carries the same values. */
function claudeCode(pasted, pageUrl, LoginInputError) {
  const page = new URL(pageUrl)
  const value = pasted.trim()
  let code = null
  let state = null
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (url.host === new URL(page.searchParams.get('redirect_uri') ?? '').host) {
        code = url.searchParams.get('code')
        state = url.searchParams.get('state')
      }
    } catch { /* Fall through to validation for malformed addresses. */ }
  } else {
    const match = /^([A-Za-z0-9._~-]+)#([A-Za-z0-9._~-]+)$/.exec(value)
    if (match) [, code, state] = match
  }
  if (!code || !state) throw new LoginInputError('代碼不完整，請複製頁面上的整段代碼。', 'login_code_invalid')
  if (state !== page.searchParams.get('state')) {
    throw new LoginInputError('這段代碼屬於另一次登入，請用目前的授權頁重新取得。', 'login_code_other')
  }
  return { code, state }
}

function startClaudeLogin({ home }, events, services) {
  let url = null
  let over = false
  const end = () => {
    if (over) return
    over = true
    events.ended()
  }
  const control = services.openRpc(home, { onEnd: end })
  const open = async refused => {
    url = null
    try {
      const { manualUrl } = await control.request('claude_authenticate', { loginWithClaudeAi: true })
      const page = new URL(manualUrl ?? '')
      if (page.protocol !== 'https:' || !PAGE_HOST.test(page.hostname) || !page.searchParams.get('state')) {
        throw new Error('Claude returned no sign-in page')
      }
      url = page.href
      if (!over) events.page({ url, userCode: null }, refused)
    } catch {
      end()
    }
  }
  control.request('initialize', undefined, START_TIMEOUT_MS).then(() => open(), end)
  return {
    submit: pasted => {
      if (!url) throw new services.LoginInputError('授權頁還沒準備好。', 'login_not_waiting')
      const { code, state } = claudeCode(pasted, url, services.LoginInputError)
      control.request('claude_oauth_callback', { authorizationCode: code, state }, EXCHANGE_TIMEOUT_MS).then(
        () => {
          if (over) return
          over = true
          events.signedIn()
        },
        error => {
          // After a refused code the CLI requires a fresh page. A missing reply ends the session.
          if (!services.isRefusal?.(error)) end()
          else if (!over) void open(services.isRefusal(error, WRONG_CODE) ? 'wrong_code' : 'failed')
        }
      )
    },
    stop: (graceMs, keep) => {
      over = true
      return control.stop(graceMs, keep)
    }
  }
}

function activate(context) {
  context.accountLogins.registerDriver('claude', { start: startClaudeLogin })
}

module.exports = { activate }
