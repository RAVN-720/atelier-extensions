import { wasm } from './scorer-wasm.json'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The rows of the layer map table in docs/agent-instructions.md, in order. A test keeps them in sync. */
export const PROMPT_LAYERS = [
  { key: 'global', name: 'Global' },
  { key: 'system', name: 'Atelier system' },
  { key: 'project', name: 'Project' },
  { key: 'routing', name: 'Routing' },
  { key: 'stage', name: 'Stage' },
  { key: 'task', name: 'Task' }
] as const
export type PromptLayer = (typeof PROMPT_LAYERS)[number]['key']

/** Where a unit actually sits; each maps to one layer of the map. */
export const PLACEMENT_LAYER = {
  global_always: 'global',
  atelier_core: 'system',
  chat_only: 'system',
  stage_all: 'system',
  run_kind: 'system',
  stage_family: 'stage',
  project: 'project',
  doc: 'project',
  routing: 'routing',
  one_stage: 'stage'
} as const satisfies Record<string, PromptLayer>
export type Placement = keyof typeof PLACEMENT_LAYER

export type RunKind = 'chat' | 'stage' | 'owner' | 'subagent' | 'router'
/** Stands for "runs with no project" in `UnitScope.projects`. */
export const NO_PROJECT = ':none'
/** `projects` lists the projects whose runs the unit reaches (`NO_PROJECT` = runs with no project); absent means every project. */
export interface UnitScope { project?: string; projects?: readonly string[]; workflow?: string; node?: string }

/** Block kinds; per-kind budgets live in the scorer. */
export type BlockKind = 'global_file' | 'header' | 'core' | 'chat_rules' | 'stage_rules' | 'system_note' | 'shared_goal'
  | 'node_goal' | 'node_role' | 'workflow_prompt' | 'skill' | 'project_rules' | 'description' | 'repo_file' | 'doc' | 'charter' | 'preamble'

/** Who reads a block of each kind, as the contradiction judge is told beside the block's label. */
const AUDIENCE: Record<BlockKind, string> = {
  global_file: 'every agent run on this Mac',
  header: 'every Atelier chat, stage and owner run',
  core: 'every Atelier chat, stage and owner run',
  chat_rules: 'Atelier chats only',
  stage_rules: 'every workflow stage',
  system_note: 'the stages the engine adds it to',
  shared_goal: 'every stage built on it',
  node_goal: 'that one stage',
  node_role: 'that one stage',
  workflow_prompt: 'every stage of that workflow',
  skill: 'the stages it is bound to',
  project_rules: "that project's chats and stages",
  description: 'read when routing new work',
  repo_file: 'chats and stages in that checkout',
  doc: 'read on demand',
  charter: 'that owner run only',
  preamble: 'that subagent type only'
}

export interface CorpusBlock {
  id: string; kind: BlockKind; label: string; source: string; file: string | null; text: string
  placement: Placement; reaches: RunKind[]; scope: UnitScope
  /** A skill: its rule sentences, the only text units come from. The rest is read by the run and counted in the length, never judged. */
  rules?: string
  /** Enclosing instruction context supplied by the runtime, without duplicating its body. */
  context?: Array<{ text: string; source: string }>
  /** Previous homes of this text, used only to find retention candidates after a move. */
  previousSources?: string[]
}
export const PROJECT_DESCRIPTION_BLOCK = 'routing:project:'

