'use strict'
// Test fixture: a simulated Google (OAuth, Calendar) and an Atelier host. Fictional accounts only.
const assert = require('node:assert/strict')
const { createHash, randomBytes } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')
const calendar = require('./calendar.cjs')

const CLIENT = { installed: { client_id: 'sample-client.apps.example', client_secret: 'sample-secret', redirect_uris: ['http://localhost'] } }
const OTHER_CLIENT = { installed: { client_id: 'other-client.apps.example', client_secret: 'other-secret' } }
const SCOPE = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events'
const EVENTS = 'https://www.googleapis.com/auth/calendar.events'
const people = {
  mei: { sub: '1001', email: 'mei@example.com' },
  kai: { sub: '1002', email: 'kai@example.org' },
}

const jwt = (claims) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.')

/** A simulated Google: consent, token endpoint, revocation and the primary calendar of each account. */
function createGoogle() {
  const g = {
    consents: new Map(), refresh: new Map(), access: new Map(), revoked: [], events: new Map(), calls: [],
    lose: false, offline: false, expireAll: false,
  }
  const token = (sub) => {
    const value = 'access-' + randomBytes(6).toString('hex')
    g.access.set(value, { sub })
    return value
  }
  /** The person agrees on the consent page; returns the address the browser cannot load. */
  g.consent = (url, person, { scope = SCOPE, denied = false } = {}) => {
    const u = new URL(url)
    if (denied) return 'http://127.0.0.1:8765/?error=access_denied&state=' + u.searchParams.get('state')
    const code = 'code-' + randomBytes(6).toString('hex')
    g.consents.set(code, { person, scope, challenge: u.searchParams.get('code_challenge'), clientId: u.searchParams.get('client_id') })
    return 'http://127.0.0.1:8765/?state=' + encodeURIComponent(u.searchParams.get('state')) + '&code=' + code + '&scope=' + encodeURIComponent(scope)
  }
  g.fetch = async (address, init = {}) => {
    const u = new URL(address)
    g.calls.push(init.method + ' ' + u.origin + u.pathname)
    if (g.offline) throw new TypeError('fetch failed')
    if (u.href === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(init.body)
      if (form.get('grant_type') === 'authorization_code') {
        const consent = g.consents.get(form.get('code'))
        g.consents.delete(form.get('code'))
        if (!consent) return Response.json({ error: 'invalid_grant' }, { status: 400 })
        assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), consent.challenge)
        assert.equal(form.get('redirect_uri'), 'http://127.0.0.1:8765/')
        const refresh = 'refresh-' + randomBytes(6).toString('hex')
        g.refresh.set(refresh, { sub: consent.person.sub, clientId: consent.clientId })
        return Response.json({
          access_token: token(consent.person.sub), expires_in: 3599, refresh_token: refresh, scope: consent.scope, token_type: 'Bearer',
          id_token: jwt({ iss: 'https://accounts.google.com', aud: consent.clientId, sub: consent.person.sub, email: consent.person.email, email_verified: true }),
        })
      }
      const grant = g.refresh.get(form.get('refresh_token'))
      if (!grant || g.expireAll || grant.clientId !== form.get('client_id')) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({ access_token: token(grant.sub), expires_in: 3599, scope: SCOPE })
    }
    if (u.href === 'https://oauth2.googleapis.com/revoke') {
      const value = new URLSearchParams(init.body).get('token')
      g.revoked.push(value)
      g.refresh.delete(value)
      return new Response('', { status: 200 })
    }
    if (u.href.startsWith('https://www.googleapis.com/calendar/v3/')) {
      const who = g.access.get(String(init.headers.Authorization).slice(7))
      if (!who) return Response.json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 })
      const person = Object.values(people).find((p) => p.sub === who.sub)
      const path = u.pathname.slice('/calendar/v3'.length)
      const events = g.events.get(who.sub) ?? new Map()
      g.events.set(who.sub, events)
      if (init.method === 'POST' && path === '/calendars/primary/events') {
        const body = JSON.parse(init.body)
        assert.equal(u.searchParams.get('sendUpdates'), 'all')
        if (events.has(body.id)) return Response.json({ error: { errors: [{ reason: 'duplicate' }], code: 409 } }, { status: 409 })
        const zone = (t) => ({ dateTime: new Date(calendar.instant(t.dateTime, t.timeZone)).toISOString(), timeZone: t.timeZone })
        const event = {
          ...body,
          status: 'confirmed',
          htmlLink: 'https://www.google.com/calendar/event?eid=' + Buffer.from(body.id).toString('base64url'),
          start: zone(body.start),
          end: zone(body.end),
          organizer: { email: person.email, self: true },
          creator: { email: person.email, self: true },
          attendees: [{ email: person.email, organizer: true, self: true, responseStatus: 'accepted' }, ...body.attendees.map((a) => ({ ...a, responseStatus: 'needsAction' }))],
          ...(body.conferenceData
            ? { conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }], conferenceSolution: { key: { type: 'hangoutsMeet' } } } }
            : {}),
        }
        if (u.searchParams.get('conferenceDataVersion') !== '1') delete event.conferenceData
        events.set(body.id, event)
        if (g.lose) throw new TypeError('connection reset')
        return Response.json(event)
      }
      const match = /^\/calendars\/primary\/events\/([a-v0-9]+)$/.exec(path)
      if (init.method === 'GET' && match) {
        const event = events.get(match[1])
        return event ? Response.json(event) : Response.json({ error: { errors: [{ reason: 'notFound' }], code: 404 } }, { status: 404 })
      }
    }
    return Response.json({ error: 'not_found' }, { status: 404 })
  }
  g.issue = token
  g.all = () => [...g.events.values()].flatMap((m) => [...m.values()])
  return g
}

