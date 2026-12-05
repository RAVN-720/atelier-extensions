import { execFileSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, symlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const helper = resolve(dirname(fileURLToPath(import.meta.url)), '../update-owner.pl')
const owners = new Map()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function ownerPathState(path) {
  try {
    return lstatSync(path).isSymbolicLink() && readlinkSync(path) === `${path}.lock` ? 'fenced' : 'legacy'
  } catch (error) { if (error.code === 'ENOENT') return 'vacant'; throw error }
}

function installLegacyFence(path) {
  for (;;) {
    try { symlinkSync(`${path}.lock`, path); return true }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    const state = ownerPathState(path)
    if (state === 'fenced') return true
    if (state === 'legacy') return false
    // An old owner removed its directory between EEXIST and inspection.
  }
}

// flock belongs to the shared open file description, not the helper PID.
// Node retains it when the helper exits. Never unlink the file or LOCK_UN:
// inherited command descriptors must keep the same lock after Node dies.
export async function acquireUpdateOwner(path, { wait = false, sleep: pause = sleep } = {}) {
  path = resolve(path)
  for (;;) {
    if (ownerPathState(path) !== 'legacy') {
      const fd = openSync(`${path}.lock`, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
      let acquired = false
      try {
        if (!fstatSync(fd).isFile()) throw new Error('Update lock must be a regular file')
        try {
          execFileSync('/usr/bin/perl', [helper, 'acquire'], { stdio: ['ignore', 'pipe', 'pipe', fd] })
          acquired = true
        } catch (error) { if (error.status !== 73) throw error }
        // Legacy owners never tracked their children. A dead PID is not proof
        // that their Git writers stopped; preserve all legacy/unknown state.
        // Permanently occupy the legacy mkdir pathname too. A delayed old
        // binary either wins mkdir (we skip) or loses to this atomic symlink
        // (it cannot start Git). Never unlink the fence, even on release.
        if (acquired && installLegacyFence(path)) {
          const owner = Object.freeze({ path, fd, pid: process.pid })
          owners.set(owner, true)
          return owner
        }
      } catch (error) { closeSync(fd); throw error }
      closeSync(fd)
    }
    if (!wait) return null
    await pause(750)
  }
}

function assertOwner(owner) {
  if (!owners.has(owner) || owner.pid !== process.pid) throw new Error('Update owner identity changed; recovery required')
}

export function hasUpdateOwner(path) {
  path = resolve(path)
  return [...owners.keys()].some(owner => owner.path === path && owner.pid === process.pid)
}

export function releaseUpdateOwner(path, owner) {
  assertOwner(owner)
  if (owner.path !== resolve(path)) throw new Error('Update owner identity changed; recovery required')
  owners.delete(owner)
  closeSync(owner.fd)
}

export function runOwnedCommand(owner, command, args, options = {}) {
  assertOwner(owner)
  return execFileSync('/usr/bin/perl', [helper, 'run', command, ...args], {
    encoding: 'utf8', timeout: 15 * 60_000, ...options,
    stdio: ['ignore', 'pipe', 'pipe', owner.fd]
  })
}