export interface CorpusUnit {
  hash: string; text: string; layer: PromptLayer; placement: Placement
  /** `file:line`, `file#CONSTANT` or `db:<table>/<id>.<column>`; several when the same text sits in more than one block. */
  sources: string[]; blocks: string[]; files: Array<string | null>
  reaches: RunKind[]; scope: UnitScope
  /** Where the unit sits, for the judge: each block's label and audience, `; `-joined, capped. */
  where: string
  /** Source lineage; never displayed as a current source or counted as a duplicate. */
  previousSources?: string[]
  /** Stable source + heading path; chunks of one section share a key. */
  sections?: string[]
  /** Complete section text, once per source, for rules the prose parser omits (code, short commands). */
  retention?: Array<{ text: string; source: string; section: string; context?: Array<{ text: string; source: string }> }>
  /** Original local rules for deterministic checks and loss snapshots, never clipped. */
  rules?: Array<{ text: string; source: string }>
  /** Bullets, paragraphs and table rows as written, each judged for clarity on its own. Absent: the whole text is one item. */
  items?: Array<{ text: string; source: string }>
}
/** One stage node's run: its scope and the system notes the ticket engine adds to it. */
export interface StageNodeRun { workflow: string; node: string; projects?: readonly string[]; notes: string[] }
/** The blocks one run receives together (block ids); contradictions are searched within these. */
export interface RunBundle { id: string; kind: RunKind; project: string | null; blocks: string[] }
export interface UnavailableSource {
  key: 'repo' | 'global' | 'pointers'; label: string; reason: string; host?: string; workerId?: string
  /** Omitted for a whole origin; otherwise the source files whose rules must be held. */
  sources?: string[]
}
export interface Corpus { unavailable?: UnavailableSource[]; blocks: CorpusBlock[]; units: CorpusUnit[]; globalHashes: Record<string, string>; bundles: RunBundle[] }

export const hashText = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24)
export const sectionHash = (text: string, heading: string) => hashText(heading ? `${heading}\n${text}` : text)
export const normalizeUnit = (text: string) => text.replace(/\s+/g, ' ').trim()

