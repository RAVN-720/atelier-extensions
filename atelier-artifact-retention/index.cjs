'use strict'

function activate(context) {
  context.features.register('artifact-retention', Object.freeze({
    async pruneArtifacts(options) {
      const { pruneArtifacts } = await import('./artifact-retention.mjs')
      return pruneArtifacts(options)
    },
    async cleanupTestflight(root) {
      const { cleanupTestflight } = await import('./testflight-cleanup.mjs')
      return cleanupTestflight(root)
    }
  }))
}

module.exports = { activate }