/** The package activated in a simulated host. */
function install(t, g = createGoogle()) {
  t.mock.method(globalThis, 'fetch', (address, init) => g.fetch(address, init))
  const h = { google: g, commands: {}, features: {}, released: [], view: true, secrets: new Map() }
  h.items = {
    client: { id: 'client', name: 'GOOGLE_OAUTH_CLIENT', scope: 'project', projectId: 'one', projectName: 'One', value: JSON.stringify(CLIENT) },
    global: { id: 'global', name: 'GOOGLE_CLIENT_GLOBAL', scope: 'global', projectId: null, projectName: null, value: JSON.stringify(CLIENT.installed) },
    other: { id: 'other', name: 'OTHER_CLIENT', scope: 'global', projectId: null, projectName: null, value: JSON.stringify(OTHER_CLIENT) },
    bad: { id: 'bad', name: 'NOT_A_CLIENT', scope: 'global', projectId: null, projectName: null, value: 'plain-token' },
  }
  // Atelier's OAuth broker: one grant per Google account; the package sees handles and access tokens only.
  h.broker = { grants: new Map(), calls: [], fail: null }
  const brokerView = (id) => {
    const grant = h.broker.grants.get(id)
    if (!grant || !h.items[id]) return null
    return { id, provider: 'google', account: grant.person.email, scopes: [...grant.scopes], status: grant.status,
      missingScopes: grant.scopes.includes(EVENTS) ? [] : [EVENTS] }
  }
  h.db = new DatabaseSync(':memory:')
  activate({
    id: 'atelier-google',
    onDispose: (fn) => (h.dispose = fn),
    commands: { register: (name, fn) => (h.commands[name.split('.')[1]] = fn), ValidationError: Error },
    features: { register: (name, impl) => (h.features[name] = impl) },
    workspace: {
      fromOwnView: () => h.view,
      openStore: () => h.db,
      secrets: {
        read: async (k) => (h.secrets.has(k) ? structuredClone(h.secrets.get(k)) : null),
        write: async (k, v) => {
          assert.match(k, /^[a-z0-9][a-z0-9._-]{0,127}$/)
          h.secrets.set(k, structuredClone(v))
        },
        remove: (k) => h.secrets.delete(k),
      },
      credentials: {
        describe: (k) => {
          if (!h.items[k]) return null
          const { value, ...item } = h.items[k]
          return { ...item, available: true }
        },
        read: async (k) => {
          if (!h.items[k]) throw { code: 'credential_not_granted' }
          return h.items[k].value
        },
        release: (k) => h.released.push(k),
      },
      oauth: {
        connection: brokerView,
        list: () => [...h.broker.grants.keys()].map(brokerView).filter(Boolean),
        accessToken: async (id, options) => {
          h.broker.calls.push([id, !!options?.fresh])
          const failure = (code) => Object.assign(new Error(code), { code })
          if (h.broker.fail) throw failure(h.broker.fail)
          const grant = brokerView(id)
          if (!grant) throw failure('credential_not_granted')
          if (grant.status === 'reauth') throw failure('oauth_reauth')
          if (grant.missingScopes.length) throw failure('oauth_scope_missing')
          return { token: g.issue(h.broker.grants.get(id).person.sub), expiresAt: Date.now() + 3600_000, provider: 'google', account: grant.account, scopes: grant.scopes }
        },
      },
      intake: {
        projects: () => [
          { id: 'one', name: 'One', workflows: [] },
          { id: 'two', name: 'Two', workflows: [] },
        ],
      },
    },
  })
  t.after(() => h.dispose())
  h.outbox = h.features['google-outbox']
  h.list = async () => (await h.commands.list()).connections
  /** Adds a connection for `person` through the settings commands. */
  h.connect = async (person, { credential = 'client', id, scope } = {}) => {
    const { url } = await h.commands.begin({ credential, ...(id ? { id } : {}) })
    return h.commands.finish({ ...(id ? { id } : {}), address: g.consent(url, person, { scope }) })
  }
  /**
   * The person presses 連接 Google 帳號 (or 重新連接 with `id`) and allows Atelier's consent page. Like the host, the
   * same account always comes back as the same grant id, kept in the vault item `projectId` names.
   */
  h.connectAccount = async (person, { id, projectId = null, scopes = [EVENTS] } = {}) => {
    const grant = 'grant-' + person.sub
    h.items[grant] = { id: grant, name: 'Google · ' + person.email, scope: projectId ? 'project' : 'global', projectId, projectName: projectId,
      value: JSON.stringify({ type: 'atelier_oauth', provider: 'google', account: person.email, scopes }) }
    h.broker.grants.set(grant, { person, scopes: [...scopes], status: 'ok' })
    return h.commands.link({ ...(id ? { id } : {}), credential: grant })
  }
  return h
}

const invite = (fields = {}) => ({
  action: 'calendar.invite',
  title: 'Quarterly planning',
  body: 'Agenda: roadmap and staffing.',
  start: '2027-01-13T14:00',
  end: '2027-01-13T15:00',
  timeZone: 'Asia/Taipei',
  attendees: ['kai@example.org', 'lin@example.net'],
  ...fields,
})

module.exports = { install, createGoogle, invite, people, CLIENT, SCOPE, EVENTS, jwt }
