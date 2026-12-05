import { describe, expect, it } from 'vitest'
import { parsePrompt } from './blocks'
import { bodyOf, deleteBackward, deleteRange, documentText, insertLines, insertParagraph, insertText, mergeBackward, openDocument, ordered, plainLines, rangeText, type Edit, type EditDoc, type Place } from './edit-model'

const open = (text: string) => openDocument(text, block => [{ t: block.body, s: null, m: null }])
const at = (doc: EditDoc, b: number, o = Infinity): Place => ({ b, o: Math.min(o, bodyOf(doc.blocks[b]).length) })
const block = (doc: EditDoc, words: string) => doc.blocks.findIndex(item => bodyOf(item).includes(words))
const MD = `---
name: ship
---

# Rules

Do the work in order. Run tests after it.

- First bullet
- Second bullet
  - Nested bullet
1. Number one
2. Number two

## Build

\`\`\`bash
npm run build
npm test
\`\`\`

> Quoted advice.
> And more.

| Key | Value |
| --- | --- |
| a | 1 |

<!-- keep -->
Last paragraph here.
`
/** What an edit does to the text, as the lines that went and came. */
const diff = (before: string, after: string) => { const A = before.split('\n'), B = after.split('\n'); return [...A.filter(line => !B.includes(line)).map(line => `-${line}`), ...B.filter(line => !A.includes(line)).map(line => `+${line}`)] }
const after = (words: string, edit: (doc: EditDoc, place: Place) => Edit, where: 'start' | 'end' = 'end') => { const doc = open(MD), b = block(doc, words); return documentText(edit(doc, where === 'end' ? at(doc, b) : at(doc, b, 0)).doc) }

describe('reading a prompt', () => {
  it.each([MD, MD.replace(/\n/g, '\r\n'), '', '- a\n  wrapped\n- b', '```\nopen fence'])('writes an untouched prompt back as it was: %j', text => {
    const doc = open(text)
    expect(documentText(doc)).toBe(doc.blocks.some(item => bodyOf(item).trim()) ? text : parsePrompt(text).head)
  })
})

describe('one edit, the text it gives', () => {
  it('Enter in code adds a line of code', () => {
    const doc = open(MD), b = block(doc, 'npm test'), o = bodyOf(doc.blocks[b]).indexOf('npm test') + 8
    const { doc: next, caret } = insertParagraph(doc, { b, o })
    expect(diff(MD, documentText(insertText(next, caret, 'npm run lint').doc))).toEqual(['+npm run lint'])
  })
  it('a deleted heading or code block is gone', () => {
    for (const words of ['Build', 'npm test']) {
      const doc = open(MD), b = block(doc, words), { doc: next } = deleteRange(doc, at(doc, b, 0), at(doc, b))
      expect(documentText(next)).not.toContain(words === 'Build' ? '## ' : '```')
      expect(documentText(next)).toContain('2. Number two\n\n')
    }
  })
  it('a new item keeps its list, its depth and its number', () => {
    const type = (text: string) => (doc: EditDoc, place: Place) => { const next = insertParagraph(doc, place); return insertText(next.doc, next.caret, text) }
    expect(after('Second bullet', type('Third'))).toContain('- Second bullet\n- Third\n  - Nested')
    expect(after('Nested', type('Deeper'))).toContain('  - Nested bullet\n  - Deeper\n1. ')
    expect(after('Number two', type('Three'))).toContain('2. Number two\n3. Three\n')
    expect(after('Number one', type('One and a half'))).toContain('1. Number one\n2. One and a half\n3. Number two\n')
  })
  it('Enter in an empty item ends the list', () => {
    const first = insertParagraph(open(MD), at(open(MD), block(open(MD), 'Number two'))), second = insertParagraph(first.doc, first.caret)
    expect(documentText(insertText(second.doc, second.caret, 'Text.').doc)).toContain('2. Number two\n\nText.\n\n## Build')
  })
  it('Backspace joins two items', () => {
    expect(after('Second bullet', (doc, place) => mergeBackward(doc, place.b), 'start')).toContain('- First bulletSecond bullet\n  - Nested')
  })
  it('pasted lines keep their lines', () => {
    expect(after('Do the work', (doc, place) => insertLines(doc, place, '\n\nLine A.\nLine B.\n\nLine C.'))).toContain('Run tests after it.\n\nLine A.\nLine B.\n\nLine C.\n\n- First')
    expect(after('Do the work', (doc, place) => insertLines(doc, place, '\n- one\n- two\n'))).toMatch(/after it\.\n\n?- one\n- two\n/)
    expect(after('npm test', (doc, place) => insertLines(doc, { ...place, o: 13 }, 'x\n\ny'))).toContain('\nnpm rx\n\nyun build\n')
  })
  it('copies a selection with its marks', () => {
    const doc = open(MD)
    expect(rangeText(doc, at(doc, block(doc, 'First'), 0), at(doc, block(doc, 'Nested'), 6))).toBe('- First bullet\n- Second bullet\n  - Nested')
  })
})

