'use strict'
const { readPullRequests, readEvents } = require('./readers.cjs')
const { createVerifier } = require('./commit-status.cjs')
const publication = require('./publication.cjs')
const { activateConnections } = require('./connections.cjs')

/** What Atelier reads for every project, with the credentials it passes in. Connected accounts play no part here. */
function registerReaders(context) {
  context.pullRequests.registerStatusProvider('github', readPullRequests)
  context.features.register('github-pr-events', { contractVersion: 1, readEvents })
  context.deployments.registerVerifier('github-commit-status', createVerifier(context.deployments.helpers))
  context.publication.registerProvider('github', publication)
}

function activate(context) {
  registerReaders(context)
  activateConnections(context)
}

module.exports = { activate, registerReaders }
