import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

test('view messages keep every substitution and respond to host locale changes', async () => {
  const bundles = ['view-ui', ...readdirSync('packages').map(id => join('packages', id))]
  for (const dir of bundles) {
    const path = join(dir, 'messages.ts')
    if (!existsSync(path)) continue
    const source = readFileSync(path, 'utf8')
    const catalog = JSON.parse(source.slice(source.indexOf('= messages(') + 11, source.lastIndexOf(')')))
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
