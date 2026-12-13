import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SCOPES, beginAuthorization, exchangeCode, refreshTokens, rejectedGrant } from '../oauth.mjs'

const app = { clientId: 'client1234', clientSecret: 'secret-value-1', scopeMode: 'scoped' }
const answering = (body, status = 200) => async () => Response.json(body, { status })

test('authorization uses PKCE and names scopes only for a scoped app', () => {
  const { url, pending } = beginAuthorization(app, 5)
  const params = new URL(url).searchParams
  assert.equal(params.get('code_challenge'), createHash('sha256').update(pending.verifier).digest('base64url'))
  assert.deepEqual([params.get('code_challenge_method'), params.get('state'), params.get('scope'), pending.createdAt], ['S256', pending.state, SCOPES, 5])
  assert.equal(new URL(beginAuthorization({ ...app, scopeMode: 'full' }).url).searchParams.get('scope'), 'default')
})

test('a code exchange needs the Asana user; a renewal keeps the refresh token Asana did not replace', async () => {
  const body = { access_token: 'a1', refresh_token: 'r1', expires_in: 3600 }
  await assert.rejects(exchangeCode(app, { verifier: 'v' }, 'c', answering(body)), /Invalid Asana token response/)
  const done = await exchangeCode(app, { verifier: 'v' }, 'c', answering({ ...body, data: { gid: '900', name: 'Alex' } }), 0)
  assert.deepEqual(done, { tokens: { accessToken: 'a1', refreshToken: 'r1', expiresAt: 3600_000 }, user: { gid: '900', name: 'Alex', email: null } })
  assert.equal((await refreshTokens(app, 'r1', answering({ access_token: 'a2', expires_in: 60 }), 0)).refreshToken, 'r1')
})

test('a refused grant is told apart from an outage', async () => {
  for (const [status, refused] of [[400, true], [401, true], [500, false], [429, false]]) {
    const error = await refreshTokens(app, 'r1', answering({}, status)).catch(error => error)
    assert.equal(rejectedGrant(error), refused, String(status))
  }
})
