import { listMark } from './blocks'
import { isCjk } from './document'
import { bodyOf, clampPlace, deleteBackward, deleteForward, deleteRange, endOf, insertLineBreak, insertLines, insertParagraph, insertText, ordered, rangeText, type Edit, type EditBlock, type EditDoc, type Place, type Run } from './edit-model'

/**
 * The document of `edit-model` on screen. The browser never edits it: each edit
 * is taken before it happens, made in the model and drawn from there. Only an
 * input method writes into the page while it composes; what it left is read
 * into the model when it is done.
 */
export interface EditSelection { anchor: Place; focus: Place }
interface Moment { doc: EditDoc; selection: EditSelection }

/** A soft line break reads as a space, or as nothing between two characters that need none. One character stays one character. */
function shown(block: EditBlock, text: string, before: string): string {
  if (!block.soft) return text
  let out = ''
  for (const char of text) { out += char === '\n' ? isCjk(before.slice(-1)) || /[。！？；，、：」』）]$/.test(before) ? '​' : ' ' : char; before += char }
  return out
}

/** What a paste or a drop says, also where it only comes as a page. */
function textOf(data: DataTransfer | null): string {
  const plain = data?.getData('text/plain')
  if (plain) return plain
  const html = data?.getData('text/html')
  if (!html) return ''
  const page = new DOMParser().parseFromString(html, 'text/html')
  for (const node of page.querySelectorAll('script, style, template, title')) node.remove()
  for (const node of page.querySelectorAll('br')) node.replaceWith('\u2028')
  for (const node of page.querySelectorAll('li')) node.prepend(node.parentElement?.tagName === 'OL' ? `${[...node.parentElement.children].indexOf(node) + 1}. ` : '- ')
  for (const node of page.querySelectorAll('h1, h2, h3, h4, h5, h6')) node.prepend(`${'#'.repeat(Number(node.tagName[1]))} `)
  const lines = (node: Node): string => node.nodeType === Node.TEXT_NODE ? node.textContent!.replace(/[^\S\n]*\n[^\S\n]*/g, node.parentElement?.closest('pre') ? '\n' : ' ') : [...node.childNodes].map(child => {
    const tag = child instanceof Element ? child.tagName : '', words = lines(child)
    return /^(P|DIV|H[1-6]|UL|OL|BLOCKQUOTE|PRE|TABLE|SECTION|ARTICLE)$/.test(tag) ? `\n\n${words.trim()}\n\n` : /^(LI|TR)$/.test(tag) ? `\n${words.trim()}\n` : words
  }).join('')
  return lines(page.body).replace(/[^\S\n]*\u2028[^\S\n]*/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/\n\n(?=- |\d+\. )/g, (gap, at, all: string) => /(?:^|\n)(?:- |\d+\. )[^\n]*$/.test(all.slice(0, at)) ? '\n' : gap).trim()
}

type Group = { s: number | null; runs: Run[] }
const groups = (block: EditBlock): Group[] => block.runs.reduce<Group[]>((out, run) => {
  const last = out.at(-1)
  if (last && last.s === run.s) last.runs.push(run); else out.push({ s: run.s, runs: [run] })
  return out
}, [])
/** What decides a block's elements; with the same shape only its words differ. */
const shape = (block: EditBlock): string => `${block.kind}|${block.kind === 'li' ? block.prefix : ''}|${block.soft ? 1 : 0}|${block.runs.map(run => `${run.s}:${run.m}`).join()}|${bodyOf(block).endsWith('\n') ? 1 : 0}`

const element = (tag: string, className?: string): HTMLElement => { const node = document.createElement(tag); if (className) node.className = className; return node }
const TAGS: Record<EditBlock['kind'], string> = { p: 'p', li: 'li', quote: 'p', heading: 'h2', code: 'pre', table: 'pre', line: 'p' }

export interface EditViewOptions {
  root: HTMLElement
  doc: EditDoc
  /** The name above the text: shown, not part of it. */
  title: string | null
  /** Every block is a row of one list, as a narrow screen reads it. */
  flat: boolean
  /** Sentences a card struck out. */
  struck: (sentence: number) => boolean
  onChange: () => void
}

