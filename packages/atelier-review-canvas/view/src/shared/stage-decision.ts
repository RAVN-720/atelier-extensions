import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import type { StageBrief, StageBriefCheck, StageBriefIssue, StageBriefMetricRow, StageBriefMetricStatus, StageBriefMetricTable } from './contracts/stage-brief'
import type { Task } from './contracts/tasks'
import type { TaskStageRecord, TaskWorkflowStage } from './contracts/workflow-execution'
import { documentArtifact, lines, prArtifact, sameCommit, type StageReviewArtifact } from './stage-review-content'
import { branchName } from './workflow-names'

/**
 * The decision screen of a stopped stage: one question first, options that
 * state their consequences, then evidence split by type. Reads the reserved
 * `brief` of each result and falls back to the labelled findings older
 * reviews wrote (`阻擋 1｜…`, `已結案｜…`, `版本與驗證｜…`).
 */

export interface DecisionIssue {
  id?: string
  title: string
  /** 發生什麼 */
  what?: string
  /** 要怎麼修 */
  fix?: string
  /** 審查怎麼確認的 */
  verified?: string
  /** Short `file:lines` chips. */
  locations: string[]
}

export type DecisionCheck = StageBriefCheck

export interface LegacyFindings {
  open: DecisionIssue[]
  fixed: DecisionIssue[]
  /** `版本與驗證｜…` and similar notes, shown as they are. */
  verification: string[]
  /** `安全與限制｜…` and similar notes. */
  limits: string[]
  /** Unlabelled findings and labels this reader does not route. */
  other: string[]
  /** At least one finding used the `label｜body` form, so a missing 阻擋 means none. */
  labeled: boolean
}

export interface ReviewRound {
  recordId: string
  /** The brief's one-sentence summary. */
  summary: string | null
  /** Open blockers; null when the result does not say. */
  openCount: number | null
  open: DecisionIssue[]
  fixed: DecisionIssue[]
  /** Issues came from a brief (structured), not parsed from findings. */
  fromBrief: boolean
  checks: DecisionCheck[]
  verification: string[]
  limits: string[]
  other: string[]
  notDone: string[]
  reviewedCommit: string | null
  pullRequestUrl: string | null
  changeScope: string | null
  remoteBranch: string | null
}

export type DecisionTone = 'primary' | 'warn' | 'neutral'

export interface DecisionOption {
  /** Branch condition; '' takes the default exit. Absent on the retry. */
  condition?: string
  retry?: true
  label: string
  hint?: string
  /** Leading words of the hint that carry the risk. */
  emphasis?: string
  tone: DecisionTone
  recommended: boolean
}

export interface DecisionPathStep { name: string; visits: number; current?: true }

export interface DecisionContext {
  /** Intake summary; null when no intake result exists. */
  problem: string | null
  path: DecisionPathStep[]
  branch: string | null
  commit: string | null
  startedAt: number | null
  tokens: number | null
  designDoc: StageReviewArtifact | null
  tracker: { label: string; url: string } | null
}

export interface DevNoteFix {
  id?: string
  /** Chinese title from the stage brief. */
  title?: string
  what?: string
  /** The dev stage's own (usually English) change line. */
  original?: string
  locations: string[]
}

export interface DevNotes {
  round: number
  startedAt: number
  completedAt: number | null
  model: string | null
  lane: string | null
  commit: string | null
  summary: string | null
  fixes: DevNoteFix[]
  checks: DecisionCheck[]
  /** Test lines the stage reported, when it left no brief checks. */
  tests: string[]
  rulings: Array<{ ruling: string; costIfWrong?: string }>
  metrics: StageBriefMetricTable[]
}

/** Measured results shown on the decision: the review's own, else the dev stage's report. */
export interface DecisionMetrics {
  from: 'review' | 'dev'
  tables: StageBriefMetricTable[]
}

