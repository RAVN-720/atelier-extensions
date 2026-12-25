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
  const out: Array<{ text: string; line: number }> = []
  const lines = text.split('\n')
  let fence = false, bullet: { text: string; line: number } | null = null, prose: { text: string; line: number } | null = null, tableHeader = false
  const push = (unit: { text: string; line: number }) => {
    const value = normalizeUnit(unit.text.replace(BULLET, ''))
    if (value.length >= MIN_UNIT_CHARS && !/^[^:]{1,40}:$/.test(value)) out.push({ text: value, line: unit.line })
  }
  const flushBullet = () => { if (bullet) push(bullet); bullet = null }
  const flushProse = () => {
    const paragraph = prose as { text: string; line: number } | null
    if (paragraph) for (const sentence of paragraph.text.split(SENTENCE_END)) push({ text: sentence, line: paragraph.line })
    prose = null
  }
  lines.forEach((raw, index) => {
    const line = raw.trimEnd(), lineNo = index + 1
    if (/^\s*(```|~~~)/.test(line)) { flushBullet(); flushProse(); fence = !fence; return }
    if (fence) return
    if (!line.trim()) { flushBullet(); flushProse(); tableHeader = false; return }
    if (/^\s*#/.test(line) || /^\s*@\S/.test(line) || /^\s*<!--/.test(line)) { flushBullet(); flushProse(); return }
    if (/^\s*\|/.test(line)) {
      flushBullet(); flushProse()
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) return
      if (!tableHeader) { tableHeader = true; return }
      push({ text: line.split('|').map(cell => cell.trim()).filter(Boolean).join(' — '), line: lineNo })
      return
    }
    if (BULLET.test(line)) { flushBullet(); flushProse(); bullet = { text: line, line: lineNo }; return }
    if (bullet && /^\s{2,}\S/.test(raw)) { bullet.text += ` ${line.trim()}`; return }
    flushBullet()
    if (prose) prose.text += ` ${line.trim()}`
    else prose = { text: line.trim(), line: lineNo }
  })
  flushBullet(); flushProse()
  return out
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
/**
 * Groups body lines by the `splitUnits` grammar into whole items: a bullet with its continuation, a paragraph, a table
 * row. Keyed by the 1-based start line; fence lines are in no group and blank lines end one.
 */
function lineGroups(body: string, firstLine: number): Map<number, LineGroup> {
  const out = new Map<number, LineGroup>()
  let fence = false, open: LineGroup | null = null, kind: 'bullet' | 'prose' | null = null, tableHeader = false
  const close = () => { open = null; kind = null }
  const single = (lineNo: number, judged: boolean) => { close(); out.set(lineNo, { rows: 1, line: lineNo, judged }) }
  body.split('\n').forEach((raw, index) => {
    const line = raw.trimEnd(), lineNo = firstLine + index
    if (/^\s*(```|~~~)/.test(line)) { close(); fence = !fence; return }
    if (fence) return
    if (!line.trim()) { close(); tableHeader = false; return }
    if (/^\s*#/.test(line) || /^\s*@\S/.test(line) || /^\s*<!--/.test(line)) return single(lineNo, false)
    if (/^\s*\|/.test(line)) {
      const separator = /^\s*\|[\s:|-]+\|\s*$/.test(line), header = !separator && !tableHeader
      if (header) tableHeader = true
      return single(lineNo, !separator && !header)
    }
    if (BULLET.test(line)) { close(); open = { rows: 1, line: lineNo, judged: true }; kind = 'bullet'; out.set(lineNo, open); return }
    if (open && (kind === 'prose' || /^\s{2,}\S/.test(raw))) { (open as LineGroup).rows++; return }
    close(); open = { rows: 1, line: lineNo, judged: true }; kind = 'prose'; out.set(lineNo, open)
  })
  return out
}

// The section reader uses no scoring callbacks. Keep the compiled module
// but release any expanded memory once a large document has been read.
interface Reader {
  memory: WebAssembly.Memory
  section_text(length: number): number
  paragraphs(): number
  spans(): number
}
let compiled: WebAssembly.Module | undefined
/** Both readers share a compiled scorer, with independent memories and callbacks. */
export function scorerModule() {
  return compiled ??= new WebAssembly.Module(Buffer.from(wasm, 'base64'))
}
let reader: Reader | undefined
function paragraphRanges(text: string) {
  if (!text.includes('\n')) return [0, text.length, 0]
  const unused = () => { throw new Error('Unexpected score callback during paragraph scan') }
  const guest = reader ?? new WebAssembly.Instance(scorerModule(), { env: { idf: unused, compare: unused, together: unused } }).exports as unknown as Reader
  reader = undefined
  const ptr = guest.section_text(text.length)
  Buffer.from(guest.memory.buffer, ptr, text.length * 2).write(text, 'utf16le')
  const size = guest.paragraphs()
  const spans = new Uint32Array(guest.memory.buffer, guest.spans(), size)
  if (guest.memory.buffer.byteLength <= 1024 * 1024) reader = guest
  return spans
}

