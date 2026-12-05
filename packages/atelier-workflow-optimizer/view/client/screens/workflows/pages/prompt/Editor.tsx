import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type CSSProperties } from 'react'
import { EditView } from './edit-view'
import { savePage, type EditPage } from './page'
import type { PromptDecision } from '../../../../../shared/contracts/workflow-prompts'

const flag = (on: boolean) => on ? '' : undefined
export interface EditorHandle { /** Hands over what was typed and not saved yet. Whether there was any. */ flush: () => boolean }
export interface EditorProps {
  /** The page being written on; null while the prompt is only read. */
  page: EditPage | null
  title: string | null
  label: string
  /** Where the article stood, so the page opens on the same lines. */
  article: () => HTMLElement | null
  onSave: (page: EditPage, saved: { text: string | null; reopened: PromptDecision[] }) => void
  className?: string
  flat?: boolean
  style?: CSSProperties
}
const PAUSE = 250

/** The page a person writes on. What was typed is saved after a pause, and at the latest when the page goes away. */
export const Editor = forwardRef<EditorHandle, EditorProps>(function Editor({ page, title, label, article, onSave, className = 'wfp-article wfp-editor', flat = false, style }, ref) {
  const root = useRef<HTMLDivElement>(null), flush = useRef<(() => boolean) | null>(null), save = useRef(onSave), from = useRef(article)
  save.current = onSave
  from.current = article
  useImperativeHandle(ref, () => ({ flush: () => flush.current?.() ?? false }), [])
  useLayoutEffect(() => {
    const node = root.current
    if (!page || !node) return
    let timer: ReturnType<typeof setTimeout> | undefined, dirty = false
    const store = () => {
      clearTimeout(timer)
      if (!dirty) return false
      dirty = false
      const saved = savePage(page, view.doc)
      // From here on the page speaks for these sentences itself.
      for (const decision of saved.reopened) for (const [sentence, entry] of page.decided) if (entry.decision === decision) page.decided.delete(sentence)
      page.doc = view.doc
      save.current(page, saved)
      return true
    }
    const view = new EditView({
      root: node, doc: page.doc, title, flat, struck: sentence => page.decided.get(sentence)?.decision.choice.kind === 'delete',
      // Half-composed syllables are not text yet.
      onChange: () => { dirty = true; clearTimeout(timer); timer = setTimeout(() => { if (!view.busy) store() }, PAUSE) }
    })
    flush.current = () => { view.settle(); return store() }
    node.scrollTop = from.current()?.scrollTop ?? 0
    node.focus({ preventScroll: true })
    view.select({ anchor: { b: 0, o: 0 }, focus: { b: 0, o: 0 } })
    node.scrollTop = from.current()?.scrollTop ?? 0
    // A window that goes away takes nothing with it that was typed.
    const last = () => { flush.current?.() }, hidden = () => { if (document.visibilityState === 'hidden') last() }
    addEventListener('pagehide', last)
    document.addEventListener('visibilitychange', hidden)
    return () => { removeEventListener('pagehide', last); document.removeEventListener('visibilitychange', hidden); last(); flush.current = null; view.destroy() }
  }, [page, title, flat])
  return <div ref={root} className={className} data-in={flag(!!page)} contentEditable={!!page} suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label} spellCheck={false} inert={!page || undefined} tabIndex={page ? 0 : -1} style={style}/>
})