export interface StageDecision {
  /** When the decision started waiting. */
  since: number | null
  /** A question when blockers remain; null keeps the stage's own title. */
  question: string | null
  lede: string | null
  /** Open blockers per review round, oldest first; only when every round is known. */
  rounds: number[] | null
  options: DecisionOption[]
  /** One line per branch that does not apply, instead of a button. */
  notApplicable: string[]
  feedbackLabel: string
  review: ReviewRound | null
  /** 1-based number of the newest review round. */
  reviewRound: number | null
  previousOpen: number | null
  notDone: string[]
  context: DecisionContext
  devNotes: DevNotes | null
  metrics: DecisionMetrics | null
  /** The newest 「改了哪些東西」 Markdown a stage left; shown first. */
  overview: string | null
}

/** What choosing a branch does next, where its name does not say; the name itself is edge data (workflow-names.ts). */
const BRANCH_HINTS: Record<string, string> = {
  get merged_needs_uat() { return uiText('你已合併 PR，接著驗收') },
  get deployed() { return uiText('已確認部署完成') },
  get deployed_needs_uat() { return uiText('已部署，接著驗收') },
  get verification_needs_uat() { return uiText('已合併，接著人工確認部署') },
  get backend_ready() { return uiText('送到合併關卡，由你在 GitHub 合併 PR') },
  get frontend_preview() { return uiText('先部署前端預覽，再驗收') }
}

type Output = Record<string, unknown>
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
const object = (value: unknown): Output | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Output : null

function readIssue(value: unknown): StageBriefIssue | null {
  const raw = object(value)
  const title = text(raw?.title)
  if (!raw || !title || (raw.status !== 'open' && raw.status !== 'fixed')) return null
  const issue: StageBriefIssue = { status: raw.status, title }
  for (const key of ['id', 'what', 'fix', 'verified'] as const) if (text(raw[key])) issue[key] = text(raw[key])
  const locations = lines(raw.locations)
  if (locations.length) issue.locations = locations
  return issue
}

function readCheck(value: unknown): StageBriefCheck | null {
  const raw = object(value)
  const label = text(raw?.label)
  if (!raw || !label || !['pass', 'fail', 'not_run'].includes(raw.result as string)) return null
  return { label, result: raw.result as StageBriefCheck['result'], ...(text(raw.detail) ? { detail: text(raw.detail) } : {}) }
}

const METRIC_STATUSES: readonly StageBriefMetricStatus[] = ['pass', 'fail', 'incomplete', 'info']
/** A finite number, or a non-empty string. */
function metricValue(value: unknown): number | string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  return text(value) || undefined
}

function readMetricRow(value: unknown): StageBriefMetricRow | null {
  const raw = object(value)
  const label = text(raw?.label), metric = metricValue(raw?.value)
  if (!raw || !label || metric === undefined || !METRIC_STATUSES.includes(raw.status as StageBriefMetricStatus)) return null
  const row: StageBriefMetricRow = { label, value: metric, status: raw.status as StageBriefMetricStatus }
  if (text(raw.group)) row.group = text(raw.group)
  for (const key of ['baseline', 'bound'] as const) {
    const read = metricValue(raw[key])
    if (read !== undefined) row[key] = read
  }
  if (text(raw.note)) row.note = text(raw.note)
  return row
}

/** A table keeps its valid rows; one with a title but no valid row is dropped. */
function readMetricTable(value: unknown): StageBriefMetricTable | null {
  const raw = object(value)
  const title = text(raw?.title)
  const rows = Array.isArray(raw?.rows) ? raw.rows.flatMap(row => { const read = readMetricRow(row); return read ? [read] : [] }) : []
  if (!raw || !title || !rows.length) return null
  const table: StageBriefMetricTable = { title, rows }
  if (['pass', 'fail', 'incomplete'].includes(raw.verdict as string)) table.verdict = raw.verdict as StageBriefMetricTable['verdict']
  for (const key of ['baselineLabel', 'valueLabel', 'source'] as const) if (text(raw[key])) table[key] = text(raw[key])
  return table
}

/** The stated verdict, else the worst row: any fail, then any incomplete, then a pass. Info rows never decide it. */
export function metricVerdict(table: StageBriefMetricTable): StageBriefMetricTable['verdict'] {
  if (table.verdict) return table.verdict
  const statuses = new Set(table.rows.map(row => row.status))
  return statuses.has('fail') ? 'fail' : statuses.has('incomplete') ? 'incomplete' : statuses.has('pass') ? 'pass' : undefined
}