const MIN_UNIT_CHARS = 12
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/
const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9`"'(*[㐀-鿿])|(?<=[。！？；])/
/** An item's text as one line, without its bullet marker. */
export const itemText = (text: string) => normalizeUnit(text.replace(BULLET, ''))

/** Splits instruction text into units with the 1-based line each starts on. */
export function splitUnits(text: string): Array<{ text: string; line: number }> {
  return scanUnits(text, 1)
}

/** Small enough for a pair plus question overhead at the 2k-token request floor, even in CJK. */
export const SECTION_CHAR_BUDGET = 600
export interface SectionPiece {
  text: string; line: number; section: string; original?: string; context: Array<{ text: string; line: number }>; rules: Array<{ text: string; line: number }>
  /** Clarity items starting in this piece; a cut item's fragments are items of their own. */
  items: Array<{ text: string; line: number }>
}

interface LineGroup { rows: number; line: number; judged: boolean }
const clarityItem = (text: string) => {
  const value = itemText(text)
  return value.length >= MIN_UNIT_CHARS && !/^[^:]{1,40}:$/.test(value)
}
// The section reader uses no scoring callbacks. Keep the compiled module
// but release any expanded memory once a large document has been read.
interface Reader {
  memory: WebAssembly.Memory
  section_text(length: number): number
  section_feed(first: boolean, done: boolean): number
  spans(): number
  outline_feed(first: boolean, last: boolean): number
  outline_spans(): number
  section_cut(sentences: boolean): number
  run_add(slot: number, kind: number, doc: boolean, mask: number, project: number): void
  run_load(kind: number, project: number): number
  run_slots(): number
}
let compiled: WebAssembly.Module | undefined
/** Both readers share a compiled scorer, with independent memories and callbacks. */
export function scorerModule() {
  return compiled ??= new WebAssembly.Module(Buffer.from(wasm, 'base64'))
}
let reader: Reader | undefined
function getReader() {
  const unused = () => { throw new Error('Unexpected score callback during corpus scan') }
  return reader ??= new WebAssembly.Instance(scorerModule(), { env: { idf: unused, compare: unused, together: unused } }).exports as unknown as Reader
}
/** Consume group metadata before its paragraph. No Wasm view survives a feed. */
function scanUnits(text: string, first: number, paragraph?: (body: string, line: number, groups: Map<number, LineGroup>) => void) {
  const rules: Array<{ text: string; line: number }> = []
  const groups = new Map<number, LineGroup>()
  const guest = getReader()
  reader = undefined
  const SINGLE = 0, PROSE = 2, TABLE = 3, PARAGRAPH = 4, CHUNK = 4096
  const push = (raw: string, line: number) => {
    const value = itemText(raw)
    if (value.length >= MIN_UNIT_CHARS && !/^[^:]{1,40}:$/.test(value)) rules.push({ text: value, line })
  }
  for (let offset = 0; offset < text.length; offset += CHUNK) {
    const chunk = text.slice(offset, offset + CHUNK)
    const ptr = guest.section_text(chunk.length)
    Buffer.from(guest.memory.buffer, ptr, chunk.length * 2).write(chunk, 'utf16le')
    const size = guest.section_feed(offset === 0, offset + chunk.length === text.length)
    const spans = new Uint32Array(guest.memory.buffer, guest.spans(), size)
    for (let i = 0; i < size; i += 5) {
      const kind = spans[i], line = first + spans[i + 3]
      if (kind === PARAGRAPH) {
        paragraph?.(text.slice(spans[i + 1], spans[i + 2]), line, groups)
        groups.clear()
        continue
      }
      if (paragraph) groups.set(line, { rows: spans[i + 4], line, judged: kind !== SINGLE })
      if (kind === SINGLE) continue
      const raw = text.slice(spans[i + 1], spans[i + 2]).trim()
      if (kind === PROSE) for (const sentence of raw.split(SENTENCE_END)) push(sentence, line)
      else if (kind === TABLE) push(raw.split('|').map(cell => cell.trim()).filter(Boolean).join(' — '), line)
      else push(raw, line)
    }
  }
  if (guest.memory.buffer.byteLength <= 1024 * 1024) reader = guest
  return rules
}

/** Heading-delimited sections; oversized sections pack paragraphs, then lines, then whitespace/codepoints. */
export function splitSections(text: string): SectionPiece[] {
  const out: SectionPiece[] = []
  const headings: Array<{ text: string; line: number }> = [], occurrences = new Map<string, number>()
  let section = '', start = 1, from = 0
  const flush = (end: number) => {
    const raw = text.slice(from, end)
    const first = raw.search(/\S/)
    if (first < 0) return
    const leading = first ? raw.lastIndexOf('\n', first) + 1 : 0
    for (let i = 0; i < leading; i++) if (raw.charCodeAt(i) === 10) start++
    // Avoid retaining an entire file through one small section.
    const body = raw.length - leading < text.length / 2 ? Buffer.from(raw.slice(leading), 'utf16le').toString('utf16le') : raw.slice(leading)
    type Item = { text: string; line: number }
    const pieces: Array<{ text: string; line: number; items: Item[] }> = []
    let chunk = '', chunkLine = start, chunkItems: Item[] = []
    const emit = () => { if (chunk.trim()) pieces.push({ text: chunk.trim(), line: chunkLine, items: chunkItems }); chunk = ''; chunkItems = [] }
    const append = (part: string, line: number, separator: string, items: Item[] = []) => {
      if (!part.trim()) return
      if (chunk && chunk.length + separator.length + part.length > SECTION_CHAR_BUDGET) emit()
      if (!chunk) chunkLine = line
      chunk += (chunk ? separator : '') + part
      chunkItems.push(...items)
    }
    const itemOf = (text: string, line: number): Item[] => clarityItem(text) ? [{ text: text.trim(), line }] : []
    /** Cuts an oversized part at its last sentence end within budget (`sentences`), else its last whitespace, else a codepoint. */
    const cutAll = (part: string, line: number, sentences: boolean, judged: boolean) => {
      emit()
      let rest = part, restLine = line
      while (rest.length > SECTION_CHAR_BUDGET) {
        const window = rest.slice(0, SECTION_CHAR_BUDGET + 1)
        const guest = getReader(), ptr = guest.section_text(window.length)
        Buffer.from(guest.memory.buffer, ptr, window.length * 2).write(window, 'utf16le')
        const result = guest.section_cut(sentences), cut = result & 65535
        const fragment = rest.slice(0, cut)
        append(fragment, restLine, '', judged ? itemOf(fragment, restLine) : []); emit()
        restLine += result >>> 16; rest = rest.slice(cut)
      }
      append(rest, restLine, '', judged ? itemOf(rest, restLine) : [])
    }
    // Collect intact rules before the section budget can split a sentence.
    const rules = scanUnits(body, start, (paragraph, line, groups) => {
      const rows = paragraph.split('\n')
      if (paragraph.length <= SECTION_CHAR_BUDGET) {
        const items = rows.flatMap((_, index) => {
          const group = groups.get(line + index)
          return group?.judged ? itemOf(rows.slice(index, index + group.rows).join('\n'), group.line) : []
        })
        append(paragraph, line, '\n\n', items); return
      }
      // Oversized: pack whole items, cutting a long one at sentence ends; fence lines keep the row path.
      emit()
      for (let index = 0; index < rows.length;) {
        const group = groups.get(line + index), count = group?.rows ?? 1
        const part = rows.slice(index, index + count).join('\n'), judged = group?.judged ?? false
        if (part.length <= SECTION_CHAR_BUDGET) append(part, line + index, '\n', judged ? itemOf(part, line + index) : [])
        else cutAll(part, line + index, group !== undefined, judged)
        index += count
      }
      emit()
    })
    emit()
    // Both sequences are ordered by source line. An equal boundary
    // belongs to the later piece, including repeated starts on long rows.
    let nextRule = 0
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]
      while (nextRule < rules.length && rules[nextRule].line < piece.line) nextRule++
      const first = nextRule, stop = pieces[i + 1]?.line ?? Infinity
      while (nextRule < rules.length && rules[nextRule].line < stop) nextRule++
      const local = rules.slice(first, nextRule)
      // A single rule keeps its normalized text; multiple items retain Markdown boundaries for the judge.
      const single = pieces.length === 1 && local.length === 1 && normalizeUnit(body.replace(BULLET, '')) === local[0].text
      out.push({ text: single ? local[0].text : piece.text, line: piece.line, section, context: headings.filter(Boolean).map(heading => ({ ...heading })), ...(i === 0 ? { original: body } : {}), rules: local,
        items: single ? [{ text: local[0].text, line: local[0].line }] : piece.items })
    }
  }
  // Snapshot sparse coordinates before the shared Wasm buffer grows in flush.
  const outline = getReader()
  const size = 4096
  for (let offset = 0; offset < text.length; offset += size) {
    const chunk = text.slice(offset, offset + size)
    const ptr = outline.section_text(chunk.length)
    Buffer.from(outline.memory.buffer, ptr, chunk.length * 2).write(chunk, 'utf16le')
    const count = outline.outline_feed(offset === 0, offset + chunk.length === text.length)
    if (!count) continue
    const spans = new Uint32Array(outline.memory.buffer, outline.outline_spans(), count).slice()
    for (let i = 0; i < count; i += 2) {
      const at = spans[i], line = spans[i + 1], end = text.indexOf('\n', at)
      const heading = text.slice(at, end < 0 ? text.length : end).match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*$/)
      if (!heading) continue
      flush(Math.max(from, at - 1))
      headings.length = heading[1].length - 1; headings.push({ text: heading[2], line })
      const path = headings.filter(Boolean).map(heading => heading.text).join(' / '), count = (occurrences.get(path) ?? 0) + 1
      occurrences.set(path, count); section = `${path} [${count}]`; start = line + 1
      from = end < 0 ? text.length : end + 1
    }
  }
  if (outline.memory.buffer.byteLength <= 1024 * 1024) reader = outline
  flush(text.length)
  return out
}

const readText = (path: string): string | null => { try { return readFileSync(path, 'utf8') } catch { return null } }
/** Line of a code constant's unit in its file, so a finding names file:line. */
function codeLine(repoRoot: string | null, file: string, text: string, cache: Map<string, string | null>): number | null {
  if (!repoRoot) return null
  if (!cache.has(file)) cache.set(file, readText(join(repoRoot, file)))
  const content = cache.get(file)
  if (!content) return null
  const probe = text.slice(0, 50).replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
  const index = content.indexOf(probe)
  if (index < 0) return null
  let line = 1
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++
  return line
}

/** Block entries shown in a unit's `where`; the rest are counted. */
export const WHERE_SHOWN = 3
const whereOf = (entries: string[]) => {
  const shown = entries.slice(0, WHERE_SHOWN).join('; ')
  return (entries.length > WHERE_SHOWN ? `${shown}; +${entries.length - WHERE_SHOWN} more` : shown).replace(/[[\]]/g, '')
}

/** Units, merged by text and heading context: one rule sitting in several blocks keeps every source, the widest placement first. */
export function unitsOf(blocks: CorpusBlock[], repoRoot: string | null = null): CorpusUnit[] {
  const byHash = new Map<string, CorpusUnit>(), files = new Map<string, string | null>(), wheres = new Map<string, string[]>()
  for (const block of blocks) {
    for (const piece of splitSections(block.rules ?? block.text)) {
      const section = [...(block.context ?? []).map(heading => heading.text), piece.section].filter(Boolean).join(' / ')
      const hash = sectionHash(piece.text, section)
      const entry = `${block.label}${piece.section ? ` / ${piece.section}` : ''}: ${AUDIENCE[block.kind]}`, entries = wheres.get(hash)
      if (!entries) wheres.set(hash, [entry]); else if (!entries.includes(entry)) entries.push(entry)
      const sourceAt = (line: number, text: string) => {
        if (!block.file) return block.source
        if (!block.source.includes('#')) return `${block.file}:${line}`
        const code = codeLine(repoRoot, block.file, text, files)
        return code ? `${block.file}:${code}` : block.source
      }
      const source = sourceAt(piece.line, piece.text)
      const sectionKey = `${block.source}::${section}`
      const rules = piece.rules.map(rule => ({ text: rule.text, source: sourceAt(rule.line, rule.text) }))
      const items = piece.items.map(item => ({ text: item.text, source: sourceAt(item.line, itemText(item.text)) }))
      const retention = piece.original === undefined ? [] : [{ text: piece.original, source, section: sectionKey,
        context: [...(block.context ?? []), ...piece.context.map(heading => ({ text: heading.text, source: sourceAt(heading.line, heading.text) }))] }]
      const existing = byHash.get(hash)
      if (!existing) {
        byHash.set(hash, { hash, text: piece.text, layer: PLACEMENT_LAYER[block.placement], placement: block.placement, sources: [source], blocks: [block.id], files: [block.file], reaches: [...block.reaches], scope: { ...block.scope }, where: '', previousSources: block.previousSources, sections: [sectionKey], retention, rules, items })
        continue
      }
      existing.retention?.push(...retention)
      existing.sections = [...new Set([...existing.sections ?? [], sectionKey])]
      if (block.previousSources?.length) existing.previousSources = [...new Set([...(existing.previousSources ?? []), ...block.previousSources])]
      existing.rules?.push(...rules.filter(rule => !existing.rules?.some(old => old.text === rule.text && old.source === rule.source)))
      existing.items?.push(...items.filter(item => !existing.items?.some(old => old.text === item.text && old.source === item.source)))
      if (!existing.blocks.includes(block.id)) { existing.sources.push(source); existing.blocks.push(block.id); existing.files.push(block.file) }
      existing.reaches = [...new Set([...existing.reaches, ...block.reaches])]
      for (const key of ['workflow', 'node'] as const) if (existing.scope[key] !== block.scope[key]) delete existing.scope[key]
      // A unit in several scoped blocks reaches the union of their projects; one unscoped copy reaches every project.
      if (existing.scope.project !== block.scope.project || existing.scope.projects || block.scope.projects) {
        const a = reach(existing.scope), b = reach(block.scope)
        delete existing.scope.project
        if (a && b) {
          const union = [...new Set([...a, ...b])].sort()
          if (union.length === 1) existing.scope.project = union[0]; else existing.scope.projects = union
        } else delete existing.scope.projects
      }
    }
  }
  for (const unit of byHash.values()) unit.where = whereOf(wheres.get(unit.hash) ?? [])
  return [...byHash.values()]
}

/** The projects whose runs a scope reaches; undefined means every project. */
export const reach = (scope: UnitScope): readonly string[] | undefined => scope.project ? [scope.project] : scope.projects

/** Two units can collide only when one run receives both. */
export function sameRun(a: Pick<CorpusUnit, 'reaches' | 'scope'>, b: Pick<CorpusUnit, 'reaches' | 'scope'>): boolean {
  if (!a.reaches.some(kind => b.reaches.includes(kind))) return false
  if (!(['project', 'workflow', 'node'] as const).every(key => !a.scope[key] || !b.scope[key] || a.scope[key] === b.scope[key])) return false
  const pa = reach(a.scope), pb = reach(b.scope)
  return !pa || !pb || pa.some(project => pb.includes(project))
}

/**
 * The blocks each kind of run receives together: one stage bundle per node and project it
 * runs for, one chat bundle per project (and no project), one per owner charter and per
 * subagent preamble. Linked docs, routing descriptions and the shared goals (already inside
 * node goals) are not loaded into a run as blocks of their own.
 */
export function runBundles(blocks: CorpusBlock[], nodes: StageNodeRun[], projects: string[]): RunBundle[] {
  // A corpus owns its index. Never cache an instance that has seen a run.
  const guest = getReader()
  reader = undefined
  const runs = ['stage', 'chat', 'owner', 'subagent']
  const present = new Set<string>(), kinds = ['global_file', 'header', 'core', 'project_rules', 'repo_file', 'chat_rules']
  const ids = new Map<string, number>()
  const projectId = (name: string | null) => {
    if (name === null) return 1
    if (!ids.has(name)) ids.set(name, ids.size + 2)
    return ids.get(name)!
  }
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], kind = kinds.indexOf(block.kind)
    present.add(block.id)
    if (kind < 0) continue
    const mask = +block.reaches.includes('stage') | +block.reaches.includes('chat') << 1
      | +block.reaches.includes('owner') << 2 | +block.reaches.includes('subagent') << 3
    const doc = block.placement === 'doc'
    const scope = block.kind === 'repo_file' ? reach(block.scope) : undefined
    if (scope) {
      for (const name of scope) {
        guest.run_add(i, kind, doc, mask, projectId(name))
        if (name === NO_PROJECT) guest.run_add(i, kind, doc, mask, 1)
      }
    } else guest.run_add(i, kind, doc, mask, block.kind === 'project_rules' ? projectId(block.scope.project ?? null) : 0)
  }
  const out: RunBundle[] = []
  const bundle = (kind: RunKind, parts: string[], project: string | null, extra: string[]) => {
    const n = guest.run_load(runs.indexOf(kind), projectId(project))
    const slots = new Uint32Array(guest.memory.buffer, guest.run_slots(), n)
    const names = new Array<string>(n)
    for (let i = 0; i < n; i++) names[i] = blocks[slots[i]].id
    for (const id of extra) if (present.has(id)) names.push(id)
    out.push({ id: [kind, ...parts, project ?? 'none'].filter(Boolean).join(':'), kind, project, blocks: names })
  }
  for (const node of nodes) {
    const extra = ['system:stage', ...node.notes, `node:${node.node}:goal`, `node:${node.node}:role`]
    for (const p of node.projects ?? [...projects, NO_PROJECT]) {
      bundle('stage', [node.workflow, node.node], p === NO_PROJECT ? null : p, extra)
    }
  }
  for (const project of [...projects, null]) bundle('chat', [], project, [])
  for (const { kind, id } of blocks) if (kind === 'charter') bundle('owner', [id], null, [id])
  for (const { kind, id } of blocks) if (kind === 'preamble') bundle('subagent', [id], null, [id])
  return out
}

