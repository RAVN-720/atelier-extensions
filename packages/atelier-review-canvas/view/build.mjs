// Bundles the review view for the host (options in bundle-options.mjs).
import * as esbuild from 'esbuild'
import { viewBundle } from './bundle-options.mjs'

await esbuild.build({ ...viewBundle, entryPoints: ['view/index.tsx'], outfile: 'dist/review-view.js', minify: true, target: 'safari16' })