/** Integers as they are, other numbers to 2 decimals, strings as written. */
export function formatMetric(value: number | string | undefined): string {
  if (value === undefined) return ''
  return typeof value === 'number' ? Number.isInteger(value) ? String(value) : value.toFixed(2) : value
}

/** Rows without a group first, then each group in the order it first appears. */
export function metricGroups(rows: StageBriefMetricRow[]): Array<{ group: string | null; rows: StageBriefMetricRow[] }> {
  const groups = new Map<string | null, StageBriefMetricRow[]>([[null, []]])
  for (const row of rows) {
    const key = row.group ?? null
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return [...groups].flatMap(([group, items]) => items.length ? [{ group, rows: items }] : [])
}

/** Markdown as written, or the earlier object form ({verdict, broken, changes}) in the same shape. */
function readOverview(value: unknown): string | null {
  if (typeof value === 'string') return text(value) || null
  const raw = object(value)
  const verdict = text(raw?.verdict)
  if (!raw || !verdict) return null
  const changes = Array.isArray(raw.changes) ? raw.changes.flatMap(item => {
    const title = text(object(item)?.title), detail = text(object(item)?.detail)
    return title ? [`1. **${title}**${detail ? `\n   ${detail}` : ''}`] : []
  }) : []
  return [`**${verdict}**`, ...(text(raw.broken) ? [msg`### 原本哪裡壞了\n\n${text(raw.broken)}`] : []),
    ...(changes.length ? [msg`### 實際改了哪些東西\n\n${changes.join('\n')}`] : [])].join('\n\n')
}

/** Keep the valid parts of a stage brief; an array whose every item is invalid counts as absent. */
export function readStageBrief(value: unknown): StageBrief | null {
  const raw = object(value)
  if (!raw) return null
  const brief: StageBrief = {}
  if (text(raw.summary)) brief.summary = text(raw.summary)
  const overview = readOverview(raw.overview)
  if (overview) brief.overview = overview
  const list = <T>(items: unknown, read: (item: unknown) => T | null): T[] | undefined => {
    if (!Array.isArray(items)) return undefined
    const valid = items.flatMap(item => { const read_ = read(item); return read_ ? [read_] : [] })
    return valid.length || !items.length ? valid : undefined
  }
  const issues = list(raw.issues, readIssue)
  if (issues) brief.issues = issues
  const checks = list(raw.checks, readCheck)
  if (checks) brief.checks = checks
  const metrics = list(raw.metrics, readMetricTable)
  if (metrics) brief.metrics = metrics
  const notDone = list(raw.notDone, item => text(item) || null)
  if (notDone) brief.notDone = notDone
  return Object.keys(brief).length ? brief : null
}

const PATH_TOKEN = /[\w-]+\.(?:py|tsx?|jsx?|mjs|cjs|go|rs|java|kt|swift|rb|php|cs|css|scss|html|json|ya?ml|toml|md|sql|sh)\b/i

/** `a/b/tool.py:745、1179–1184；c/d.py:280` → `tool.py:745`, `:1179–1184`, `d.py:280`. */
/** One chip per file: bare line ranges after a file join that file's chip. */
function splitLocations(head: string): string[] {
  return head.split(/[；;]/).flatMap(group => {
    const chips: string[] = []
    for (const part of group.split(/[、，,]/).map(part => part.trim()).filter(Boolean)) {
      const file = part.match(/^(.+?\.[A-Za-z]+)(?::(.+))?$/)
      const last = chips.length - 1
      if (file && PATH_TOKEN.test(file[1])) chips.push(`${file[1].split('/').pop()}${file[2] ? `:${file[2]}` : ''}`)
      else if (/^\d[\d–—~-]*$/.test(part) && last >= 0) chips[last] += `${chips[last].includes(':') ? '、' : ':'}${part}`
      else chips.push(part)
    }
    return chips
  })
}

/** A labelled finding body: optional `paths：` prefix, a first sentence, then what / fix / how it was checked. */
function legacyIssue(body: string): DecisionIssue {
  let rest = body.trim()
  let locations: string[] = []
  const colon = rest.indexOf('：')
  if (colon > 0 && PATH_TOKEN.test(rest.slice(0, colon))) {
    locations = splitLocations(rest.slice(0, colon))
    rest = rest.slice(colon + 1).trim()
  }
  const sentences = rest.match(/[^。！？]+[。！？]?/g)?.map(sentence => sentence.trim()).filter(Boolean) ?? []
  const title = (sentences.shift() ?? rest).replace(/[。！？]$/, '')
  const parts: Record<'what' | 'fix' | 'verified', string[]> = { what: [], fix: [], verified: [] }
  let bucket: keyof typeof parts = 'what'
  for (const sentence of sentences) {
    if (/^(須|必須|需要|應該|應)/.test(sentence)) bucket = 'fix'
    else if (/^(已?重現|已確認|已驗證)/.test(sentence)) bucket = 'verified'
    parts[bucket].push(sentence)
  }
  const issue: DecisionIssue = { title, locations }
  for (const key of ['what', 'fix', 'verified'] as const) if (parts[key].length) issue[key] = parts[key].join('')
  return issue
}

type LabelKind = 'open' | 'fixed' | 'verification' | 'limits' | 'other'
function labelKind(label: string, separator: string): LabelKind | null {
  if (/^(阻擋|block)/i.test(label)) return 'open'
  if (/^(已結案|已修|已解決|fixed|resolved)/i.test(label)) return 'fixed'
  // An ASCII bar is too common in prose to mark a label on its own.
  if (separator !== '｜') return null
  if (/限制|安全|limit|safety|risk/i.test(label)) return 'limits'
  if (/驗證|測試|版本|verif|test/i.test(label)) return 'verification'
  return 'other'
}

/** Read `label｜body` findings: 阻擋 → open issue, 已結案 → fixed, 驗證/限制 notes, the rest as written. */
export function parseLegacyFindings(findings: string[]): LegacyFindings {
  const result: LegacyFindings = { open: [], fixed: [], verification: [], limits: [], other: [], labeled: false }
  for (const finding of findings) {
    const match = finding.match(/^\s*([^｜|\n]{1,24}?)\s*([｜|])\s*([\s\S]+)$/)
    const kind = match ? labelKind(match[1], match[2]) : null
    if (!match || !kind) { result.other.push(finding); continue }
    result.labeled = true
    const body = match[3].trim()
    if (kind === 'open') result.open.push(legacyIssue(body))
    else if (kind === 'fixed') result.fixed.push(legacyIssue(body))
    else if (kind === 'other') result.other.push(finding)
    else result[kind].push(body)
  }
  return result
}

function toIssue(issue: StageBriefIssue): DecisionIssue {
  const { status: _status, locations, ...rest } = issue
  return { ...rest, locations: locations ?? [] }
}

const reviewMaterial = (output: Output) => lines(output.findings).length > 0 || !!readStageBrief(output.brief)
const devMaterial = (output: Output) => !!text(output.commitSha) && (lines(output.changes).length > 0 || lines(output.tests).length > 0)
const pullRequest = (output: Output) => prArtifact(output.pullRequestUrl ?? output.prUrl)?.url ?? null

export function readReviewRound(record: TaskStageRecord): ReviewRound {
  const output = record.output ?? {}
  const brief = readStageBrief(output.brief)
  const legacy = parseLegacyFindings(lines(output.findings))
  const issues = brief?.issues
  return {
    recordId: record.id,
    summary: brief?.summary ?? null,
    openCount: issues ? issues.filter(issue => issue.status === 'open').length : legacy.labeled ? legacy.open.length : null,
    open: issues ? issues.filter(issue => issue.status === 'open').map(toIssue) : legacy.open,
    fixed: issues ? issues.filter(issue => issue.status === 'fixed').map(toIssue) : legacy.fixed,
    fromBrief: !!issues,
    checks: brief?.checks ?? [],
    verification: brief?.checks ? [] : legacy.verification,
    limits: brief?.notDone ? [] : legacy.limits,
    other: issues ? [] : legacy.other,
    notDone: brief?.notDone ?? [],
    reviewedCommit: text(output.reviewedCommitSha) || null,
    pullRequestUrl: pullRequest(output),
    changeScope: text(output.changeScope) || null,
    remoteBranch: text(output.remoteBranch) || null
  }
}

const pad = (value: number) => String(value).padStart(2, '0')
/** `11/7 22:11` in local time. */
export function formatDecisionTime(at: number): string {
  const date = new Date(at)
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
/** `11/7 21:54–22:08`, or both dates when the range crosses midnight. */
export function formatDecisionRange(from: number, to: number | null): string {
  if (to === null) return msg`${formatDecisionTime(from)} 起`
  const a = new Date(from), b = new Date(to)
  return a.toDateString() === b.toDateString() ? `${formatDecisionTime(from)}–${pad(b.getHours())}:${pad(b.getMinutes())}` : `${formatDecisionTime(from)} – ${formatDecisionTime(to)}`
}
/** 111331528 → `1.11 億`; 10500 → `1.1 萬`. */
export function formatTokens(count: number): string {
  const trim = (value: string) => value.replace(/\.?0+$/, '')
  if (count >= 1e8) return msg`${trim((count / 1e8).toFixed(2))} 億`
  if (count >= 1e4) return msg`${trim((count / 1e4).toFixed(1))} 萬`
  return count.toLocaleString('en-US')
}
export const shortSha = (sha: string | null | undefined) => sha ? sha.slice(0, 7) : null
/** English agent text keeps `lang="en"` so it reads and wraps as English. */
export const textLang = (value: string): 'en' | undefined => /[㐀-鿿]/.test(value) ? undefined : 'en'

const BACKWARD = new Set(['return_to_dev', 'return_to_review', 'needs_changes'])
/** A choice that sends the work back (to Review or Dev); screen comments ride on it. */
export const isReturnCondition = (condition: string | undefined) => BACKWARD.has(condition ?? '')
/** The send-back choice of a decision, if it has one. */
export const returnOption = (options: DecisionOption[]) => options.find(option => !option.retry && isReturnCondition(option.condition))
const SCOPE_FORWARD: Record<string, string> = { backend_only: 'backend_ready', frontend_involved: 'frontend_preview' }
/** Choices that carry the work forward; a failed or incomplete eval warns on these. */
const FORWARD = new Set(['', 'approved', 'merged', 'merged_needs_uat', 'backend_ready', 'backend_merged', 'frontend_preview', 'deployed', 'deployed_needs_uat', 'verification_needs_uat'])
/** A stage that reviews work; "Preview" is not one. */
const REVIEW_NODE = /\breview\b|審查|審核/i
/** A person's merge gate after Review reads that Review. */
const mergeGate = (stage: TaskWorkflowStage, conditions: string[]) => stage.assigneeType === 'human'
  && (/merge|合併/i.test(stage.name) || conditions.some(condition => ['merged', 'merged_needs_uat', 'return_to_review'].includes(condition)))

/** `評測有退步（…）`, then `評測不完整（…）`, naming the tables; '' when every table passed. */
function evalWarning(tables: StageBriefMetricTable[]): string {
  const titles = (verdict: StageBriefMetricTable['verdict']) => tables.filter(table => metricVerdict(table) === verdict).map(table => table.title)
  const failed = titles('fail'), incomplete = titles('incomplete')
  return [failed.length ? msg`評測有退步（${failed.join('、')}）` : '', incomplete.length ? msg`評測不完整（${incomplete.join('、')}）` : ''].filter(Boolean).join('；')
}
const TRACKERS: Record<string, string> = { linear: 'Linear', github: 'GitHub', jira: 'Jira' }

function plainOption(condition: string | null, retry: boolean, name: (condition: string) => string): DecisionOption {
  if (condition === null) return { retry: true, label: uiText('重試這個階段'), hint: uiText('讓 agent 從這一站重新執行'), tone: 'neutral', recommended: false }
  if (!condition) return { condition, label: retry ? uiText('視為完成，繼續下一步') : uiText('完成這個階段'),
    ...(retry ? { hint: uiText('略過這一站剩下的工作，照預設路線往下走') } : {}), tone: 'neutral', recommended: false }
  return { condition, label: name(condition), ...(BRANCH_HINTS[condition] ? { hint: BRANCH_HINTS[condition] } : {}), tone: 'neutral', recommended: false }
}

function lede(stage: TaskWorkflowStage, loops: number | null, decreasing: boolean): string | null {
  const escalation = stage.escalation
  if (!escalation) return null
  if (escalation.reason === 'revisit_cap') {
    const count = loops ?? Number(escalation.message.match(/(\d+)\s*次/)?.[1] ?? NaN)
    return (Number.isFinite(count) ? msg`開發和審查已經來回 ${count} 次，到了自動上限，所以停下來等你。` : uiText('開發和審查來回的次數到了自動上限，所以停下來等你。'))
      + (decreasing ? uiText('每一輪審查擋下的問題都在減少。') : '')
  }
  if (escalation.reason === 'blocker_loop') return uiText('審查連續幾輪都擋在同一個問題上，所以停下來等你。')
  if (escalation.reason === 'long_running') return uiText('這一站跑得太久，所以停下來等你。')
  return null
}

function devNotes(record: TaskStageRecord, round: number): DevNotes {
  const output = record.output ?? {}
  const brief = readStageBrief(output.brief)
  const originals = lines(output.changes).map(line => {
    const id = line.match(/^([A-Z]{1,3}\d{1,3})[:：]\s*/)
    return id ? { id: id[1], text: line.slice(id[0].length) } : { text: line }
  })
  const used = new Set<number>()
  const fixes: DevNoteFix[] = (brief?.issues ?? []).map(issue => {
    const index = issue.id ? originals.findIndex((original, at) => !used.has(at) && original.id === issue.id) : -1
    if (index >= 0) used.add(index)
    return { ...(issue.id ? { id: issue.id } : {}), title: issue.title, ...(issue.what ? { what: issue.what } : {}),
      ...(index >= 0 ? { original: originals[index].text } : {}), locations: issue.locations ?? [] }
  })
  originals.forEach((original, at) => {
    if (!used.has(at)) fixes.push({ ...(original.id ? { id: original.id } : {}), original: original.text, locations: [] })
  })
  const rulings = (Array.isArray(object(output.handoff)?.rulings) ? object(output.handoff)!.rulings as unknown[] : []).flatMap(item => {
    const ruling = text(object(item)?.ruling), cost = text(object(item)?.costIfWrong)
    return ruling ? [{ ruling, ...(cost ? { costIfWrong: cost } : {}) }] : []
  })
  return {
    round, startedAt: record.createdAt, completedAt: record.completedAt, model: record.model ?? null, lane: record.lane ?? null,
    commit: shortSha(text(output.commitSha) || null),
    summary: brief?.summary ?? (text(output.summary) || null),
    fixes,
    checks: brief?.checks ?? [],
    tests: brief?.checks ? [] : lines(output.tests),
    rulings,
    metrics: brief?.metrics ?? []
  }
}

export interface StageDecisionInput {
  task: Pick<Task, 'id' | 'title'> & Partial<Pick<Task, 'createdAt' | 'externalLink'>>
  stage: TaskWorkflowStage
  records: TaskStageRecord[]
  /** Branch conditions in the host's order; '' takes the default exit. */
  conditions: string[]
  /** An agent stage stopped and can run again. */
  retry: boolean
  /** The reader's preferred locales for branch names; the host's own text is 繁體中文. */
  locales?: readonly string[]
}

export function stageDecision({ task, stage, records, conditions, retry, locales = ['zh-Hant'] }: StageDecisionInput): StageDecision {
  const name = (condition: string) => branchName(condition, stage.branchNames, locales)
  const lineage = stage.reviewRecordIds ? new Set(stage.reviewRecordIds) : null
  const byTime = (a: TaskStageRecord, b: TaskStageRecord) => a.createdAt - b.createdAt
  const own = records.filter(record => record.taskId === task.id)
  const eligible = own.filter(record => record.status === 'done' && record.output && (!lineage || lineage.has(record.id))
    && (record.visitId === stage.visitId || (record.completedAt ?? record.createdAt) <= stage.arrivedAt)).sort(byTime)
  // The review this decision is about: this stage's own rounds, else (a merge gate) the newest review stage's.
  const ownRounds = eligible.some(record => record.nodeId === stage.nodeId && reviewMaterial(record.output!))
  const subjectNode = ownRounds ? stage.nodeId : mergeGate(stage, conditions)
    ? eligible.filter(record => REVIEW_NODE.test(record.nodeName) && reviewMaterial(record.output!)).at(-1)?.nodeId : undefined
  const reviews = eligible.filter(record => record.nodeId === subjectNode && reviewMaterial(record.output!))
  const devs = eligible.filter(record => devMaterial(record.output!))
  const newestReview = reviews.at(-1) ?? null
  // A dev round after the newest review means that review judged older code.
  const current = newestReview && !(devs.length && devs.at(-1)!.createdAt > newestReview.createdAt) ? newestReview : null
  const review = current ? readReviewRound(current) : null
  const reviewed = review?.reviewedCommit?.toLowerCase() ?? ''
  const dev = (reviewed && devs.filter(record => sameCommit(text(record.output!.commitSha).toLowerCase(), reviewed)).at(-1)) || devs.at(-1) || null
  const counts = review ? reviews.map(record => readReviewRound(record).openCount) : []
  // The trend explains why a loop stopped; a later gate asks something else.
  const rounds = ownRounds && counts.length >= 2 && counts.every(count => count !== null) ? counts as number[] : null
  const decreasing = !!rounds && rounds.every((count, index) => index === 0 || count < rounds[index - 1])
  const blockers = review?.open.length ?? 0
  const loop = blockers > 0 && conditions.includes('return_to_dev')
  const devMinutes = dev?.completedAt ? Math.max(1, Math.round((dev.completedAt - dev.createdAt) / 60_000)) : null
  const unchanged = !!reviewed && !!dev && sameCommit(text(dev.output!.commitSha).toLowerCase(), reviewed)
  const noPullRequest = !!review && !review.pullRequestUrl && !(dev && pullRequest(dev.output!))

  const notApplicable: string[] = []
  const options: DecisionOption[] = retry ? [loop
    ? { retry: true, label: uiText('重新審查目前版本'), hint: unchanged ? uiText('程式沒有改，結果多半一樣。') : uiText('讓 agent 從這一站重新執行'), tone: 'neutral', recommended: false }
    : plainOption(null, retry, name)] : []
  for (const condition of conditions) {
    if (condition === 'frontend_preview' && review?.changeScope === 'backend_only') {
      notApplicable.push(msg`「${name(condition)}」不適用：這次只改了後端。`)
      continue
    }
    if (loop && condition === 'return_to_dev') {
      options.push({ condition, label: `${name(condition)}，${blockers === 1 ? uiText('修最後這個問題') : msg`修這 ${blockers} 個問題`}`,
        hint: msg`修完會自動再審查一次。${devMinutes ? msg`上一輪開發花了 ${devMinutes} 分鐘。` : ''}`, tone: 'neutral', recommended: false })
    } else if (loop && condition && !BACKWARD.has(condition)) {
      options.push({ condition, label: msg`不修了，${name(condition)}`,
        hint: noPullRequest ? uiText('剩下的問題會留著，而且 PR 還沒建立，要先手動建。') : uiText('剩下的問題會留著。'), emphasis: uiText('剩下的問題會留著'), tone: 'warn', recommended: false })
    } else options.push(plainOption(condition, retry, name))
  }
  const reviewTables = current ? readStageBrief(current.output!.brief)?.metrics ?? [] : []
  const devTables = dev ? readStageBrief(dev.output!.brief)?.metrics ?? [] : []
  const metrics: DecisionMetrics | null = reviewTables.length ? { from: 'review', tables: reviewTables }
    : devTables.length ? { from: 'dev', tables: devTables } : null
  const warning = metrics ? evalWarning(metrics.tables) : ''
  if (warning) {
    options.forEach((option, index) => {
      if (option.retry || !FORWARD.has(option.condition ?? '')) return
      // `merged` stays one line: the regression already shows in the eval tables above it.
      if (option.condition === 'merged') { options[index] = { ...option, tone: 'warn' }; return }
      const lead = option.emphasis && option.hint?.startsWith(option.emphasis) ? `${warning}。${option.emphasis}` : warning
      options[index] = { ...option, tone: 'warn', hint: option.hint ? `${warning}。${option.hint}` : `${warning}。`, emphasis: lead }
    })
  }
  const pick = loop && decreasing ? 'return_to_dev'
    : review?.openCount === 0 && !warning ? SCOPE_FORWARD[review.changeScope ?? ''] : undefined
  const recommended = pick ? options.findIndex(option => option.condition === pick) : -1
  if (recommended >= 0) {
    const [option] = options.splice(recommended, 1)
    options.unshift({ ...option, tone: 'primary', recommended: true })
  }

  const visitRecords = own.filter(record => record.visitId === stage.visitId)
  const since = stage.escalation?.at ?? (visitRecords.length ? Math.max(...visitRecords.map(record => record.completedAt ?? record.createdAt)) : stage.arrivedAt) ?? null

  const visits = new Map<string, Set<string>>()
  for (const record of own.filter(record => record.status === 'done').sort(byTime)) {
    if (!visits.has(record.nodeName)) visits.set(record.nodeName, new Set())
    visits.get(record.nodeName)!.add(record.visitId ?? record.id)
  }
  const currentVisits = new Set([...(visits.get(stage.name) ?? []), stage.visitId]).size
  visits.delete(stage.name)
  const path: DecisionPathStep[] = [...[...visits].map(([name, set]) => ({ name, visits: set.size })), { name: stage.name, visits: currentVisits, current: true }]
  const intake = own.filter(record => record.status === 'done' && /^intake$|需求/i.test(record.nodeName) && text(record.output?.summary)).sort(byTime).at(-1)
  const tokenRecords = own.filter(record => typeof record.inputTokens === 'number' || typeof record.outputTokens === 'number')
  const designDoc = [...eligible].reverse().map(record => documentArtifact(text(record.output!.designDocPath))).find(Boolean) ?? null
  const link = task.externalLink
  const trackerUrl = link?.url && /^https?:\/\//.test(link.url) ? link.url : null

  return {
    since,
    question: loop ? msg`還差 ${blockers} 個問題，要再給開發一輪嗎？` : null,
    lede: review ? lede(stage, reviews.length, decreasing) ?? review.summary : null,
    rounds,
    options,
    notApplicable,
    feedbackLabel: conditions.includes('return_to_dev') ? uiText('給開發的補充（選填）') : uiText('補充回饋'),
    review,
    reviewRound: review ? reviews.length : null,
    previousOpen: review ? counts.at(-2) ?? null : null,
    notDone: review ? [...review.notDone, ...(noPullRequest && !review.notDone.some(item => /\bPR\b/.test(item)) ? [uiText('還沒建立 PR')] : [])] : [],
    context: {
      problem: intake ? text(intake.output!.summary) : null,
      path,
      branch: (dev && text(dev.output!.branch)) || review?.remoteBranch || null,
      commit: shortSha((dev && text(dev.output!.commitSha)) || review?.reviewedCommit),
      startedAt: task.createdAt ?? null,
      tokens: tokenRecords.length ? tokenRecords.reduce((sum, record) => sum + (record.inputTokens ?? 0) + (record.outputTokens ?? 0), 0) : null,
      designDoc,
      tracker: link && trackerUrl ? { label: `${TRACKERS[link.source] ?? link.source} ${link.key}`.trim(), url: trackerUrl } : null
    },
    devNotes: dev ? devNotes(dev, devs.filter(record => record.nodeId === dev.nodeId).indexOf(dev) + 1) : null,
    metrics,
    overview: [...eligible].reverse().map(record => readStageBrief(record.output!.brief)?.overview).find(Boolean) ?? null
  }
}

/** The same exits feed the decision page and the parked-session explanation. */
export function decisionConditions(stage: Pick<TaskWorkflowStage, 'branchOptions' | 'hasDefaultExit'>, headMoved = false): string[] {
  const branches = headMoved ? ['return_to_review', ...stage.branchOptions.filter(condition => condition !== 'return_to_review')] : stage.branchOptions
  return [...branches, ...(stage.hasDefaultExit || !branches.length ? [''] : [])]
}

export function decisionNote(reason: string, labels: string[]): string {
  return labels.length
    ? msg`此階段在等你決定下一步：${reason} 請在階段頁選擇：${labels.join('、')}。`
    : reason
}
