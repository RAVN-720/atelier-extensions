// @vitest-environment node
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ launch: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.launch }))
import { openVerifiedChromeTab, privateWebsiteLogin } from '@atelier-main/website-login-browser'
import { ValidationError } from '@atelier-main/validation'
import { websiteLoginDriver } from '../dist/index.cjs'
vi.mock('@atelier-main/website-login-feature', () => ({ websiteLoginDriver: () => websiteLoginDriver }))
const input = { origin: 'https://example.com', profileEmail: 'samlower@mail.example', username: 'FAKE_ACCOUNT_ONLY', password: 'FAKE_PASSWORD_ONLY', loginUrl: 'https://example.com/login', usernameSelector: '#email', passwordSelector: '#password', submitSelector: '#submit' }
const initialBrowser = { pid: 123, started: 'Fri Nov 13 15:29:58 2026' }
const nextBrowser = { pid: 124, started: 'Fri Nov 13 16:29:58 2026' }
const form = '<form><input id=email name=email type=email><input id=password name=password type=password><button id=submit type=submit>Sign in</button></form>'
type Request = { protocol: number; id: number; operation: string; native_operation?: string; javascript?: string; replay?: string; browser?: typeof initialBrowser; window_id?: number; tab_id?: number; lease_id?: string; previous_tab_id?: number; profile_email?: string }
type Reply = { value?: unknown; error?: { code: string; message?: string }; browser?: typeof initialBrowser | null; recovered?: boolean; protocol?: number; id?: number }
let requests: Request[]
let children: ReturnType<typeof transport>[]
let handler: (request: Request) => Reply | undefined
let dom: JSDOM | undefined
let generation: typeof initialBrowser
function transport() {
  const child = new EventEmitter() as EventEmitter & { stdin: Writable; stdout: PassThrough; stderr: PassThrough; kill: ReturnType<typeof vi.fn>; exited: boolean; exit: () => void }
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exited = false
  child.exit = () => {
    if (child.exited) return
    child.exited = true; child.stdout.end(); child.stderr.end(); child.emit('exit', 0); child.emit('close', 0)
  }
  child.kill = vi.fn(() => { queueMicrotask(child.exit); return true })
  child.stdin = new Writable({
    write(chunk, _encoding, done) {
      const request: Request = JSON.parse(String(chunk).trim())
      requests.push(request)
      const reply = handler(request)
      if (reply) queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: 1, id: request.id, ok: !reply.error, browser: generation, ...reply }) + '\n'))
      done()
    },
    final(done) { done(); queueMicrotask(child.exit) }
  })
  return child
}
function page(html = form, url = input.loginUrl) {
  dom = new JSDOM(html, { url, runScripts: 'outside-only' })
  dom.window.HTMLInputElement.prototype.getClientRects = () => ({ length: 1 }) as DOMRectList
  // jsdom does not expose the browser's formAction property.
  Object.defineProperty(dom.window.HTMLButtonElement.prototype, 'formAction', { get() { return (this as HTMLButtonElement).getAttribute('formaction') ?? '' }, configurable: true })
  dom.window.document.querySelector('form')?.addEventListener('submit', event => event.preventDefault())
  handler = request => {
    if (request.operation === 'open-verified') return { value: { window_id: generation.pid, tab_id: generation.pid + 1, url: 'file:///fixture-marker.html', lease_id: 'fixture-lease' } }
    if (request.operation === 'native') {
      expect(request.browser).toEqual(generation)
      expect(request.window_id).toBe(generation.pid)
      expect(request.tab_id).toBe(generation.pid + 1)
      if (request.native_operation === 'execute') return { value: String(dom!.window.eval(request.javascript!)) }
      return { value: true }
    }
    return { value: [] }
  }
  return dom
}
const submits = () => requests.filter(request => request.javascript?.includes(input.password))
beforeEach(() => {
  vi.clearAllMocks(); requests = []; children = []; generation = initialBrowser
  mocks.launch.mockImplementation(() => { const child = transport(); children.push(child); return child })
  page()
})
afterEach(() => { dom?.window.close(); vi.useRealTimers() })
describe('private browser login through its whole shared daily session', () => {
  it('uses one broker and stdin-only credentials, validates controls, and ends the lock session', async () => {
    let submitted: FormData | undefined
    dom!.window.document.querySelector('form')!.addEventListener('submit', event => { submitted = new dom!.window.FormData(event.target as HTMLFormElement) as unknown as FormData })
    await expect(privateWebsiteLogin(input)).resolves.toEqual({ submitted: true })
    expect(mocks.launch).toHaveBeenCalledExactlyOnceWith(join(homedir(), '.local/bin/agent-browser'), ['daily-session'], { stdio: ['pipe', 'pipe', 'pipe'] })
    expect(JSON.stringify(mocks.launch.mock.calls)).not.toContain(input.password)
    expect(JSON.stringify(mocks.launch.mock.calls)).not.toContain(input.username)
    expect(requests[0]).toMatchObject({ protocol: 1, operation: 'open-verified', profile_email: input.profileEmail })
    expect(submits()).toHaveLength(1)
    expect(submits()[0].replay).toBe('never')
    expect(submitted?.get('email')).toBe(input.username)
    expect(submitted?.get('password')).toBe(input.password)
    expect((dom!.window.document.querySelector('#email') as HTMLInputElement).type).toBe('password')
    expect(requests.at(-1)?.operation).toBe('finish')
    expect(children.every(child => child.exited)).toBe(true)
  })
  it('finishes a standalone verified open without discarding its durable lease', async () => {
    await expect(openVerifiedChromeTab(input.profileEmail)).resolves.toEqual({ windowId: '123', tabId: '124', url: 'file:///fixture-marker.html', browser: initialBrowser, leaseId: 'fixture-lease' })
    expect(requests.map(request => request.operation)).toEqual(['open-verified', 'finish'])
    expect(children[0].exited).toBe(true)
  })
  it.each(['daily_busy', 'daily_recovery_failed', 'daily_restore_incomplete', 'unavailable', 'changed'])('stops before credential transfer when profile binding fails: %s', async code => {
    handler = request => request.operation === 'finish' ? { value: true } : { error: { code, message: 'private diagnostic must not escape' } }
    await expect(privateWebsiteLogin(input)).rejects.toMatchObject({ code })
    expect(submits()).toHaveLength(0)
    expect(children[0].exited).toBe(true)
  })
  it.each(['javascript-disabled', 'automation-denied', 'chrome-updated', 'daily_recovery_failed', 'daily_restore_incomplete', 'unexpected-output'])('preserves preflight cause and does not navigate: %s', async code => {
    const original = handler
    handler = request => request.javascript?.includes('atelier-login-javascript-check')
      ? code === 'unexpected-output' ? { value: 'unexpected' } : { error: { code } } : original(request)
    const failure = await privateWebsiteLogin(input).catch(error => error)
    expect(failure).toBeInstanceOf(code === 'javascript-disabled' ? ValidationError : Error)
    if (code !== 'javascript-disabled' && code !== 'unexpected-output') expect(failure.code).toBe(code)
    expect(requests.some(request => request.native_operation === 'navigate')).toBe(false)
    expect(submits()).toHaveLength(0)
    expect(children[0].exited).toBe(true)
  })
  it.each(['preflight', 'navigation', 'readiness'])('rebinds after recovery once before %s and repeats permission/origin checks', async phase => {
    const original = handler
    let recovered = false
    handler = request => {
      const target = phase === 'navigation' ? request.native_operation === 'navigate'
        : phase === 'preflight' ? request.javascript?.includes('atelier-login-javascript-check')
          : request.javascript?.includes("return 'ready'")
      if (!recovered && target) { recovered = true; generation = nextBrowser; return { recovered: true, error: { code: 'daily_binding_changed' } } }
      return original(request)
    }
    await expect(privateWebsiteLogin(input)).resolves.toEqual({ submitted: true })
    expect(requests.filter(request => request.operation === 'open-verified')).toEqual([
      expect.objectContaining({ profile_email: input.profileEmail }), expect.objectContaining({ profile_email: input.profileEmail, lease_id: 'fixture-lease', previous_tab_id: 124, previous_browser: initialBrowser })
    ])
    expect(requests.filter(request => request.javascript?.includes('atelier-login-javascript-check'))).toHaveLength(2)
    expect(submits()).toHaveLength(1)
    expect(submits()[0].browser).toEqual(nextBrowser)
    expect(mocks.launch).toHaveBeenCalledOnce()
  })
  it('does not retry preparation twice or fill credentials after another generation change', async () => {
    const original = handler
    handler = request => request.javascript?.includes('atelier-login-javascript-check') ? { error: { code: 'daily_binding_changed' } } : original(request)
    await expect(privateWebsiteLogin(input)).rejects.toMatchObject({ code: 'daily_binding_changed' })
    expect(requests.filter(request => request.operation === 'open-verified')).toHaveLength(2)
    expect(submits()).toHaveLength(0)
  })
  it.each(['submission_outcome_unknown', 'unavailable', 'eof', 'recovered', 'generation-change', 'invalid-result', 'invalid-string'])('never resubmits a credential command with an uncertain result: %s', async mode => {
    const original = handler
    handler = request => {
      if (!request.javascript?.includes(input.password)) return original(request)
      if (mode === 'eof') { queueMicrotask(() => children[0].exit()); return undefined }
      if (mode === 'recovered') return { recovered: true, value: 'submitted', browser: nextBrowser }
      if (mode === 'generation-change') return { value: 'submitted', browser: nextBrowser }
      if (mode === 'invalid-result') return { value: null }
      if (mode === 'invalid-string') return { value: 'unexpected' }
      return { error: { code: mode } }
    }
    await expect(privateWebsiteLogin(input)).rejects.toMatchObject({ code: 'submission_outcome_unknown' })
    expect(submits()).toHaveLength(1)
    expect(requests.filter(request => request.operation === 'open-verified')).toHaveLength(1)
    expect(children[0].exited).toBe(true)
  })
  it.each([
    ['a live session redirected away from login', 'https://example.com/sign-in', '<main>Dashboard</main>', { submitted: false, alreadySignedIn: true, path: '/login' }],
    ['login fields are absent', input.loginUrl, '<main>Loading</main>', '登入欄位尚未出現'],
    ['another step has a password', 'https://example.com/sign-in', '<input type=password>', '登入欄位尚未出現']
  ])('fills nothing when %s', async (_label, loginUrl, html, expected) => {
    vi.useFakeTimers()
    dom!.window.close(); page(html, input.loginUrl)
    const login = privateWebsiteLogin({ ...input, loginUrl })
    const settled = typeof expected === 'string' ? expect(login).rejects.toThrow(expected) : expect(login).resolves.toEqual(expected)
    await vi.runAllTimersAsync(); await settled
    expect(submits()).toHaveLength(0)
  })
  it('fills nothing when navigation leaves the authorized origin', async () => {
    vi.useFakeTimers()
    dom!.window.close(); page(form, 'https://other.example/login')
    const result = privateWebsiteLogin(input).catch(error => error)
    await vi.runAllTimersAsync()
    const error = await result
    expect(error).toBeInstanceOf(Error)
    // Newer hosts replace the driver's generic error with the rejected destination.
    if (error.code === 'website_login_redirected') {
      expect(error.message).toContain('登入頁轉到 https://other.example，帳密尚未填入。')
    } else {
      expect(error.message).toContain('網站跳到另一個 origin，帳密尚未填入。')
    }
    expect(submits()).toHaveLength(0)
    for (const id of ['email', 'password']) expect((dom!.window.document.getElementById(id) as HTMLInputElement).value).toBe('')
  })
  it.each([
    '<form action="https://other.example/login"><input id=email><input id=password type=password><button id=submit></button></form>',
    '<form><input id=email disabled><input id=password type=password><button id=submit></button></form>',
    '<form><input id=email><input id=password type=text><button id=submit></button></form>',
    '<form><input id=email><input id=password type=password><button id=submit formaction="https://other.example/login"></button></form>',
    '<form><input id=email></form><form><input id=password type=password><button id=submit></button></form>'
  ])('rejects an unauthorized or invalid form without filling: %#', async html => {
    dom!.window.close(); page(html)
    await expect(privateWebsiteLogin(input)).rejects.toThrow('登入未送出')
    expect((dom!.window.document.querySelector('#password') as HTMLInputElement).value).toBe('')
  })
})