export class EditView {
  doc: EditDoc
  private drawn = new Map<number, { block: EditBlock | null; shape: string; node: HTMLElement }>()
  private order: string | null = null
  private undone: Moment[] = []
  private redone: Moment[] = []
  private typing: { at: number; place: Place } | null = null
  private dragged: [Place, Place] | null = null
  private composing: { range: [Place, Place] | null; data: string } | null = null
  private readonly root: HTMLElement
  private readonly detach: () => void

  constructor(private readonly options: EditViewOptions) {
    this.doc = options.doc
    this.root = options.root
    this.render()
    const on = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void) => { this.root.addEventListener(type, listener); return () => this.root.removeEventListener(type, listener) }
    const stops = [
      on('beforeinput', event => this.beforeInput(event as InputEvent)), on('input', () => this.input()), on('keydown', event => this.key(event)),
      on('compositionstart', () => this.composeStart()), on('compositionupdate', event => { if (this.composing) this.composing.data = event.data }), on('compositionend', event => this.composeEnd(event.data)),
      on('paste', event => { event.preventDefault(); this.paste(textOf(event.clipboardData)) }),
      on('copy', event => this.copy(event, false)), on('cut', event => this.copy(event, true)), on('dragstart', event => this.drag(event)), on('dragend', () => { this.dragged = null }), on('drop', event => this.drop(event))
    ]
    this.detach = () => { for (const stop of stops) stop() }
  }
  destroy(): void { this.detach() }

  // ─── Drawing ───────────────────────────────────────────────────────────────

  private words(block: EditBlock): Node[] {
    let before = ''
    const text = (run: Run): Text => { const node = document.createTextNode(shown(block, run.t, before)); before += run.t; return node }
    const inner = (runs: Run[]): HTMLElement => {
      const words = element('span', 'wfp-words')
      for (const run of runs) {
        if (run.m === null) { words.append(text(run)); continue }
        const mark = element('span', 'wfp-mark')
        mark.dataset.kind = run.m
        mark.append(text(run))
        words.append(mark)
      }
      return words
    }
    const all = groups(block), raw = block.kind === 'code' || block.kind === 'table' || block.kind === 'line' || block.kind === 'heading'
    const only = block.kind === 'li' && all.length === 1 && all[0].s !== null
    return all.flatMap((group): Node[] => {
      if (raw || group.s === null) return group.runs.map(text)
      if (only) return [inner(group.runs)]
      const sentence = element('span', 'wfp-sentence')
      sentence.dataset.i = String(group.s)
      if (this.options.struck(group.s)) sentence.dataset.decision = 'delete'
      sentence.append(inner(group.runs))
      return [sentence]
    })
  }
  private draw(block: EditBlock): HTMLElement {
    const known = this.drawn.get(block.id), now = shape(block)
    if (known?.block === block) return known.node
    if (known?.shape === now && block.runs.length) {
      const walker = document.createTreeWalker(known.node, NodeFilter.SHOW_TEXT)
      let before = '', whole = true
      for (const run of block.runs) {
        const node = walker.nextNode() as Text | null, text = shown(block, run.t, before)
        before += run.t
        if (!node) { whole = false; break }
        if (node.data !== text) node.data = text
      }
      if (whole && !walker.nextNode()) { known.block = block; return known.node }
    }
    const tag = this.options.flat && (block.kind === 'p' || block.kind === 'quote') ? 'LI' : TAGS[block.kind].toUpperCase(), node = known?.node.tagName === tag ? known.node : element(tag.toLowerCase())
    for (const name of Object.keys(node.dataset)) delete node.dataset[name]
    node.dataset.b = String(block.id)
    if (block.kind === 'quote') node.dataset.quote = ''
    if (block.kind === 'table') node.dataset.table = ''
    if (block.kind === 'code' || block.kind === 'heading' || block.kind === 'table' || block.kind === 'line') node.dataset.raw = ''
    if (block.kind === 'li') {
      const { depth, number } = listMark(block.prefix), all = groups(block), [own] = all
      if (depth) node.dataset.depth = String(depth)
      if (number) node.dataset.number = number
      if (all.length === 1 && own.s !== null) { node.dataset.i = String(own.s); if (this.options.struck(own.s)) node.dataset.decision = 'delete' }
    }
    node.replaceChildren(...this.words(block))
    // Without it the last empty line has no height and takes no caret.
    const body = bodyOf(block)
    if (!body || body.endsWith('\n')) node.append(element('br'))
    this.drawn.set(block.id, { block, shape: now, node })
    return node
  }
  private render(): void {
    const { blocks } = this.doc, listed = (block: EditBlock) => block.kind === 'li' || (this.options.flat && (block.kind === 'p' || block.kind === 'quote'))
    const nodes = blocks.map(block => this.draw(block)), order = blocks.map((block, index) => `${block.id}:${nodes[index].tagName}:${listed(block) ? 1 : 0}`).join()
    // Nested items are shown against the first of their list.
    if (order !== this.order) {
      const top: HTMLElement[] = []
      let list: HTMLElement | null = null, items: HTMLElement[] = []
      const close = () => { list?.replaceChildren(...items); list = null; items = [] }
      if (this.options.title !== null) { const title = element('h2'); title.dataset.title = ''; title.setAttribute('contenteditable', 'false'); title.textContent = this.options.title; top.push(title) }
      blocks.forEach((block, index) => {
        if (!listed(block)) { close(); top.push(nodes[index]); return }
        if (!list) { list = element('ul'); top.push(list) }
        items.push(nodes[index])
      })
      close()
      // One change of the page, however much of it is new.
      this.root.replaceChildren(...top)
      this.order = order
      const alive = new Set(blocks.map(block => block.id))
      for (const id of this.drawn.keys()) if (!alive.has(id)) this.drawn.delete(id)
    }
  }
  /** Draws a part again although the model did not change: an input method wrote into it. */
  private redraw(from: number, to: number): void {
    for (let b = from; b <= to && b < this.doc.blocks.length; b++) this.forget(this.doc.blocks[b].id)
    this.order = null
    this.render()
  }

  private forget(id: number): void { const known = this.drawn.get(id); if (known) this.drawn.set(id, { ...known, block: null, shape: '' }) }

  // ─── Places ────────────────────────────────────────────────────────────────

  private placeOf(container: Node | null, offset: number): Place | null {
    if (!container || !this.root.contains(container)) return null
    const host = (container instanceof Element ? container : container.parentElement)!.closest<HTMLElement>('[data-b]')
    if (host && this.root.contains(host)) {
      const b = this.doc.blocks.findIndex(block => block.id === Number(host.dataset.b))
      if (b < 0) return null
      const lead = document.createRange()
      lead.selectNodeContents(host)
      lead.setEnd(container, offset)
      return clampPlace(this.doc, { b, o: lead.toString().length })
    }
    // Between blocks: the start of the next one, or the end of the page.
    const point = document.createRange()
    point.setStart(container, offset)
    for (let b = 0; b < this.doc.blocks.length; b++) {
      const node = this.drawn.get(this.doc.blocks[b].id)!.node
      if (point.comparePoint(node, 0) >= 0) return { b, o: 0 }
    }
    return endOf(this.doc)
  }
  selection(): EditSelection | null {
    const selection = getSelection()
    if (!selection?.rangeCount) return null
    const anchor = this.placeOf(selection.anchorNode, selection.anchorOffset), focus = this.placeOf(selection.focusNode, selection.focusOffset)
    return anchor && focus && { anchor, focus }
  }
  private point({ b, o }: Place): [Node, number] {
    const { node } = this.drawn.get(this.doc.blocks[b].id)!, walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let left = o, last: Text | null = null
    for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
      if (left <= text.data.length) return [text, left]
      left -= text.data.length
      last = text
    }
    return last ? [last, last.data.length] : [node, 0]
  }
  select({ anchor, focus }: EditSelection): void {
    const selection = getSelection()
    if (!selection) return
    selection.setBaseAndExtent(...this.point(clampPlace(this.doc, anchor)), ...this.point(clampPlace(this.doc, focus)))
    this.reveal()
  }
  private reveal(): void {
    const selection = getSelection(), host = selection?.focusNode && (selection.focusNode instanceof Element ? selection.focusNode : selection.focusNode.parentElement)
    if (!selection?.rangeCount || !host || !this.root.contains(host)) return
    const range = document.createRange()
    range.setStart(selection.focusNode!, selection.focusOffset)
    const box = range.getClientRects?.()[0] ?? host.getBoundingClientRect(), page = this.root.getBoundingClientRect(), scale = page.height / this.root.offsetHeight || 1
    if (box.bottom > page.bottom - 36) this.root.scrollTop += (box.bottom - page.bottom + 36) / scale
    else if (box.top < page.top) this.root.scrollTop -= (page.top - box.top) / scale
  }

  // ─── Editing ───────────────────────────────────────────────────────────────

  private commit(edit: Edit, typed = false): void {
    const before = this.selection() ?? { anchor: edit.caret, focus: edit.caret }
    if (edit.doc !== this.doc) {
      // A run of typing is one step of undo, until the caret moves or a pause.
      const goes = typed && this.typing && Date.now() - this.typing.at < 1200 && this.typing.place.b === before.focus.b && this.typing.place.o === before.focus.o
      if (!goes) { this.undone.push({ doc: this.doc, selection: before }); if (this.undone.length > 400) this.undone.shift() }
      this.redone = []
      this.typing = typed ? { at: Date.now(), place: edit.caret } : null
      this.doc = edit.doc
      this.render()
      this.options.onChange()
    } else this.typing = null
    this.select({ anchor: edit.caret, focus: edit.caret })
  }
  private travel(from: Moment[], to: Moment[]): void {
    const moment = from.pop()
    if (!moment) return
    to.push({ doc: this.doc, selection: this.selection() ?? moment.selection })
    this.typing = null
    this.doc = moment.doc
    this.render()
    this.select(moment.selection)
    this.options.onChange()
  }
  undo(): void { this.travel(this.undone, this.redone) }
  redo(): void { this.travel(this.redone, this.undone) }

  /** The document without the selection, and where the caret then is. */
  private cleared([from, to]: [Place, Place]): Edit { return from.b === to.b && from.o === to.o ? { doc: this.doc, caret: from } : deleteRange(this.doc, from, to) }
  private range(): [Place, Place] | null { const now = this.selection(); return now && ordered(now.anchor, now.focus) }
  private then(edit: Edit, next: (doc: EditDoc, place: Place) => Edit): Edit { return next(edit.doc, edit.caret) }

  private key(event: KeyboardEvent): void {
    if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'z') { event.preventDefault(); if (event.shiftKey) this.redo(); else this.undo() }
    else if (key === 'y' && event.ctrlKey && !event.metaKey) { event.preventDefault(); this.redo() }
  }
  private beforeInput(event: InputEvent): void {
    if (this.composing || event.isComposing || event.inputType.includes('Composition')) return
    event.preventDefault()
    const range = this.range()
    if (!range) return
    const collapsed = range[0].b === range[1].b && range[0].o === range[1].o, { inputType } = event
    switch (inputType) {
      case 'insertText': return this.insert(event.data ?? event.dataTransfer?.getData('text/plain') ?? '', this.target(event) ?? range, true)
      case 'insertReplacementText': case 'insertFromYank': case 'insertTranspose': return this.insert(event.data ?? event.dataTransfer?.getData('text/plain') ?? '', this.target(event) ?? range, false)
      case 'insertFromPaste': case 'insertFromDrop': case 'insertFromPasteAsQuotation': return this.paste(textOf(event.dataTransfer) || (event.data ?? ''))
      case 'insertParagraph': return this.commit(this.then(this.cleared(range), insertParagraph))
      case 'insertLineBreak': return this.commit(this.then(this.cleared(range), insertLineBreak))
      case 'historyUndo': return this.undo()
      case 'historyRedo': return this.redo()
    }
    if (!inputType.startsWith('delete')) return
    if (!collapsed) return this.commit(this.cleared(range))
    if (inputType === 'deleteContentBackward') return this.commit(this.erase(range[0]), true)
    if (inputType === 'deleteContentForward') return this.commit(deleteForward(this.doc, range[0]), true)
    // By the word or the line: the browser knows how far.
    const target = this.target(event)
    if (!target || (target[0].b === target[1].b && target[0].o === target[1].o)) return this.commit(inputType.endsWith('Forward') ? deleteForward(this.doc, range[0]) : this.erase(range[0]))
    if (target[0].b !== target[1].b) return this.commit(inputType.endsWith('Forward') ? deleteForward(this.doc, { b: range[0].b, o: range[0].o }) : this.erase({ b: range[0].b, o: range[0].o }))
    this.commit(this.cleared(target))
  }
  private target(event: InputEvent): [Place, Place] | null {
    const [target] = event.getTargetRanges?.() ?? []
    const from = target && this.placeOf(target.startContainer, target.startOffset), to = target && this.placeOf(target.endContainer, target.endOffset)
    return from && to ? ordered(from, to) : null
  }
  /** A break nobody sees goes with the character before it. */
  private erase(place: Place): Edit {
    const block = this.doc.blocks[place.b], body = bodyOf(block), last = body[place.o - 1], hidden = block.soft && last === '\n' && shown(block, last, body.slice(0, place.o - 1)) === '​'
    const edit = deleteBackward(this.doc, place)
    return hidden ? this.then(edit, deleteBackward) : edit
  }
  private insert(text: string, range: [Place, Place], typed: boolean): void {
    if (text.includes('\n')) return this.commit(this.then(this.cleared(range), (doc, place) => insertLines(doc, place, text)))
    const collapsed = range[0].b === range[1].b && range[0].o === range[1].o
    this.commit(this.then(this.cleared(range), (doc, place) => insertText(doc, place, text)), typed && collapsed)
  }
  private paste(text: string): void {
    const range = this.range()
    if (range && text) this.commit(this.then(this.cleared(range), (doc, place) => insertLines(doc, place, text)))
  }
  private copy(event: ClipboardEvent, cut: boolean): void {
    const range = this.range()
    if (!range || (range[0].b === range[1].b && range[0].o === range[1].o)) return
    event.preventDefault()
    event.clipboardData?.setData('text/plain', rangeText(this.doc, ...range))
    if (cut) this.commit(this.cleared(range))
  }
  private drag(event: DragEvent): void {
    const range = this.range()
    this.dragged = range && (range[0].b !== range[1].b || range[0].o !== range[1].o) ? range : null
    if (this.dragged) event.dataTransfer?.setData('text/plain', rangeText(this.doc, ...this.dragged))
  }
  private drop(event: DragEvent): void {
    event.preventDefault()
    const { dragged } = this, text = textOf(event.dataTransfer), caret = document.caretRangeFromPoint?.(event.clientX, event.clientY), place = caret && this.placeOf(caret.startContainer, caret.startOffset)
    this.dragged = null
    if (!place || !text) return
    if (!dragged) return this.commit(insertLines(this.doc, place, text))
    // Words dragged inside the page move.
    const [from, to] = dragged, after = (a: Place, b: Place) => a.b > b.b || (a.b === b.b && a.o >= b.o)
    if (after(place, from) && !after(place, to)) return
    if (after(place, to)) {
      const added = insertLines(this.doc, place, text), moved = this.lift(added.doc, from, to), gone = added.doc.blocks.length - moved.blocks.length
      const lost = added.caret.b === to.b && from.b === to.b && !gone ? to.o - from.o : added.caret.b === to.b && from.b !== to.b ? to.o - from.o : 0
      return this.commit({ doc: moved, caret: clampPlace(moved, { b: added.caret.b - gone, o: added.caret.o - lost }) })
    }
    const lifted = this.lift(this.doc, from, to)
    this.commit(insertLines(lifted, clampPlace(lifted, place), text))
  }
  /** The document without the words; blocks they were all of go with them. */
  private lift(doc: EditDoc, from: Place, to: Place): EditDoc {
    const left = deleteRange(doc, from, to).doc, block = left.blocks[from.b]
    return block && !bodyOf(block) && left.blocks.length > 1 ? { ...left, blocks: left.blocks.filter((_, index) => index !== from.b) } : left
  }

  // ─── Input methods ─────────────────────────────────────────────────────────

  private composeStart(): void {
    const range = this.range()
    this.composing = { range: range && range[0].b !== range[1].b ? range : null, data: '' }
    this.typing = null
  }
  /** What the input method left on the page, as an edit of the model. */
  private composed(data: string): Edit | null {
    const { range } = this.composing!
    if (range) return this.then(this.cleared(range), (doc, place) => insertText(doc, place, data))
    for (let b = 0; b < this.doc.blocks.length; b++) {
      const block = this.doc.blocks[b], { node } = this.drawn.get(block.id)!, body = bodyOf(block), was = shown(block, body, ''), now = this.root.contains(node) ? node.textContent ?? '' : was
      if (now === was) continue
      return this.typedOver(this.doc, b, was, now)
    }
    return null
  }
  private typedOver(doc: EditDoc, b: number, was: string, now: string): Edit {
    let head = 0, tail = 0
    while (head < was.length && head < now.length && was[head] === now[head]) head++
    while (tail < was.length - head && tail < now.length - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++
    const gone = head < was.length - tail ? deleteRange(doc, { b, o: head }, { b, o: was.length - tail }) : { doc, caret: { b, o: head } }
    return insertText(gone.doc, gone.caret, now.slice(head, now.length - tail).replace(/\u00a0/g, ' '))
  }
  private composeEnd(data: string): void {
    if (!this.composing) return
    const edit = this.composed(data || this.composing.data), { range } = this.composing
    this.composing = null
    const from = range?.[0].b ?? edit?.caret.b ?? 0, caret = edit?.caret ?? this.range()?.[0] ?? endOf(this.doc)
    if (edit && edit.doc !== this.doc) {
      this.undone.push({ doc: this.doc, selection: { anchor: range?.[0] ?? edit.caret, focus: range?.[1] ?? edit.caret } })
      this.redone = []
      this.doc = edit.doc
    }
    // The browser's own elements go: the page is the model again.
    if (range) this.drawn.clear()
    this.redraw(from, from)
    this.select({ anchor: caret, focus: caret })
    if (edit) this.options.onChange()
  }
  /** Half-composed words count when the page goes away with them. */
  settle(): void { if (this.composing) { const edit = this.composed(this.composing.data); this.composing = null; if (edit) { this.doc = edit.doc; this.drawn.clear(); this.redraw(0, 0); this.options.onChange() } } }
  get busy(): boolean { return this.composing !== null }

  /** An edit no event announced (an extension, a script, a test): the page is read, block by block. */
  private input(): void {
    if (this.composing) return
    const { doc } = this, at = this.selection()?.focus
    let caret: Place | null = null
    const blocks: EditBlock[] = []
    for (const block of doc.blocks) {
      const { node } = this.drawn.get(block.id)!, was = shown(block, bodyOf(block), '')
      if (!this.root.contains(node)) continue
      const now = node.textContent ?? ''
      if (now === was) { blocks.push(block); continue }
      const edit = this.typedOver({ ...doc, blocks: [block] }, 0, was, now)
      blocks.push(edit.doc.blocks[0])
      caret = { b: blocks.length - 1, o: edit.caret.o }
    }
    if (blocks.length === doc.blocks.length && !caret) return
    const next = blocks.length ? { ...doc, blocks } : deleteRange(doc, { b: 0, o: 0 }, endOf(doc)).doc
    this.undone.push({ doc, selection: { anchor: at ?? { b: 0, o: 0 }, focus: at ?? { b: 0, o: 0 } } })
    this.redone = []
    this.doc = next
    if (caret) this.forget(this.doc.blocks[caret.b].id)
    this.order = null
    this.render()
    caret = clampPlace(this.doc, caret ?? { b: 0, o: 0 })
    this.select({ anchor: caret, focus: caret })
    this.options.onChange()
  }
}
