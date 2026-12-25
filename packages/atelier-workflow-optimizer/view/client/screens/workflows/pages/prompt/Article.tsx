import { List, ListItem } from '../../../../../../../../view-ui/Layout'
import { forwardRef, Fragment, memo, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { placeKey, placeOf, type Place } from './align'
import type { PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { isCjk, outcomeOf, promptBlocks, segments, sentenceDecision, sentenceText, type Block, type DraftSentences, type ListMark, type PromptLanguage, type ProposalChanges } from './document'

const flag = (on: boolean) => on ? '' : undefined

export interface ArticleProps {
  view: PromptView
  language: PromptLanguage
  title: string | null
  on: boolean
  /** The card on screen. */
  shown: string | null
  draft: DraftSentences
  changes: ProposalChanges | null
  editable: boolean
  onMark: (place: Place, event: { clientX: number; clientY: number } | null) => void
  onPeek: (place: Place) => void
  onLeave: () => void
  className?: string
  style?: CSSProperties
  /** Every sentence is a row of one list, as a narrow screen reads it. */
  flat?: boolean
}

const flatten = (blocks: readonly Block[]): Block[] => blocks.reduce<Block[]>((out, block) => {
  const last = out.at(-1)
  if (!('items' in block)) return [...out, block]
  const list = { type: 'ul' as const, start: block.start, items: block.items, marks: block.type === 'ul' ? block.marks : block.items.map((): ListMark => ({ depth: 0, number: null })), hard: block.type === 'ul' ? block.hard : block.items.map(() => block.hard) }
  if (last?.type !== 'ul') return [...out, list]
  return [...out.slice(0, -1), { ...last, items: [...last.items, ...list.items], marks: [...last.marks, ...list.marks], hard: [...last.hard, ...list.hard] }]
}, [])

const MARKS = '.pe-mark[role]'
/** Findings are stops of the Tab key; among the other sentences one is, and the arrow keys move it. */
function travel(event: KeyboardEvent<HTMLElement>) {
  const mark = (event.target as Element).closest<HTMLElement>(MARKS), article = event.currentTarget
  if (!mark || event.altKey || event.ctrlKey || event.metaKey) return
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[event.key]
  if (!step) return
  if (event.shiftKey) {
    const selection = getSelection(), words = mark.closest('.pe-words')
    // The first press takes the sentence; the next ones are the browser's own.
    if (!selection || !words || !Number.isFinite(step) || (!selection.isCollapsed && article.contains(selection.anchorNode))) return
    event.preventDefault()
    const range = document.createRange()
    range.selectNodeContents(words)
    if (step > 0) selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset)
    else selection.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset)
    return
  }
  const marks = [...article.querySelectorAll<HTMLElement>(MARKS)]
  const next = marks[Math.max(0, Math.min(marks.length - 1, step === -Infinity ? 0 : step === Infinity ? marks.length - 1 : marks.indexOf(mark) + step))]
  event.preventDefault()
  next?.focus()
}
/**
 * A drag that starts at the first letter of something focusable selects nothing
 * in Chrome: the focus it takes clears the selection that begins outside it. So
 * a mark takes the focus when it is clicked, not when it is pressed.
 */
function press(event: MouseEvent<HTMLElement>) {
  const mark = (event.target as Element).closest<HTMLElement>(`${MARKS}[tabindex]`)
  if (!mark || event.button) return
  const stop = mark.getAttribute('tabindex')!
  mark.removeAttribute('tabindex')
  window.addEventListener('mouseup', () => mark.setAttribute('tabindex', stop), { once: true, capture: true })
}
function rove(event: FocusEvent<HTMLElement>) {
  const mark = (event.target as Element).closest<HTMLElement>(MARKS)
  if (mark?.dataset.kind !== 'plain') return
  for (const other of event.currentTarget.querySelectorAll<HTMLElement>(`${MARKS}[data-kind='plain'][tabindex='0']`)) other.tabIndex = -1
  mark.tabIndex = 0
}

