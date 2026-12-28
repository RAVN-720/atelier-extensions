'use strict'
// Each distribution is self-contained; the SDK loads only files in the installed package.
require('node:fs').copyFileSync(require('node:path').join(__dirname, 'requests.cjs'), 'requests.cjs')
if (require(require('node:path').resolve('package.json')).files?.includes('source-skips.cjs')) {
  require('node:fs').copyFileSync(require('node:path').join(__dirname, 'source-skips.cjs'), 'source-skips.cjs')
}
