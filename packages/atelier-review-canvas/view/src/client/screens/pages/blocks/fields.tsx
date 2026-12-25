import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../../../../../../view-ui/Controls'
import { createContext, useContext, useLayoutEffect, useRef, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import { MobileInlineMarkdown as Inline, MobileMarkdown } from '../../MobileConversation'
import { FailureLine } from './answer-blocks'
import { useBlocksEnv } from './blocks-env'
import { rangeOf } from './comment-anchors'
import { useFeedback } from './feedback'
import type { PageEdits, TextSession } from './page-edits'
import { drawForEdit, readEdited, type Drawn, type EditMode } from './text-edit'

/**
 * Text fields of a blocks page (docs/page-blocks.md, Text edits). A field reads as the page draws it; 編輯 in its
 * popover turns it into an editor in the same place and look (text-edit.ts). Typing is saved once it rests and when
 * the editor closes; an input method's composition is never saved half-way. While a field has unsaved words a read
 * never replaces them; a field changed meanwhile keeps the person's words and asks which stay (用我的 / 用新的).
 */

/** The block the fields below belong to: `s2.b4`, or `r1.<columnId>` on a columns page. */
export const BlockPath = createContext('')
export const useBlockPath = () => useContext(BlockPath)

const SHELL = { markdown: 'mobile-markdown agent-md rich-markdown', inline: 'mobile-markdown rich-markdown md-inline' }

/**
 * One text field at `path`. `mode`: `markdown` and `plain` are blocks of text, `inline` and `line` one line
 * (`line` shown as typed, as titles and labels are). `read` draws it when it is not being edited.
 */
export function Field({ at, value, mode, className, read }: { at: string; value: string; mode: EditMode; className?: string; read?: (text: string) => ReactNode }) {
  const block = useBlockPath(), path = block ? `${block}.${at}` : at
  const { edits, surface } = useBlocksEnv()
  const feedback = useFeedback(edits)
  const session = edits.text(path), shown = session?.text ?? value
  const Tag = mode === 'markdown' || mode === 'plain' ? 'div' : 'span'
  const names = ['bk-field', mode === 'markdown' && 'bk-md', className].filter(Boolean).join(' ')
  if (feedback.editing?.path === path && feedback.editing.surface === surface) return <><FieldEditor Tag={Tag} className={names} path={path} value={value} mode={mode} select={feedback.editing.select}/><FieldState path={path} session={session} edits={edits}/></>
  const words = read ? read(shown) : mode === 'markdown' ? <MobileMarkdown tone="rich">{shown}</MobileMarkdown> : mode === 'inline' ? <Inline>{shown}</Inline> : shown
  return <><Tag className={names} data-path={path}>{words}</Tag>{session && <FieldState path={path} session={session} edits={edits}/>}</>
}

/** A save that failed, or a field someone else changed meanwhile. */
function FieldState({ path, session, edits }: { path: string; session: TextSession | null; edits: PageEdits }) {
  useUiLocale()
  if (session?.conflict) return <span className="bk-failure" role="alert">
    <span>{session.conflict.current === null ? uiText('這一段已經不在頁面上了，你寫的還在這裡。') : uiText('這一段剛被改過，你寫的還在這裡。')}</span>
    {session.conflict.current !== null && <Button type="button" className="bk-small-btn" onClick={() => edits.keepMine(path)}>{uiText("用我的")}</Button>}
    <Button type="button" className="bk-small-btn" onClick={() => edits.takeTheirs(path)}>{session.conflict.current === null ? uiText('捨棄') : uiText('用新的')}</Button>
  </span>
  return session?.failure ? <FailureLine failure={session.failure}/> : null
}

/**
 * The field as an editor: the browser edits the words natively (input methods included); what it shows is read back
 * on every input outside a composition, and once more when the editor closes. React draws only the empty element.
 */
function FieldEditor({ Tag, className, path, value, mode, select }: { Tag: 'div' | 'span'; className: string; path: string; value: string; mode: EditMode; select: [number, number] | null }) {
  useUiLocale()
  const { edits } = useBlocksEnv()
  const feedback = useFeedback(edits)
  const root = useRef<HTMLElement>(null), drawn = useRef<Drawn | null>(null), composing = useRef(false), open = useRef(false), composedAt = useRef(0)
  const version = edits.text(path)?.version ?? 0
  const read = () => { const node = root.current; return node && drawn.current ? readEdited(node, drawn.current) : null }
  const typed = () => { if (composing.current) return; const text = read(); if (text !== null) edits.typeText(path, value, text) }
  const close = useRef(() => {})
  close.current = () => {
    if (!open.current) return
    open.current = false
    // Half-composed words count when the editor goes away with them.
    composing.current = false
    typed()
    edits.focusText(path, value, false)
    if (feedback.editing?.path === path) feedback.set({ editing: null })
  }
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    drawn.current = drawForEdit(node, mode, edits.text(path)?.text ?? value)
    edits.focusText(path, value, true)
    open.current = true
    node.focus({ preventScroll: true })
    const selection = node.ownerDocument.getSelection()
    const range = select ? rangeOf(node, select[0], select[1]) : null
    if (selection) {
      selection.removeAllRanges()
      if (range) selection.addRange(range)
      else { const end = node.ownerDocument.createRange(); end.selectNodeContents(node); end.collapse(false); selection.addRange(end) }
    }
    // A new paragraph is a paragraph, not a bare line.
    if (mode === 'markdown') try { node.ownerDocument.execCommand('defaultParagraphSeparator', false, 'p') } catch { /* not every engine has it */ }
  }, [path, version])
  // Closing the page or the editor keeps what was typed.
  useLayoutEffect(() => () => close.current(), [])
  const key = (event: KeyboardEvent) => {
    // Safari sends the Enter that commits a composition after compositionend, without isComposing.
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229 || Date.now() - composedAt.current < 60) return
    const one = mode === 'inline' || mode === 'line'
    if (event.key === 'Escape' || (event.key === 'Enter' && (one || event.metaKey || event.ctrlKey))) { event.preventDefault(); event.stopPropagation(); root.current?.blur(); close.current() }
  }
  const paste = (event: ClipboardEvent) => {
    event.preventDefault()
    let text = event.clipboardData.getData('text/plain')
    if (mode === 'inline' || mode === 'line') text = text.replace(/\s*\n\s*/g, ' ')
    if (text) event.currentTarget.ownerDocument.execCommand('insertText', false, text)
  }
  const props = {
    ref: root as never, 'data-editing': '', contentEditable: mode === 'plain' || mode === 'line' ? 'plaintext-only' as const : true, suppressContentEditableWarning: true,
    role: 'textbox', 'aria-multiline': mode === 'markdown' || mode === 'plain', 'aria-label': uiText('編輯文字'), spellCheck: false,
    onInput: typed, onKeyDown: key, onPaste: paste, onBlur: () => close.current(),
    onCompositionStart: () => { composing.current = true }, onCompositionEnd: () => { composing.current = false; composedAt.current = Date.now(); typed() }
  }
  // Inside the renderer's own wrappers, so the words keep their look while they are edited.
  if (mode === 'markdown') return <div className={className} data-path={path} data-editing=""><div {...props} className={SHELL.markdown}/></div>
  if (mode === 'inline') return <span className={className} data-path={path} data-editing=""><span className={SHELL.inline}><span {...props}/></span></span>
  if (mode === 'plain') return <div className={className} data-path={path} data-editing=""><div className="mobile-markdown agent-md"><div className="mobile-copy-block"><pre {...props}/></div></div></div>
  return <Tag {...props} className={className} data-path={path}/>
}
