import { expect, it } from 'vitest'
import * as host from '@atelier-host/src/shared/page-blocks'
import { listTextFields, setTextField, textFieldAt, type BlocksDoc } from '../../../../shared/page-blocks'
import { FIXTURE_PAGES } from './blocks-mock'

it.each(FIXTURE_PAGES)('matches host field order, kinds and edits on $key', ({ doc, key }) => {
  // Previews combine a file path and an in-memory image and deliberately show
  // an empty column label. Check the written form without changing the sample.
  const written = JSON.parse(JSON.stringify(doc, (k, value) => k === 'image' && value?.mime ? undefined : value))
  if (key === 'longform') {
    expect(written.sections[1].blocks[1].columns[0].label).toBe('')
    written.sections[1].blocks[1].columns[0].label = 'Name'
  }
  const checked = host.validateBlocksDoc(written)
  expect(checked.ok, checked.ok ? '' : checked.errors.join('\n')).toBe(true)
  const original = doc as host.BlocksDoc
  const fields = listTextFields(doc)
  expect(fields).toEqual(host.listTextFields(original))
  for (const { path } of fields) {
    expect(textFieldAt(doc, path)).toEqual(host.textFieldAt(original, path))
    expect(setTextField(doc, path, '修改')).toEqual(host.setTextField(original, path, '修改'))
  }
})

it('distinguishes missing fields from forbidden paths without reading unrelated branches', () => {
  const doc: BlocksDoc = { layout: 'longform', sections: [{ blocks: [{
    type: 'table', columns: [{ key: 'name', label: 'Title' }],
    rows: [{ cells: { name: { text: 'Yes', status: 'pass' }, other: 'No' } }]
  }] }] }
  const code = (fn: () => unknown) => {
    try { fn(); return 'accepted' } catch (error) { return (error as { code?: string }).code ?? 'forbidden' }
  }
  for (const tail of ['rows.0.cells.name.text', 'rows.0.cells.name.status', 'rows.0.cells.name', 'rows.1.cells.name.text',
    'rows.1.cells.name.status', 'rows.00.cells.name.text', 'rows.0.cells.constructor', 'rows.0.cells.other.text', 'id', 'kind']) {
    const path = 's0.b0.' + tail
    expect(code(() => setTextField(doc, path, 'x')), tail).toBe(code(() => host.setTextField(doc as host.BlocksDoc, path, 'x')))
  }
  Object.defineProperty(doc.sections[0].blocks[0], 'metadata', { enumerable: true, get() { throw new Error('unrelated') } })
  expect(listTextFields(doc).map(field => field.value)).toEqual(['Title', 'Yes', 'No'])
})
