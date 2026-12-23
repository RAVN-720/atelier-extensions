// The public repository must never run code on the private scanner's runner.
// The private scanner dispatches a hosted rebuild with the digest of the approved output.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function fingerprint(out) {
  const hash = createHash('sha256')
  const visit = dir => {
    for (const name of readdirSync(join(out, dir)).sort()) {
      const relative = dir ? dir + '/' + name : name
      const path = join(out, relative)
      const stat = lstatSync(path)
      if (stat.isDirectory()) visit(relative)
      else {
        if (!stat.isFile()) throw new Error('Expected a plain file')
        hash.update(JSON.stringify([relative, createHash('sha256').update(readFileSync(path)).digest('hex')]))
      }
    }
  }
  visit('')
  return hash.digest('hex')
}

export function validate(env, head, digest) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REPOSITORY_ID !== '1484715650' ||
      env.GITHUB_REPOSITORY_OWNER_ID !== '96278763' || env.GITHUB_REF !== 'refs/heads/main' ||
      env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.GITHUB_SHA !== head ||
      env.SCANNED_SOURCE !== head || !/^[0-9a-f]{40}$/.test(head) ||
      !/^[0-9a-f]{64}$/.test(digest) || env.SCANNED_OUTPUT !== digest) {
    throw new Error('The hosted build must match the reviewed main commit and scanned output')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd()
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  const sourceSha = git('rev-parse', 'HEAD')
  const digest = () => fingerprint(join(root, 'out'))
  if (process.argv[2] === 'publish') {
    const { publishDist } = await import('./ci-publish.mjs')
    const check = () => {
      validate(process.env, sourceSha, digest())
      if (git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0] !== sourceSha) throw new Error('main advanced')
    }
    check()
    console.log(publishDist({ root, sourceSha, beforePush: check }))
  } else {
    // Run the private scan directly before issuing the release inputs.
    const before = digest()
    execFileSync('npm', ['run', 'scan'], { stdio: 'inherit' })
    if (digest() !== before || git('status', '--porcelain', '--untracked-files=no')) throw new Error('Source or output changed')
    console.log('source=' + sourceSha + ' output=' + before)
  }
}
