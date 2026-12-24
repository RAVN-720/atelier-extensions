'use strict'
const { readPullRequests, readEvents } = require('./readers.cjs')
const { createVerifier } = require('./commit-status.cjs')
const publication = require('./publication.cjs')
const { activateConnections } = require('./connections.cjs')
const { connectedReaders } = require('./connected.cjs')

/** What Atelier reads for every project, with the credentials it passes in unless a project's own connection covers the pull request. */
function registerReaders(context, readers = { readPullRequests, readEvents }) {
  context.pullRequests.registerStatusProvider('github', readers.readPullRequests)
  context.features.register('github-pr-events', { contractVersion: 1, readEvents: readers.readEvents })
  context.deployments.registerVerifier('github-commit-status', createVerifier(context.deployments.helpers))
  context.publication.registerProvider('github', publication)
}

function activate(context) {
  context.features.register('github-mentions', { contractVersion: 1, mentions: require('./dist/github-mentions.cjs').githubMentions })
  registerReaders(context, connectedReaders(activateConnections(context)))
}

module.exports = { activate, registerReaders }
