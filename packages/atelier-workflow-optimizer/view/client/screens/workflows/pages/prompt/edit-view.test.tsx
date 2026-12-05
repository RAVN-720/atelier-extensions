import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditView } from './edit-view'
import { bodyOf, documentText, openDocument, plainLines, type Place } from './edit-model'

let root: HTMLElement
beforeEach(() => { root = document.createElement('div'); root.contentEditable = 'true'; root.tabIndex = 0; document.body.append(root) })
afterEach(() => { root.remove(); vi.useRealTimers() })
const open = (text: string) => { const onChange = vi.fn(); return Object.assign(new EditView({ root, doc: openDocument(text, block => [{ t: block.body, s: null, m: null }]), title: 'Name', flat: false, struck: () => false, onChange }), { changed: onChange }) }
const send = (inputType: string, data: string | null = null) => { const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }); root.dispatchEvent(event); return event.defaultPrevented }
const at = (view: EditView, b: number, o: number, z: Place = { b, o }) => view.select({ anchor: { b, o }, focus: z })
/** What the page shows of each block; line breaks nobody meant read as spaces. */
const shown = () => [...root.querySelectorAll<HTMLElement>('[data-b]')].map(node => node.textContent!.replace(/​/g, '\n'))
const agree = (view: EditView) => expect(shown()).toEqual(view.doc.blocks.map(bodyOf))
const paste = (type: string, text: string) => { const event = new Event(type, { bubbles: true, cancelable: true }); const kept: Record<string, string> = {}; Object.assign(event, { clipboardData: { getData: () => text, setData: (_: string, value: string) => { kept.text = value } } }); root.dispatchEvent(event); return kept }

describe('writing on the page', () => {
  it('the browser edits nothing, and has no character styles', () => {
    const view = open('One.')
    at(view, 0, 4)
    for (const type of ['insertText', 'insertParagraph', 'insertLineBreak', 'deleteContentBackward', 'deleteByCut', 'formatBold', 'historyUndo']) expect(send(type, 'x')).toBe(true)
  })
  it('the same element stays while its words change', () => {
    const view = open('One.\n\nTwo.'), node = root.querySelectorAll('p')[1]
    at(view, 1, 4)
    send('insertText', '!')
    expect(root.querySelectorAll('p')[1]).toBe(node)
    expect(node).toHaveTextContent('Two.!')
  })
  it('undo and redo go by what was done, a run of typing at once', () => {
    const view = open('One.\n\n```\ncode\n```')
    at(view, 0, 4)
    for (const letter of ' Two') send('insertText', letter)
    send('insertParagraph')
    at(view, 2, 3, { b: 2, o: 8 })
    send('deleteContentBackward')
    view.undo(); view.undo(); view.undo()
    expect(documentText(view.doc)).toBe('One.\n\n```\ncode\n```')
    view.redo()
    expect(documentText(view.doc)).toBe('One. Two\n\n```\ncode\n```')
    agree(view)
  })
  it('copies with the marks, cuts, and pastes lines as they read', () => {
    const view = open('- a\n- b\n\nText.')
    at(view, 0, 0, { b: 1, o: 1 })
    expect(paste('copy', '').text).toBe('- a\n- b')
    paste('cut', '')
    at(view, view.doc.blocks.length - 1, 5)
    paste('paste', '\n\n- c\n- d')
    expect(documentText(view.doc)).toContain('Text.\n\n- c\n- d')
    agree(view)
  })
  it('an input method writes on its own and is read when it is done', () => {
    const view = open('One.\n\nTwo.'), node = root.querySelector('p')!
    at(view, 0, 4)
    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    node.firstChild!.textContent = 'One.ㄗ'
    expect(send('insertCompositionText', 'ㄗ')).toBe(false)
    expect(view.busy).toBe(true)
    expect(documentText(view.doc)).toBe('One.\n\nTwo.')
    node.firstChild!.textContent = 'One.字'
    root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '字' }))
    expect(documentText(view.doc)).toBe('One.字\n\nTwo.')
    view.undo()
    expect(documentText(view.doc)).toBe('One.\n\nTwo.')
    agree(view)
  })
  it('composing over lines replaces them, and half-composed words count when the page goes away', () => {
    const view = open('- a\n- b\n- c')
    at(view, 0, 1, { b: 1, o: 0 })
    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    root.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '字' }))
    view.settle()
    expect(documentText(view.doc)).toBe('- a字b\n- c')
    agree(view)
  })
  it('an edit that no event announced is read from the page', () => {
    const view = open('- a\n- b\n- c'), items = root.querySelectorAll('li')
    items[0].textContent = 'a more'
    items[1].remove()
    root.dispatchEvent(new Event('input', { bubbles: true }))
    expect(documentText(view.doc)).toBe('- a more\n- c')
    agree(view)
  })
})

