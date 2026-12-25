import { forwardRef, useMemo, useRef, type CSSProperties } from 'react'
import { PromptDocumentEditor, type PromptDocumentEditorHandle } from '@atelier/prompt-editor'
import { savePage, type EditPage } from './page'
import type { PromptDecision } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'

export type EditorHandle = PromptDocumentEditorHandle
export interface EditorProps {
  page: EditPage | null
  title: string | null
  label: string
  article: () => HTMLElement | null
  onSave: (page: EditPage, saved: { text: string | null; reopened: PromptDecision[] }) => void
  className?: string
  flat?: boolean
  style?: CSSProperties
}

/** Prompt-specific decisions stay here; editing and flushing belong to the shared editor. */
export const Editor = forwardRef<EditorHandle, EditorProps>(function Editor({ page, title, label, article, onSave, className = 'wfp-article wfp-editor', flat = false, style }, ref) {
  const save = useRef(onSave)
  save.current = onSave
  const session = useMemo(() => page ? { get doc() { return page.doc }, title, flat, struck: (sentence: number) => page.decided.get(sentence)?.decision.choice.kind === 'delete' } : null, [page, title, flat])
  return <PromptDocumentEditor ref={ref} session={session} label={label} className={className} style={style} data-in={page ? '' : undefined}
    onOpen={(view, node) => {
      node.scrollTop = article()?.scrollTop ?? 0
      node.focus({ preventScroll: true })
      view.select({ anchor: { b: 0, o: 0 }, focus: { b: 0, o: 0 } })
      node.scrollTop = article()?.scrollTop ?? 0
    }} onChange={doc => {
      if (!page) return
      const saved = savePage(page, doc)
      for (const decision of saved.reopened) for (const [sentence, entry] of page.decided) if (entry.decision === decision) page.decided.delete(sentence)
      page.doc = doc
      save.current(page, saved)
    }}/>
})
