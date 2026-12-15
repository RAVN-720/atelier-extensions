import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

test('extension views use the shared SelectField for dropdowns', () => {
  const root = resolve(import.meta.dirname, '../..')
  const violations = []
  for (const dir of ['packages', 'view-ui']) {
    for (const file of readdirSync(resolve(root, dir), { recursive: true })) {
      if (!/\.(?:[cm]?[jt]sx?|html)$/.test(file) || /(?:^|\/)(?:dist|node_modules|test|tests)\/|\.(?:spec|test)\./.test(file)) continue
      if (dir === 'packages' && !file.includes('/view/')) continue
      const code = readFileSync(resolve(root, dir, file), 'utf8')
      if (/<(?:select|datalist)\b|createElement\(\s*['"](?:select|datalist)['"]/.test(code)) violations.push(file)
    }
  }
  assert.deepEqual(violations, [], 'Use view-ui/SelectField.tsx in ' + violations.join(', '))
})
