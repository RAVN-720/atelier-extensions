'use strict'
const { readPullRequests, readEvents, PULL_URL } = require('./readers.cjs')

/** Answers that can mean the connection may not see the pull request; GitHub does not tell the two apart. */
const unseen = ['not_found', 'graphql_error']
/** The connection's quota is its own: `onRateLimit` describes the credential every project shares. */
const own = { onRateLimit() {} }

/**
 * The readers with a project's own connection first, where one covers the repository, syncing or not. A connection that
 * may not read leaves the pull request to `readGraphql`, as does every read without a project or a connection.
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
    async readEvents(input) {
      const [, owner, repo] = PULL_URL.exec(input.url) ?? []
      for (const { connection, repositoryId } of owner ? covering(input.projectId, owner + '/' + repo) : [])
        try {
          return await readEvents({ ...input, ...own, repositoryId, readGraphql: (query) => graphql(connection, query) })
        } catch (error) {
          if (!refused(error) && !unseen.includes(error.message)) throw error
        }
      return readEvents(input)
    },
  }
}

module.exports = { connectedReaders }
