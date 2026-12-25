// Builds index.cjs and the prompt view from this package's own devDependencies; no host checkout is needed.
// View asset limits are checked when the repository stages and verifies the package.
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(resolve(root, 'package.json'))
const { buildSync } = require('esbuild')
buildSync({ entryPoints: [resolve(root, 'rust/service.mjs')], outfile: resolve(root, 'index.cjs'),
  bundle: true, platform: 'node', format: 'cjs', packages: 'external' })
buildSync({ entryPoints: [resolve(root, 'view/index.tsx')], outfile: resolve(root, 'dist/prompt-view.js'),
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', minify: true,
  define: { 'process.env.NODE_ENV': '"production"' } })
