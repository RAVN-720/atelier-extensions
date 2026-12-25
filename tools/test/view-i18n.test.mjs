import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

test('view messages keep every substitution and respond to host locale changes', async () => {
  const bundles = ['view-ui', ...readdirSync('packages').map(id => join('packages', id))]
  for (const dir of bundles) {
    const data = join(dir, 'messages.json')
    const path = existsSync(data) ? data : join(dir, 'messages.ts')
    if (!existsSync(path)) continue
    const source = readFileSync(path, 'utf8')
    const catalog = JSON.parse(path === data ? source : source.slice(source.indexOf('= messages(') + 11, source.lastIndexOf(')')))
    for (const [key, text] of Object.entries(catalog)) {
      assert.ok(text.trim() && !/[一-鿿]/.test(text), key)
      assert.deepEqual((text.match(/\{\d+\}/g) ?? []).sort(), (key.match(/\{\d+\}/g) ?? []).sort(), key)
    }
  }
  let update
  globalThis.atelierView = { onState(listener) { update = listener } }
  try {
    const result = await build({ entryPoints: ['view-ui/i18n.ts'], format: 'esm', bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' } })
    const { messages } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
    const { t, msg } = messages({ '關閉': 'Close', '開啟 {0}': 'Open {0}' })
    assert.equal(t('關閉'), '關閉')
    update({ locale: 'en' })
    assert.equal(t('關閉'), 'Close')
    assert.equal(msg`開啟 ${'關閉'}`, 'Open 關閉')
    update({ locale: 'zh-TW' })
    assert.equal(t('關閉'), '關閉')
  } finally {
    delete globalThis.atelierView
  }
})


test('the Rust catalog compiler and view adapter preserve both locales and every placeholder', async () => {
  execFileSync(process.execPath, ['tools/catalog/generate.mjs', '--check'])
  let update
  globalThis.atelierView = { onState(listener) { update = listener } }
  try {
    const result = await build({ stdin: { contents: "export { messages } from './view-ui/i18n'; export { compiledMessages } from './view-ui/catalog'", resolveDir: process.cwd() }, format: 'esm', bundle: true, write: false,
      define: { 'process.env.NODE_ENV': '"production"' }, banner: { js: '// compiled catalog parity' } })
    const { messages, compiledMessages } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
    let checked = 0
    for (const id of readdirSync('packages')) {
      const dir = join('packages', id)
      if (!existsSync(join(dir, 'messages.json'))) continue
      const data = JSON.parse(readFileSync(join(dir, 'messages.json'), 'utf8'))
      const compiled = JSON.parse(readFileSync(join(dir, 'messages.compiled.json'), 'utf8'))
      const old = messages(data), current = compiledMessages(compiled)
      assert.equal(current, compiledMessages(compiled))
      assert.deepEqual(Object.keys(compiled), Object.keys(data))
      for (const locale of ['zh-TW', 'en', 'zh-TW']) {
        update({ locale })
        for (const source of [...Object.keys(data), 'unmatched {0}', 'toString', '__proto__']) {
          for (const label of [source, '  ' + source + '\n']) {
            assert.equal(current.t(label), old.t(label))
            const parts = label.split(/\{\d+\}/g)
            const values = parts.slice(1).map((_, i) => '🧩 $& {' + (i + 1) + '} ' + i)
            assert.equal(current.msg(parts, ...values), old.msg(parts, ...values))
            assert.equal(current.msg([label], ...values), old.msg([label], ...values))
          }
          checked++
        }
      }
    }
    assert.ok(checked > 0)
  } finally {
    delete globalThis.atelierView
  }
})
