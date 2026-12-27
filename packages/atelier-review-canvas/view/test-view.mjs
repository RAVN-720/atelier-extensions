#!/usr/bin/env node
// Runs the view suite (vitest.view.config.mts) against the core checkout in ATELIER_CHECKOUT.
//   ATELIER_CHECKOUT=/path/to/atelier node view/test-view.mjs [vitest args]
//   --if-checkout: without ATELIER_CHECKOUT, say so and pass (`npm test` in CI, which has no core checkout).
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const optional = args[0] === '--if-checkout'
if (optional) args.shift()
const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) {
  if (optional) { console.log('atelier-review-canvas: view tests skipped; set ATELIER_CHECKOUT to a core checkout to run them'); process.exit(0) }
  console.error('Set ATELIER_CHECKOUT to a core checkout with its dependencies installed'); process.exit(2)
}
const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs')
const cwd = dirname(dirname(fileURLToPath(import.meta.url)))
const run = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.view.config.mts', ...args], {
  cwd, stdio: 'inherit', env: { ...process.env, VITEST_MAX_WORKERS: process.env.VITEST_MAX_WORKERS ?? '2' }
})
if (run.error) { console.error(run.error.message); process.exit(1) }
process.exit(run.status ?? 1)
