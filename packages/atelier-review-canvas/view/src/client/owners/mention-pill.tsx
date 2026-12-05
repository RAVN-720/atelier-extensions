import { ownerMentionPattern } from '../../shared/owner-mentions'

type Node = { type: string; value?: string; url?: string; children?: Node[]; data?: Record<string, unknown> }

/** Text inside these stays as typed: code is a value node, links already carry their own text. */
const SKIP = new Set(['link', 'linkReference'])

const pill = (handle: string, typed: string): Node => ({
  type: 'ownerMention',
  data: { hName: 'span', hProperties: { className: ['owner-mention-pill'], dataOwnerHandle: handle }, hChildren: [{ type: 'text', value: `@${typed}` }] }
})

function split(value: string, known: ReadonlySet<string>): Node[] | null {
  const out: Node[] = []
  let last = 0
  for (const match of value.matchAll(ownerMentionPattern())) {
    const handle = match[2].toLowerCase()
    if (!known.has(handle)) continue
    const at = match.index! + match[1].length
    if (at > last) out.push({ type: 'text', value: value.slice(last, at) })
    out.push(pill(handle, match[2]))
    last = at + 1 + match[2].length
  }
  if (!out.length) return null
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) })
  return out
}

function walk(node: Node, known: ReadonlySet<string>) {
  if (!node.children || SKIP.has(node.type)) return
  node.children = node.children.flatMap(child => {
    if (child.type === 'text' && child.value) return split(child.value, known) ?? [child]
    walk(child, known)
    return [child]
  })
}

/** remark plugin: `@handle` of a known owner becomes a pill; unknown handles and code stay plain text. */
export function remarkOwnerMentions({ handles }: { handles: readonly string[] }) {
  const known = new Set(handles.map(h => h.toLowerCase()))
  return (tree: Node) => { if (known.size) walk(tree, known) }
}

export type CanvasReference = { id: string; title: string }
export type CanvasReferencePart = string | { text: string; canvasId: string; pageNumber: number | null }
/** Shared literal tokenization for user messages and markdown text nodes. */
export function canvasReferenceParts(text: string, references: readonly CanvasReference[]): CanvasReferencePart[] {
  const canvases = [...references].sort((a, b) => b.title.length - a.title.length)
  const parts: CanvasReferencePart[] = []
  let offset = 0
  while (offset < text.length) {
    const at = text.indexOf('#', offset)
    if (at < 0) { parts.push(text.slice(offset)); break }
    parts.push(text.slice(offset, at))
    const canvas = canvases.find(entry => text.startsWith(`#${entry.title}`, at))
    if (!canvas) { parts.push('#'); offset = at + 1; continue }
    const end = at + canvas.title.length + 1, page = /^\/(\d+)/.exec(text.slice(end))
    offset = end + (page?.[0].length ?? 0)
    parts.push({ text: text.slice(at, offset), canvasId: canvas.id, pageNumber: page ? Number(page[1]) : null })
  }
  return parts
}
export function remarkCanvasReferences({ references }: { references: readonly CanvasReference[] }) {
  const visit = (node: Node) => {
    if (!node.children || SKIP.has(node.type)) return
    node.children = node.children.flatMap(child => {
      if (child.type === 'text' && child.value) return canvasReferenceParts(child.value, references).map(part => typeof part === 'string'
        ? { type: 'text', value: part } : { type: 'link', url: `canvas:${encodeURIComponent(part.canvasId)}/${part.pageNumber ?? ''}`, children: [{ type: 'text', value: part.text }] })
      visit(child)
      return [child]
    })
  }
  return visit
}