/** Heading-delimited sections; oversized sections pack paragraphs, then lines, then whitespace/codepoints. */
export function splitSections(text: string): SectionPiece[] {
  const out: SectionPiece[] = []
  const headings: Array<{ text: string; line: number }> = [], occurrences = new Map<string, number>()
  let section = '', start = 1, lines: string[] = [], fence: string | null = null
  const flush = () => {
    let leading = 0
    while (leading < lines.length && !lines[leading].trim()) leading++
    start += leading
    const body = (leading ? lines.slice(leading) : lines).join('\n')
    // Keep local rules before chunking: a budget boundary must not hide a long sentence.
    const rules = splitUnits(body).map(rule => ({ ...rule, line: start + rule.line - 1 }))
    const groups = lineGroups(body, start)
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
        let cut = 0
        if (sentences) for (const match of rest.matchAll(new RegExp(SENTENCE_END.source, 'g'))) {
          const end = match.index + match[0].length
          if (end > SECTION_CHAR_BUDGET) break
          if (match.index > 0) cut = end
        }
        if (!cut) {
          cut = rest.lastIndexOf(' ', SECTION_CHAR_BUDGET)
          if (cut < SECTION_CHAR_BUDGET / 2) cut = SECTION_CHAR_BUDGET
          if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--
        }
        const fragment = rest.slice(0, cut)
        append(fragment, restLine, '', judged ? itemOf(fragment, restLine) : []); emit()
        restLine += fragment.split('\n').length - 1; rest = rest.slice(cut)
      }
      append(rest, restLine, '', judged ? itemOf(rest, restLine) : [])
    }
    const spans = paragraphRanges(body)
    for (let p = 0; p < spans.length; p += 3) {
      const paragraph = body.slice(spans[p], spans[p + 1]), line = start + spans[p + 2]
      const rows = paragraph.split('\n')
      if (paragraph.length <= SECTION_CHAR_BUDGET) {
        const items = rows.flatMap((_, index) => {
          const group = groups.get(line + index)
          return group?.judged ? itemOf(rows.slice(index, index + group.rows).join('\n'), group.line) : []
        })
        append(paragraph, line, '\n\n', items); continue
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
    }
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
    lines = []
  }
  text.split('\n').forEach((line, index) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)
    if (marker) { if (!fence) fence = marker[1]; else if (fence[0] === marker[1][0] && marker[1].length >= fence.length && !line.slice(marker[0].length).trim()) fence = null }
    const heading = !fence && line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*$/)
    if (heading) {
      flush()
      headings.length = heading[1].length - 1; headings.push({ text: heading[2], line: index + 1 })
      const path = headings.filter(Boolean).map(heading => heading.text).join(' / '), count = (occurrences.get(path) ?? 0) + 1
      occurrences.set(path, count); section = `${path} [${count}]`; start = index + 2
    } else {
      if (!lines.length) start = index + 1
      lines.push(line)
    }
  })
  flush()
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
  return index < 0 ? null : content.slice(0, index).split('\n').length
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

const reachesProject = (scope: UnitScope, project: string | null) => { const projects = reach(scope); return !projects || projects.includes(project ?? NO_PROJECT) }

/**
 * The blocks each kind of run receives together: one stage bundle per node and project it
 * runs for, one chat bundle per project (and no project), one per owner charter and per
 * subagent preamble. Linked docs, routing descriptions and the shared goals (already inside
 * node goals) are not loaded into a run as blocks of their own.
 */
export function runBundles(blocks: CorpusBlock[], nodes: StageNodeRun[], projects: string[]): RunBundle[] {
  const present = new Set(blocks.map(block => block.id))
  const of = (kind: RunKind, test: (block: CorpusBlock) => boolean) => blocks.filter(block => block.reaches.includes(kind) && block.placement !== 'doc' && test(block)).map(block => block.id)
  const base = (kind: RunKind, project: string | null) => of(kind, block => block.kind === 'global_file' || block.kind === 'header' || block.kind === 'core'
    || (block.kind === 'project_rules' && block.scope.project === project && project !== null)
    || (block.kind === 'repo_file' && reachesProject(block.scope, project)))
  const bundle = (kind: RunKind, parts: Array<string | null | undefined>, project: string | null, ids: string[]): RunBundle =>
    ({ id: [kind, ...parts, project ?? 'none'].filter(Boolean).join(':'), kind, project, blocks: ids.filter(id => present.has(id)) })
  const out: RunBundle[] = []
  for (const node of nodes) {
    for (const p of node.projects ?? [...projects, NO_PROJECT]) {
      const project = p === NO_PROJECT ? null : p
      out.push(bundle('stage', [node.workflow, node.node], project, [...base('stage', project), 'system:stage', ...node.notes, `node:${node.node}:goal`, `node:${node.node}:role`]))
    }
  }
  for (const project of [...projects, null]) out.push(bundle('chat', [], project, [...base('chat', project), ...of('chat', block => block.kind === 'chat_rules')]))
  for (const charter of blocks.filter(block => block.kind === 'charter')) out.push(bundle('owner', [charter.id], null, [...base('owner', null), ...of('chat', block => block.kind === 'chat_rules'), charter.id]))
  for (const preamble of blocks.filter(block => block.kind === 'preamble')) {
    out.push(bundle('subagent', [preamble.id], null, [...of('subagent', block => block.kind === 'global_file'), preamble.id]))
  }
  return out
}

