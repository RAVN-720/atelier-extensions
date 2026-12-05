import { defineConfig, configDefaults } from 'vitest/config'

// Host-integration tests need a core checkout; they run under vitest.integration.config.mts.
const integration = ['test/workflow-prompt-score.test.ts', 'test/prompt-scorer-compat.test.ts']
export default defineConfig({ test: { environment: 'node', exclude: [...configDefaults.exclude, ...integration] } })
