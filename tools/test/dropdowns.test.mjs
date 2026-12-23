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
      if (dir === 'packages' && !/\/view[/.]/.test(file)) continue
      const code = readFileSync(resolve(root, dir, file), 'utf8')
      // A single-file view joins the rule once it is a settings page; the others still draw their own controls.
      if (/\/view\.jsx$/.test(file) && !/view-ui\/(?:Settings|Connections)'/.test(code)) continue
      if (/<(?:select|datalist)\b|createElement\(\s*['"](?:select|datalist)['"]/.test(code)) violations.push(file)
    }
  }
  assert.deepEqual(violations, [], 'Use view-ui/SelectField.tsx in ' + violations.join(', '))
})

test('all shipped views use shared controls and overlay primitives', () => {
  const root = resolve(import.meta.dirname, '../../packages')
  const violations = []
  for (const file of readdirSync(root, { recursive: true })) {
    if (!file.includes('/view/') || !/\.[jt]sx$/.test(file) || /\/(?:node_modules|test|tests)\/|\.(?:spec|test)\./.test(file)) continue
    const code = readFileSync(resolve(root, file), 'utf8')
    if (/<(?:button|input|textarea|dialog)\b|<\w+\b[^>]*\brole=["']switch["']/.test(code)) violations.push(file)
  }
  assert.deepEqual(violations, [], 'Use the controls in view-ui for ' + violations.join(', '))
})

test('settings pages show every control: nothing sits behind a native disclosure', () => {
  const root = resolve(import.meta.dirname, '../../packages')
  const violations = readdirSync(root, { recursive: true }).filter(file => /\/view[/.]/.test(file) && /\.[jt]sx$/.test(file) &&
    !/\/(?:node_modules|test|tests)\/|\.(?:spec|test)\./.test(file) && /view-ui\/(?:Settings|Connections)'/.test(readFileSync(resolve(root, file), 'utf8')) &&
    /<details\b/.test(readFileSync(resolve(root, file), 'utf8')))
  assert.deepEqual(violations, [])
})
