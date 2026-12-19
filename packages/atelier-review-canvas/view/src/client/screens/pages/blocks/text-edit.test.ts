import { describe, expect, it } from 'vitest'
import { drawForEdit, readEdited, type EditMode } from './text-edit'

/** Draws `value` the way the editor does and reads it back after `change` edits the drawn DOM. */
function roundTrip(mode: EditMode, value: string, change: (root: HTMLElement) => void = () => {}) {
  const root = document.createElement('div')
  document.body.append(root)
  const drawn = drawForEdit(root, mode, value)
  change(root)
  const text = readEdited(root, drawn)
  root.remove()
  return text
}
const textNode = (root: HTMLElement, has: string) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data.includes(has)) return node as Text
  throw new Error(`no text ${has}`)
}

describe('text-edit', () => {
  const page = [
    '## 目標', '',
    '讓 **使用者** 在頁面上直接改字，*不必* 開另一個視窗。看 [說明](https://example.com/a_b)。', '',
    '- [ ] 第一項', '- [x] 第二項', '',
    '| 欄 | 值 |', '| --- | ---: |', '| a | 1 |', '',
    '```ts', 'const a = 1 * 2', '```', '',
    '> 引用 \\* 原樣'
  ].join('\n')

  it('gives the source back untouched when nothing changed, escapes and all', () => {
    expect(roundTrip('markdown', page)).toBe(page)
    expect(roundTrip('inline', '一句 **粗體** 和 `code`')).toBe('一句 **粗體** 和 `code`')
    expect(roundTrip('line', '標題 *不是* 強調')).toBe('標題 *不是* 強調')
    expect(roundTrip('plain', 'a\n  b\n')).toBe('a\n  b\n')
  })

  it('writes back only the block that changed and keeps its markup', () => {
    const out = roundTrip('markdown', page, root => { const node = textNode(root, '不必'); node.data = node.data.replace('不必', '不用') })
    expect(out).toBe(page.replace('*不必*', '*不用*'))
    const tableEdit = roundTrip('markdown', page, root => { textNode(root, '1').data = '2' })
    expect(tableEdit).toContain('| a | 2 |')
    expect(tableEdit.replace('| a | 2 |', '| a | 1 |')).toBe(page)
  })

  it('reads a new paragraph and new bold words as Markdown', () => {
    const out = roundTrip('markdown', '第一段', root => {
      const p = document.createElement('p'), b = document.createElement('strong')
      b.textContent = '重點'
      p.append('新的 ', b, ' 句子')
      root.append(p)
    })
    expect(out).toBe('第一段\n\n新的 **重點** 句子')
  })

  it('keeps one line in inline and line fields', () => {
    expect(roundTrip('inline', '舊的 *字*', root => { textNode(root, '舊的').data = '新的\n' })).toBe('新的 *字*')
    expect(roundTrip('line', '標題', root => { root.textContent = '新\n標題' })).toBe('新 標題')
  })

  it('keeps code as typed', () => {
    expect(roundTrip('plain', 'const a = 1', root => { root.textContent = 'const a = 2\n  * b' })).toBe('const a = 2\n  * b')
  })
})
