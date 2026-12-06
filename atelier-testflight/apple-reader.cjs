'use strict'

const { createPrivateKey, sign } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')

const origin = 'https://api.appstoreconnect.apple.com'

async function readTestFlightKey() {
  try {
    const config = JSON.parse(await readFile(join(homedir(), '.config/atelier/testflight.json'), 'utf8'))
    if (typeof config.keyId !== 'string' || !config.keyId || typeof config.privateKeyPath !== 'string' || !config.privateKeyPath
      || !['individual', 'team'].includes(config.keyType)
      || (config.keyType === 'team' && (typeof config.issuerId !== 'string' || !config.issuerId))) return null
    return {
      keyId: config.keyId, keyType: config.keyType, privateKeyPath: config.privateKeyPath,
      ...(config.issuerId ? { issuerId: config.issuerId } : {})
    }
  } catch { return null }
}

class AppleReadError extends Error {
  constructor(status, retryAfterMs) {
    super(`TestFlight read failed (${status})`)
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

class TestFlightKeyUnavailableError extends Error {
  constructor() { super('TestFlight local signing key is unavailable') }
}

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

async function createAppleReader(config, signal) {
  let token
  try {
    const key = createPrivateKey(await readFile(config.privateKeyPath))
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error('App Store Connect requires a P-256 signing key')
    }
    const now = Math.floor(Date.now() / 1000)
    const header = encode({ alg: 'ES256', typ: 'JWT', kid: config.keyId })
    const payload = encode({
      ...(config.keyType === 'individual' ? { sub: 'user' } : { iss: config.issuerId }),
      aud: 'appstoreconnect-v1', iat: now, exp: now + 120
    })
    const message = `${header}.${payload}`
    const signature = sign('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' })
    token = `${message}.${signature.toString('base64url')}`
  } catch {
    // Missing and unusable local keys cause a human handoff before any HTTP read.
    throw new TestFlightKeyUnavailableError()
  }

  return async path => {
    const url = new URL(path, origin)
    if (url.origin !== origin || !url.pathname.startsWith('/v1/')) throw new Error('Invalid Apple API page')
    const timeout = AbortSignal.timeout(10_000)
    const response = await fetch(url, {
      method: 'GET', headers: { Authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error'
    })
    if (!response.ok) {
      const retry = response.headers.get('retry-after')
      const seconds = Number(retry)
      const retryAfterMs = retry ? (Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retry) - Date.now()) : undefined
      throw new AppleReadError(response.status, retryAfterMs && retryAfterMs > 0 ? retryAfterMs : undefined)
    }
    return response.json()
  }
}

module.exports = { AppleReadError, TestFlightKeyUnavailableError, createAppleReader, readTestFlightKey }
