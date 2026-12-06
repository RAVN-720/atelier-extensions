// How the view is bundled, shared by the build (build.mjs) and the preview (preview/shoot.mjs). Excalidraw
// ships optional pieces the view never uses (Mermaid import, every UI language, embedded fonts); they are
// stubbed so the bundle stays within the host's asset limits.
const KEPT_LOCALES = /\/(en|zh-TW)[-.]/
const unused = {
  name: 'unused-excalidraw-parts',
  setup(build) {
    build.onResolve({ filter: /chunk-EIO257PC\.js$|mermaid-to-excalidraw|^mermaid/ }, args => ({ path: args.path, namespace: 'unused' }))
    build.onResolve({ filter: /\/locales\// }, args => KEPT_LOCALES.test(args.path) ? undefined : { path: args.path, namespace: 'unused' })
    build.onLoad({ filter: /.*/, namespace: 'unused' }, () => ({
      contents: 'export default {}; export const a=()=>{},b=()=>{},c=()=>{},d=()=>{},e=()=>{},f=()=>{},g=()=>{},h=()=>{};',
      loader: 'js'
    }))
  }
}

export const viewBundle = {
  bundle: true,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  conditions: ['production'],
  loader: { '.woff2': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.IS_PREACT': '"false"' },
  plugins: [unused],
  logLevel: 'warning'
}
