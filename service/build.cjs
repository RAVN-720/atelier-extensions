'use strict'
// Each distribution is self-contained; the SDK loads only files in the installed package.
require('node:fs').copyFileSync(require('node:path').join(__dirname, 'requests.cjs'), 'requests.cjs')