describe('words that come another way than by the keys', () => {
  const fire = (type: string, data: Record<string, string>, inside: Element = root) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { [type === 'paste' ? 'clipboardData' : 'dataTransfer']: { getData: (kind: string) => data[kind] ?? '', setData: (kind: string, value: string) => { data[kind] = value } }, clientX: 1, clientY: 1 })
    inside.dispatchEvent(event)
  }
  /** Drops what is selected where a point of the page is. */
  const dragTo = (view: EditView, b: number, o: number, inside = true) => {
    const node = [...root.querySelectorAll('[data-b]')][b], text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!, range = document.createRange(), data: Record<string, string> = {}
    range.setStart(text, o)
    if (inside) fire('dragstart', data); else data['text/plain'] = getSelection()!.toString()
    Object.assign(document, { caretRangeFromPoint: () => range })
    fire('drop', data)
    agree(view)
  }
  afterEach(() => { delete (document as { caretRangeFromPoint?: unknown }).caretRangeFromPoint })
  const T = 'Alpha one. Beta two.\n\n- item one\n- item two\n\nLast para.'
  it('a replacement goes where the system says, not where the caret is', () => {
    const view = open('Alpha teh end.'), text = root.querySelector('[data-b]')!.firstChild!
    at(view, 0, 14)
    const event = new InputEvent('beforeinput', { inputType: 'insertText', data: 'the', bubbles: true, cancelable: true })
    Object.assign(event, { getTargetRanges: () => [{ startContainer: text, startOffset: 6, endContainer: text, endOffset: 9 }] })
    root.dispatchEvent(event)
    expect(documentText(view.doc)).toBe('Alpha the end.')
  })
  it.each([
    ['forward', [0, 0, 0, 10], [3, 4], ' Beta two.\n\n- item one\n- item two\n\nLastAlpha one. para.'],
    ['across items', [1, 2, 2, 4], [3, 10], 'Alpha one. Beta two.\n\n- it two\n\nLast para.em one\n- item']
  ])('words dragged %s move', (_, [b, o, z, e], [to, spot], text) => {
    const view = open(T)
    at(view, b, o, { b: z, o: e })
    dragTo(view, to, spot)
    expect(documentText(view.doc)).toBe(text)
    if (text !== T) { view.undo(); expect(documentText(view.doc)).toBe(T) }
  })
})

it('any edits leave the page, the document and one plain string alike', () => {
  let seed = 7
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  for (const start of ['One two.\n\nThree four.\n\n- a\n- b\n\n1. first\n2. second', '', '- only']) {
    root.remove()
    root = document.createElement('div'); document.body.append(root)
    const view = open(start)
    let text = plainLines(view.doc)
    const offset = ({ b, o }: Place) => view.doc.blocks.slice(0, b).reduce((sum, block) => sum + bodyOf(block).length + 1, 0) + o
    const past: string[] = []
    for (let step = 0; step < 220; step++) {
      const spot = (): Place => { const b = random(view.doc.blocks.length); return { b, o: random(bodyOf(view.doc.blocks[b]).length + 1) } }
      const a = spot(), z = random(3) ? a : spot(), [from, end] = [offset(a), offset(z)].sort((x, y) => x - y), last = offset(a) > offset(z) ? a : z
      // What ends where a block begins ends with the one before it.
      const to = a.b !== z.b && !last.o && end - 1 > from ? end - 1 : end
      at(view, a.b, a.o, z)
      const was = text, doc = view.doc
      switch (random(6)) {
        case 0: send('insertText', 'x字'); text = `${text.slice(0, from)}x字${text.slice(to)}`; break
        case 1: if (from === to && (a.o === 0 && !bodyOf(view.doc.blocks[a.b]))) break; send('insertParagraph'); text = `${text.slice(0, from)}\n${text.slice(to)}`; break
        case 2: send('deleteContentBackward'); text = from === to ? from && view.doc !== doc && plainLines(view.doc) !== was ? text.slice(0, from - 1) + text.slice(from) : text : text.slice(0, from) + text.slice(to); break
        case 3: paste('paste', 'pq'); text = `${text.slice(0, from)}pq${text.slice(to)}`; break
        case 4: { const now = { b: a.b, o: a.o }; if (from !== to) break; root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); const node = [...root.querySelectorAll('[data-b]')][now.b]; node.textContent = `${bodyOf(view.doc.blocks[now.b]).slice(0, now.o)}組${bodyOf(view.doc.blocks[now.b]).slice(now.o)}`; root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '組' })); text = `${text.slice(0, from)}組${text.slice(from)}`; break }
        default: if (past.length) { view.undo(); text = past.pop()!; } expect(plainLines(view.doc)).toBe(text); agree(view); continue
      }
      if (view.doc !== doc) past.push(was)
      expect(plainLines(view.doc)).toBe(text)
      agree(view)
    }
  }
})
