'use strict'
const { readPullRequests, readEvents, PULL_URL } = require('./readers.cjs')

/** Answers that can mean the connection may not see the pull request; GitHub does not tell the two apart. */
const unseen = ['not_found', 'graphql_error']
/** What `gh` or GitHub says when the account is missing, refused or may not see the pull request. */
const barred = /HTTP 40[134]|"status":\s*"?40[134]|bad credentials|gh auth (?:login|refresh)|could not resolve to an? |resource not accessible|"type":\s*"(?:NOT_FOUND|FORBIDDEN|INSUFFICIENT_SCOPES)"/i
/** The connection's quota is its own: `onRateLimit` describes the credential every project shares. */
const own = { onRateLimit() {} }

/**
 * The readers with a project's own connection, where one covers the repository, syncing or not. Status is read with it
 * first; a connection that may not read leaves the pull request to `readGraphql`, as does every read without one.
 */
function connectedReaders({ covering, graphql, refused }) {
  return {
    async readPullRequests(input) {
      const reads = new Map(), groups = new Map()
      for (const target of input.targets)
        for (const { connection, repositoryId } of covering(input.projectId, target.owner + '/' + target.repo)) {
          if (!groups.has(connection.id)) groups.set(connection.id, { connection, targets: [] })
          groups.get(connection.id).targets.push({ ...target, repositoryId })
        }
      for (const { connection, targets } of groups.values()) {
        const left = targets.filter(({ url }) => !reads.has(url))
        if (!left.length) continue
        let barred = false
        const found = await readPullRequests({
          ...input, ...own, targets: left,
          readGraphql: (query) => graphql(connection, query).catch((error) => {
            barred ||= refused(error)
            throw error
          }),
        })
        for (const [url, read] of found) if (!read.error || !(barred || unseen.includes(read.error))) reads.set(url, read)
      }
      const rest = input.targets.filter(({ url }) => !reads.has(url))
      if (rest.length) for (const [url, read] of await readPullRequests({ ...input, targets: rest })) reads.set(url, read)
      return reads
    },
    /**
     * Events as the account Atelier works with sees them: `byViewer` marks its own words. The connection stands in only
     * where that account is missing, refused or cannot see the pull request, and Atelier has no other credential to try
     * (`moreCredentials`). Its viewer is the person, whose words must reach the task, so nothing is marked then. A
     * cursor holds times and GitHub's ids, so it carries over.
     */
    async readEvents(input) {
      let said = ''
      const readGraphql = async (query) => {
        try {
          return (said = await input.readGraphql(query))
        } catch (error) {
          said = error?.code === 'ENOENT' ? 'gh auth login' : String(error?.stderr || error?.message || '')
          throw error
        }
      }
      try {
        return await readEvents({ ...input, readGraphql })
      } catch (failure) {
        if (input.moreCredentials) throw failure
        if (failure.message !== 'not_found' && (/rate[ _]limit|abuse detection/i.test(said) || !barred.test(said))) throw failure
        const [, owner, repo] = PULL_URL.exec(input.url)
        for (const { connection, repositoryId } of covering(input.projectId, owner + '/' + repo))
          try {
            return await readEvents({ ...input, ...own, repositoryId, readGraphql: (query) => graphql(connection, query) })
          } catch {}
        throw failure
      }
    },
  }
}

module.exports = { connectedReaders }
