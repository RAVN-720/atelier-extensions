// Bundles the Firebase Admin SDK into dist/index.cjs. Node builtins are loaded through `node:` specifiers,
// and comments from the bundled SDK are dropped, so the shipped file loads only builtins and itself.
import { builtinModules } from 'node:module'
import { build } from 'esbuild'

const builtins = new Set(builtinModules.filter(name => !name.startsWith('_')))
const nodeBuiltins = {
  name: 'node-builtins',
  setup(api) {
    api.onResolve({ filter: /^[a-z0-9_/]+$/ }, args => {
      if (!builtins.has(args.path)) return
      return { path: `node:${args.path}`, external: true }
    })
  }
}
// The SDK's debug logger loads supports-color only when it is installed, for terminal colours. Bundle a stub so the
// output does not depend on what happens to be installed.
const noSupportsColor = {
  name: 'no-supports-color',
  setup(api) {
    api.onResolve({ filter: /^supports-color$/ }, () => ({ path: 'supports-color', namespace: 'stub' }))
    api.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = null', loader: 'js' }))
  }
}

await build({
  entryPoints: ['rust/sdk.mjs'],
  outfile: 'dist/index.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  preserveSymlinks: true,
  minifyWhitespace: true,
  keepNames: true,
  legalComments: 'none',
  plugins: [nodeBuiltins, noSupportsColor]
})