describe('a range that ends where a later block begins', () => {
  // What Chrome selects on a triple click, and with Shift and the arrow down.
  const T = 'Alpha one. Beta two.\n\n- item one\n- item two\n\n```sh\nnpm test\n```\n\nLast para.'
  const over = (from: Place, to: Place, then: (edit: Edit) => Edit = edit => edit) => { const doc = open(T); return documentText(then(deleteRange(doc, from, to)).doc) }
  it('the break alone still joins the two', () => {
    expect(over({ b: 1, o: 8 }, { b: 2, o: 0 })).toBe(T.replace('item one\n- item two', 'item oneitem two'))
  })
})

describe('any edits, against a plain text', () => {
  const START = ['One two three.\n\nFour five.\n\n- item one\n- item two\n  - deep\n\n1. first\n2. second\n\nLast line.', 'Only.', '- a\n- b\n- c', '']
  let seed = 11
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  const WORDS = ['x', ' word', '字', '👩‍👩‍👧', 'é', ' ']
  it('gives exactly what the same edits give on one string', () => {
    for (let round = 0; round < 400; round++) {
      let doc = open(START[round % START.length]), caret: Place = { b: 0, o: 0 }, text = plainLines(doc)
      const offset = (place: Place) => doc.blocks.slice(0, place.b).reduce((sum, item) => sum + bodyOf(item).length + 1, 0) + place.o
      const anywhere = (): Place => { const b = random(doc.blocks.length); return { b, o: random(bodyOf(doc.blocks[b]).length + 1) } }
      // Undo is the document before: kept whole, so it is checked by reading it again.
      const history: Array<[EditDoc, string]> = []
      for (let step = 0; step < 30; step++) {
        history.push([doc, text])
        const place = random(3) ? caret : anywhere(), before = offset(place)
        let edit: Edit
        switch (random(7)) {
          case 0: case 1: { const words = WORDS[random(WORDS.length)]; edit = insertText(doc, place, words); text = text.slice(0, before) + words + text.slice(before); break }
          case 2: { edit = insertParagraph(doc, place); const item = doc.blocks[place.b], leaves = item.kind === 'li' && !bodyOf(item); if (!leaves) text = `${text.slice(0, before)}\n${text.slice(before)}`; break }
          case 3: { edit = deleteBackward(doc, place); if (edit.doc !== doc && plainLines(edit.doc) !== text) { const grapheme = place.o ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(bodyOf(doc.blocks[place.b]).slice(0, place.o))].at(-1)!.segment.length : 1; text = text.slice(0, before - grapheme) + text.slice(before) } else expect(before === 0 || doc.blocks[place.b].kind === 'li' && place.b === 0).toBe(true); break }
          case 4: { const other = anywhere(), [from, to] = ordered(place, other), start = offset(from), end = offset(to), ends = from.b !== to.b && !to.o && end - 1 > start ? end - 1 : end; edit = deleteRange(doc, place, other); text = text.slice(0, start) + text.slice(ends); break }
          case 5: { edit = insertLines(doc, place, 'p one\n\np two'); text = null as unknown as string; break }
          default: { const [old, words] = history[random(history.length)]; edit = { doc: old, caret: { b: 0, o: 0 } }; text = words }
        }
        doc = edit.doc
        caret = edit.caret
        if (text === null) { expect(plainLines(doc)).toContain('p one\np two'); text = plainLines(doc) }
        expect(plainLines(doc)).toBe(text)
        expect(caret.b).toBeLessThan(doc.blocks.length)
        expect(caret.o).toBeLessThanOrEqual(bodyOf(doc.blocks[caret.b]).length)
        expect(new Set(doc.blocks.map(item => item.id)).size).toBe(doc.blocks.length)
      }
      // What is saved reads back as the same words in the same order.
      const words = (value: string) => value.replace(/\s+/g, '')
      expect(words(parsePrompt(documentText(doc)).blocks.map(item => item.body).join(''))).toBe(words(doc.blocks.map(bodyOf).join('')))
    }
  })
})
