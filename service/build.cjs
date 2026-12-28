'use strict'
// Each distribution is self-contained; the SDK loads only files in the installed package.
const { copyFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { files } = require(resolve('package.json'))
for (const name of ['requests.cjs', 'source-skips.cjs', 'reconnect.cjs']) {
  if (files?.includes(name)) copyFileSync(join(__dirname, name), name)
}