/** How wide a cell reads in a face of one width. */
const cellWidth = (text: string) => [...text].reduce((sum, char) => sum + (/[\u1100-\uffef]/.test(char) ? 2 : 1), 0)
const columnsOf = (rows: ReadonlyArray<{ text: string }>): number[] => rows.reduce<number[]>((widths, { text }) => { text.split('|').slice(1).forEach((cell, at) => { widths[at] = Math.max(widths[at] ?? 0, cellWidth(cell)) }); return widths }, [])
/** The words of a row with its cells under each other; no character is added or left out. */
function cells(text: string, widths: readonly number[], at: { column: number; used: number }): ReactNode[] {
  return text.split(/(\|)/).map((part, index) => {
    if (part !== '|') { at.used += cellWidth(part); return part }
    const pad = at.column < 0 ? 0 : Math.max(0, (widths[at.column] ?? 0) - at.used)
    at.column++
    at.used = 0
    return <span key={index} className="wfp-pipe" style={{ marginLeft: `${pad}ch` }}>|</span>
  })
}

/** The prompt as a page: paragraphs and lists, the words at fault underlined by kind. */
export const Article = memo(forwardRef<HTMLElement, ArticleProps>(function Article({ view, language, title, on, shown, draft, changes, editable, onMark, onPeek, onLeave, className = 'wfp-article', style, flat = false }, ref) {
  const own = promptBlocks(view), blocks = flat ? flatten(own) : own
  const stop = view.sentences.findIndex((_, index) => segments(view, index, language).some(part => part.mark && !part.issue))
  const sentence = (index: number, widths?: readonly number[]) => {
    const row = { column: -1, used: 0 }, words = (text: string): ReactNode => widths ? cells(text, widths, row) : text
    const parts = segments(view, index, language), issues = parts.filter(part => part.issue), first = issues[0]?.issue
    const decision = sentenceDecision(view, index), change = changes?.sentences.get(index)
    const edited = draft.changed.get(index)
    const kind = changes ? undefined : draft.removed.has(index) ? 'delete' : edited !== undefined ? 'edit' : decision?.choice.kind
    const fresh = changes ? change?.kind === 'swap' ? change.text : '' : edited ?? (decision?.choice.kind === 'edit' ? decision.choice.text : '')
    const attributes = {
      'data-i': index, 'data-issue': flag(!!first), 'data-decision': kind === 'instruct' ? 'ask' : kind, 'data-change': change?.kind,
      ...(first ? { onMouseEnter: () => onPeek(placeOf(view, index, first)), onMouseLeave: onLeave }
        : change && outcomeOf(view, index) ? { onMouseEnter: () => onPeek(placeOf(view, index, null)), onMouseLeave: onLeave } : {})
    }
    const body = <>
      <span className="pe-words">{parts.map((part, at) => {
        if (!part.mark) return <Fragment key={at}>{words(part.text)}</Fragment>
        const about = placeOf(view, index, part.issue), key = placeKey(view, about), opens = on && (editable || !!part.issue)
        return <span key={at} role="button" tabIndex={!opens ? undefined : part.issue || index === stop ? 0 : -1} className="pe-mark" data-kind={part.issue?.kind ?? 'plain'} data-m={key} data-sel={flag(shown === key)} aria-haspopup="dialog" aria-expanded={shown === key}
          onClick={(event: MouseEvent<HTMLElement>) => { if (event.detail && getSelection()?.isCollapsed !== false) event.currentTarget.focus({ preventScroll: true }); onMark(about, event) }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onMark(about, null) } }}
          onMouseEnter={part.issue && part.issue !== first ? () => onPeek(about) : undefined} onFocus={part.issue ? () => onPeek(about) : undefined} onBlur={onLeave}>{words(part.text)}</span>
      })}</span><i className="wfp-badge"/><ins className="wfp-new">{fresh}</ins>
    </>
    return { attributes, body }
  }
  const added = (after: number): ReactNode[] => (changes?.added ?? draft.added).filter(item => item.after === after).map((item, at) => <ins key={`new:${after}:${at}`} className="wfp-added">{item.text}</ins>)
  /** What was written beside the sentences: shown where it goes, as the sentences are. */
  const raw = (block: { type: string; text: string; start: number }, widths?: readonly number[]) => {
    const change = changes ? changes.raw.get(block.start) : draft.raw.get(block.start), Tag = block.type === 'heading' ? 'h2' : block.type === 'code' ? 'pre' : 'p'
    return <Fragment key={`raw:${block.start}`}><Tag data-raw={block.start} data-change={change?.kind}>{change ? <span className="pe-words">{block.text}</span> : widths ? cells(block.text, widths, { column: -1, used: 0 }) : block.text}</Tag>{change?.kind === 'swap' && <Tag><ins className="wfp-added">{change.text}</ins></Tag>}</Fragment>
  }
  const rawAdded = (after: number): ReactNode[] => changes ? [] : draft.rawAdded.filter(item => item.after === after).map((item, at) => {
    const Tag = item.type === 'heading' ? 'h2' : item.type === 'code' ? 'pre' : 'p'
    return <Tag key={`fresh:${after}:${at}`}><ins className="wfp-added">{item.text}</ins></Tag>
  })
  const whole = (block: Block): ReactNode => {
    const widths = block.type === 'table' ? columnsOf(block.rows.map(row => ({ text: row.index === null ? row.text : sentenceText(view, row.index, language) }))) : []
    if (block.type === 'table') return <div key={`table:${block.start}`} className="wfp-table">{block.rows.map(row => {
      if (row.index === null) return raw({ type: 'line', text: row.text, start: row.start }, widths)
      const { attributes, body } = sentence(row.index, widths)
      return <Fragment key={row.start}><p {...attributes}>{body}</p>{added(row.index).map((item, at) => <p key={at}>{item}</p>)}</Fragment>
    })}</div>
    if (!('items' in block)) return raw(block)
    const key = `block:${block.items[0]}`
    if (block.type === 'ul') return <List key={key}>{block.items.map((index, at) => {
      const { attributes, body } = sentence(index), { depth, number } = block.marks[at]
      return <Fragment key={index}><ListItem {...attributes} data-depth={depth || undefined} data-number={number ?? undefined} data-hard={flag(block.hard[at])}>{body}</ListItem>{added(index).map((row, order) => <ListItem key={order} data-depth={depth || undefined}>{row}</ListItem>)}</Fragment>
    })}</List>
    return <p key={key} data-quote={flag(block.type === 'quote')} data-hard={flag(block.hard)}>{block.items.map((index, at) => {
      const { attributes, body } = sentence(index)
      return <Fragment key={index}>{at > 0 && (block.breaks[at] ? '\n' : !isCjk(sentenceText(view, index - 1, language)) ? ' ' : '')}<span className="pe-sentence" {...attributes}>{body}</span>{added(index).map((row, order) => <Fragment key={order}> {row}</Fragment>)}</Fragment>
    })}</p>
  }
  return <article ref={ref} className={className} data-language={language} data-in={flag(on)} inert={!on || undefined} style={style} onKeyDown={travel} onFocus={rove} onMouseDown={press}>
    {title !== null && <h2 data-title="">{title}</h2>}
    {added(-1).map((row, index) => <p key={`lead:${index}`}>{row}</p>)}
    {rawAdded(-1)}
    {blocks.map((block, at) => <Fragment key={block.type === 'ul' || block.type === 'p' || block.type === 'quote' ? `block:${block.items[0]}` : block.start}>{whole(block)}{flat ? null : rawAdded(at)}</Fragment>)}
    {flat && own.map((_, at) => rawAdded(at))}
  </article>
}))
