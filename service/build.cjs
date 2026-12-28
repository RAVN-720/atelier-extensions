'use strict'
// Each distribution is self-contained; the SDK loads only files in the installed package.
require('node:fs').copyFileSync(require('node:path').join(__dirname, 'requests.cjs'), 'requests.cjs')
if (require(require('node:path').resolve('package.json')).files?.includes('skip-rules.cjs')) {
  require('node:fs').copyFileSync(require('node:path').join(__dirname, 'skip-rules.cjs'), 'skip-rules.cjs')
}
