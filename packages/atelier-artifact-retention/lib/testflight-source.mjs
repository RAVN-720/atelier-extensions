import { lstatSync } from 'node:fs'
import { join } from 'node:path'

export const testflightSourceNames = Object.freeze(['source.noindex', 'source'])

// Match the publisher's recorded step names exactly. New or malformed
// failures must not qualify for either pre-upload expiry window.
const beforeUpload = new Set([
  'source', 'root-dependencies', 'sqlite-abi', 'mobile-dependencies',
  'typecheck', 'tests', 'mobile-sync', 'archive', 'verify-signature'
])
export function isFinalTestflightState(state) {
  return state?.status === 'uploaded' || (state?.status === 'failed' && beforeUpload.has(state.step))
}

// Both spellings are owned, but a single build must never have both.
// lstat distinguishes a dangling link (unsafe) from an absent directory.
export function inspectTestflightSource(root) {
  try {
    const build = lstatSync(root)
    if (!build.isDirectory()) return { kind: 'unsafe' }
    let found
    for (const name of testflightSourceNames) {
      const path = join(root, name)
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat) continue
      if (found || !stat.isDirectory() || stat.dev !== build.dev) return { kind: 'unsafe' }
      found = { kind: 'found', path, dev: stat.dev, ino: stat.ino }
    }
    return found ?? { kind: 'missing' }
  } catch { return { kind: 'unsafe' } }
}
