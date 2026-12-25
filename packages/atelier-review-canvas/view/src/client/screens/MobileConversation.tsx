import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button, Pressable, Input } from '../../../../../../view-ui/Controls'
// Vendored subset of the host's src/client/screens/MobileConversation.tsx: the Markdown
// renderer canvas replies and task pages use (canvas references, links, tables, copyable code and quotes).
// Local reply images are not shown here; an image renders as its alt text.
import './agent-markdown.css'
import './mobile-markdown.css'
import './rich-markdown.css'
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import { remarkOwnerMentions, remarkCanvasReferences, type CanvasReference } from '../owners/mention-pill'

function CopyBlock({ children, quote = false }: { children: ReactNode; quote?: boolean }) {
  useUiLocale()
  const ref = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')
  return (
    <div className="mobile-copy-block" ref={ref}>
      <Button variant="icon"
        type="button"
        aria-label={quote ? uiText('複製引用') : uiText('複製程式碼')}
        onClick={() => {
          const text = ref.current?.querySelector(quote ? 'blockquote' : 'pre')?.textContent ?? ''
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(text))
            .then(() => setStatus(uiText('已複製')))
            .catch(() => setStatus(uiText('無法複製')))
        }}
      >
        <Copy size={16} />
      </Button>
      {children}
      {status && <small role="status">{status}</small>}
    </div>
  )
}
type CanvasMarkdownSource = { canvasReferences?: readonly CanvasReference[]; onCanvasReference?: (canvasId: string, pageNumber: number | null) => void }
const CanvasMarkdownContext = createContext<CanvasMarkdownSource>({})
const markdownUrl = (url: string) => url.startsWith('canvas:') ? url : defaultUrlTransform(url)

// React reconciles Markdown's children by these component types. Keep them
// stable across polls so copy blocks stay mounted.
const markdownComponents: Components = {
  table: ({ children }) => <div className="mobile-markdown-table"><table>{children}</table></div>,
  pre: ({ children }) => <CopyBlock><pre>{children}</pre></CopyBlock>,
  blockquote: ({ children }) => <CopyBlock quote><blockquote>{children}</blockquote></CopyBlock>,
  a: function Link({ children, href }) {
    const { canvasReferences, onCanvasReference } = useContext(CanvasMarkdownContext)
    const match = /^canvas:([^/]+)\/(\d*)$/.exec(href ?? '')
    let canvasId = ''
    try { canvasId = match ? decodeURIComponent(match[1]) : '' } catch { /* Invalid links stay text. */ }
    if (match && onCanvasReference && canvasReferences?.some(canvas => canvas.id === canvasId)) return <Pressable type="button" className="cv-reference" onClick={event => { event.stopPropagation(); onCanvasReference(canvasId, match[2] ? Number(match[2]) : null) }}>{children}</Pressable>
    return /^https?:\/\//.test(href ?? '') ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>
  },
  img: ({ alt }) => <span>{alt || uiText('圖片附件')}</span>
}

// The rich tone (task notes and doc pages): task-list boxes as coloured check marks, colours from rich-markdown.css.
// The host also highlights fenced code; here code stays plain.
const richMarkdownComponents: Components = {
  ...markdownComponents,
  blockquote: ({ children }) => <blockquote>{children}</blockquote>,
  input: ({ type, checked }) => type === 'checkbox'
    ? <span className="rich-check" data-checked={checked || undefined} role="img" aria-label={checked ? uiText('已完成') : uiText('未完成')}>{checked && <Check size={12} strokeWidth={3} aria-hidden="true"/>}</span>
    : <Input type={type} disabled/>
}

/** `mentions`: handles of known owners; their `@handle` renders as a pill. `tone="rich"`: coloured headings and check marks. */
export function MobileMarkdown({ children, mentions, tone, canvasReferences, onCanvasReference }: { children: string; mentions?: readonly string[]; tone?: 'rich' } & CanvasMarkdownSource) {
  const key = mentions?.join(' ') ?? ''
  const plugins = useMemo(() => [remarkGfm, ...(key ? [[remarkOwnerMentions, { handles: key.split(' ') }]] : []), ...(canvasReferences ? [[remarkCanvasReferences, { references: canvasReferences }]] : [])], [key, canvasReferences])
  const canvasSource = useMemo(() => ({ canvasReferences, onCanvasReference }), [canvasReferences, onCanvasReference])
  const rendered = useMemo(() => <ReactMarkdown urlTransform={markdownUrl} remarkPlugins={plugins as never} components={tone === 'rich' ? richMarkdownComponents : markdownComponents}>{children}</ReactMarkdown>, [plugins, tone, children])
  return <CanvasMarkdownContext.Provider value={canvasSource}><div className={tone === 'rich' ? 'mobile-markdown agent-md rich-markdown' : 'mobile-markdown agent-md'}>
    {rendered}
  </div></CanvasMarkdownContext.Provider>
}

// One line of text (a table cell, a card): inline Markdown only, so block syntax shows as typed.
const inlineMarkdownComponents: Components = { ...richMarkdownComponents, p: ({ children }) => <>{children}</> }
const INLINE_ELEMENTS = ['p', 'a', 'code', 'em', 'strong', 'del', 'br', 'span']
const inlinePlugins = [remarkGfm]

/** Escapes what would start a block (heading, list, quote, rule, indented code), so "1. foo" or "# 3" stay as typed. */
export const inlineOnly = (text: string) => text
  .replace(/^[ \t]+/gm, '')
  .replace(/^([-=_*]{3,})[ \t]*$/gm, '\\$1')
  .replace(/^(#{1,6})(?=[ \t]|$)/gm, '\\$1')
  .replace(/^([>+\-*])(?=[ \t]|$)/gm, '\\$1')
  .replace(/^>/gm, '\\>')
  .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/gm, '$1\\$2')

/** Inline Markdown (`code`, **bold**, *emphasis*, links, ~~strike~~) in the rich tone, laid out as a span. */
export function MobileInlineMarkdown({ children }: { children: string }) {
  const rendered = useMemo(() => <ReactMarkdown urlTransform={markdownUrl} remarkPlugins={inlinePlugins} components={inlineMarkdownComponents}
    allowedElements={INLINE_ELEMENTS} unwrapDisallowed>{inlineOnly(children)}</ReactMarkdown>, [children])
  // The inner span: the rich rules style descendants (`:not(pre) > code`), not the container's own children.
  return <span className="mobile-markdown rich-markdown md-inline"><span>{rendered}</span></span>
}
