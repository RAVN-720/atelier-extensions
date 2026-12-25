import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import type { ReleaseEvidenceView } from './release-evidence'
import type { Task } from './contracts/tasks'
import type { TaskStageRecord, TaskWorkflowStage } from './contracts/workflow-execution'

export interface StageReviewArtifact {
  kind: 'pr' | 'document'
  url?: string
  path?: string
  title: string
  subtitle?: string
}

export interface CarriedTestReport { testedSha?: string; testedAt: number; currentHeadSha?: string }

export interface StageReviewContent {
  title: string
  issue: string[]
  rootCause: string[]
  changes: string[]
  findings: string[]
  artifacts: StageReviewArtifact[]
  screenshots?: ReleaseEvidenceView[]
  expectsScreenshots?: boolean
  /** Preview UAT results for the reviewed head, shown beside the code review findings. */
  preview?: { checks: string[]; feedback: string[]; carried?: CarriedTestReport }
  /** The 測試報告: every case the reviewed head was tested on, with the screenshots that prove each. */
  testReport?: TestReport
}

export type TestCaseResult = 'pass' | 'fail' | 'not_run'
/** A screenshot file: an output path of the task, or host-registered evidence (read through releaseEvidence.read). */
export interface TestReportShot { taskId: string; path: string; evidence?: ReleaseEvidenceView }
export interface TestReportSide { text: string; provenance?: string; shot?: TestReportShot }
export interface TestReportCase {
  id: string
  group: string
  title: string
  result: TestCaseResult
  before?: TestReportSide
  after?: TestReportSide
  /** Why a case was not run, or what evidence is still missing. */
  reason?: string
  /** The producer's own stable name of this case, kept through retitles (docs/review-canvas.md). */
  key?: string
}
export interface TestReport {
  carried?: CarriedTestReport
  previewUrl?: string
  testedSha?: string
  pullRequest?: StageReviewArtifact
  completedAt?: number
  /** The finished stage record these results come from. */
  recordId?: string
  /** Case ids as the stage listed them; `cases` below is sorted for display, which moves with the results. */
  producerOrder?: string[]
  /** Display order: table order = viewer order; not-run cases last. */
  cases: TestReportCase[]
  feedback: string[]
  /** The pages the stage asked for, each with its case ids in order (`canvasPages`, docs/WORKFLOW_RESULTS.md). */
  pages?: Array<{ title: string; key?: string; items: string[] }>
  /** Attachments that are not a case's screenshot (report.md, JSON records). */
  files: Array<{ taskId: string; path: string; name: string }>
  /** Every screenshot comes from host-registered evidence. */
  registered: boolean
}

type Output = Record<string, unknown>
const object = (value: unknown): Output => value && typeof value === 'object' && !Array.isArray(value) ? value as Output : {}
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
export function lines(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : [])
  return text(value) ? [text(value)] : []
}
function firstLines(...values: unknown[]): string[] {
  return values.map(lines).find(value => value.length > 0) ?? []
}
function content(output: Output): Output {
  return { ...output, ...object(output.reviewSummary) }
}
function material(output: Output): boolean {
  const value = content(output)
  return ['summary', 'changes', 'changeSummary', 'findings', 'issue', 'issueSummary', 'problem', 'rootCause', 'designDocPath', 'designEvidence', 'pullRequestUrl', 'prUrl']
    .some(key => lines(value[key]).length > 0)
}
// Preview UAT stages report checks/feedback (their schemas forbid summary/findings).
function previewMaterial(output: Output): boolean {
  return lines(output.checks).length > 0 || lines(output.feedback).length > 0
}
const head = (output: Output) => text(output.pushedCommitSha ?? output.reviewedCommitSha ?? output.commitSha).toLowerCase()
export function sameCommit(a: string, b: string): boolean {
  return a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a))
}
export function prArtifact(value: unknown): StageReviewArtifact | null {
  const raw = text(value)
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    const github = url.hostname === 'github.com' && url.pathname.match(/^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/.*)?$/)
    const gitlab = url.hostname === 'gitlab.com' && url.pathname.match(/^\/(.+)\/-\/merge_requests\/(\d+)(?:\/.*)?$/)
    const match = github || gitlab
    if (!match) return null
    return { kind: 'pr', url: `${url.origin}/${match[1]}/${github ? 'pull' : '-/merge_requests'}/${match[2]}`,
      title: `${github ? 'PR' : 'MR'} #${match[2]}`, subtitle: match[1] }
  } catch { return null }
}
export function documentArtifact(path: string): StageReviewArtifact | null {
  if (!path) return null
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) {
    try {
      const url = new URL(path)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
      return { kind: 'document', url: url.toString(), title: uiText('設計文件'), subtitle: url.hostname }
    } catch { return null }
  }
  return { kind: 'document', path, title: uiText('設計文件'), subtitle: path.split('/').pop() || path }
}

/** A path or link, not prose: one token ending in a file extension, or an http(s) URL. */
export function isFileReference(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value) || (!/\s/.test(value) && /\.[a-z\d]{1,8}$/i.test(value))
}

/** Read completed evidence, never the agent's goal or arbitrary URLs in task notes.
 * Hosts provide causal record IDs; older hosts get a conservative time cutoff.
 * Older implementation detail is joined by an exact commit or document path.
 * A record from a parallel branch that finished after activation cannot replace
 * this visit's review subject. The host supplies exact parallel-branch ancestry.
 */
export function stageReviewContent({ task, stage, records }: {
  task: Pick<Task, 'id' | 'title' | 'notes'>
  stage: TaskWorkflowStage
  records: TaskStageRecord[]
}): StageReviewContent {
  const lineage = stage.reviewRecordIds ? new Set(stage.reviewRecordIds) : null
  const eligible = records.filter(record => record.taskId === task.id && record.status === 'done' && record.output
    && (!lineage || lineage.has(record.id))
    && (record.visitId === stage.visitId || (record.completedAt ?? record.createdAt) <= stage.arrivedAt))
    .sort((a, b) => (b.completedAt ?? b.createdAt) - (a.completedAt ?? a.createdAt) || b.createdAt - a.createdAt)
  const latest = eligible.find(record => material(record.output!))
  // The newest Preview must test or explicitly carry to this Review head; the subject stays that Review.
  // A person's decision carries feedback too, but tested nothing, whatever its gate is called.
  const newestPreview = eligible.find(record => record.decidedBy !== 'human' && /preview/i.test(record.nodeName) && previewMaterial(record.output!))
  const newestReview = eligible.find(record => record.nodeName === 'Review' && prArtifact(content(record.output!).pullRequestUrl))
  // A Preview may test a companion PR (the frontend of a backend-led change); its head counts as the Review's.
  const previewHead = newestPreview && newestReview ? reviewHeads(newestReview.output!)
    .find(candidate => sameCommit(text(newestPreview.output!.reviewedCommitSha).toLowerCase(), candidate.sha)
      || sameCommit(text(object(newestPreview.output!.carriedForward).currentHeadSha).toLowerCase(), candidate.sha)) : undefined
  const preview = previewHead ? newestPreview! : null
  const carry = object(preview?.output?.carriedForward)
  const origin = preview?.output?.carriedForward ? records.find(record => record.id === carry.fromRecordId
    && record.taskId === task.id && record.status === 'done' && record.output?.condition === 'approved'
    && !record.output.carriedForward) : undefined
  const reportPreview = preview?.output?.carriedForward ? origin ?? null : preview
  const carried: CarriedTestReport | undefined = origin ? {
    testedSha: text(origin.output?.reviewedCommitSha).toLowerCase() || undefined,
    testedAt: origin.completedAt ?? origin.createdAt,
    currentHeadSha: text(carry.currentHeadSha).toLowerCase() || undefined
  } : undefined
  const reviewed = preview ? newestReview : null
  const primary = content((reviewed ?? latest)?.output ?? {})
  const docPath = text(primary.designDocPath)
  const reviewedSha = text(primary.reviewedCommitSha) || text(primary.commitSha)
  const related = eligible.filter(record => record !== latest && (
    reviewedSha ? text(content(record.output!).commitSha) === reviewedSha
      : docPath && text(content(record.output!).designDocPath) === docPath
  )).map(record => content(record.output!))
  const sources = [primary, ...related]
  const field = (...keys: string[]) => firstLines(...sources.flatMap(source => keys.map(key => source[key])))
  const design = /design|設計/i.test(stage.name)
  const artifacts: StageReviewArtifact[] = []
  const prSource = sources.find(source => prArtifact(source.pullRequestUrl ?? source.prUrl))
  const pr = prSource ? prArtifact(prSource.pullRequestUrl ?? prSource.prUrl) : null
  if (pr && !design) {
    artifacts.push(pr)
    if (Array.isArray(prSource?.companionPullRequests)) {
      for (const companion of prSource.companionPullRequests) {
        const artifact = prArtifact(object(companion).url)
        if (artifact && !artifacts.some(existing => existing.url === artifact.url)) artifacts.push(artifact)
      }
    }
  }
  const document = documentArtifact(docPath)
  if (document) artifacts.push(document)
  // designEvidence is meant to name image files; a sentence there is a note, not something to open.
  for (const path of field('designEvidence').filter(isFileReference)) {
    const artifact = documentArtifact(path)
    if (artifact && !artifacts.some(existing => (existing.path ?? existing.url) === (artifact.path ?? artifact.url))) {
      artifacts.push({ ...artifact, title: uiText('設計稿') })
    }
  }
  const screenshots = stage.reviewEvidence?.filter(evidence => {
    // Carried screenshots retain their original Review/record binding and tested SHA.
    if (origin && evidence.taskId === task.id && evidence.recordId === origin.id) {
      return sameCommit(evidence.testedSha ?? evidence.headSha, text(origin.output?.reviewedCommitSha).toLowerCase())
    }
    const currentReview = eligible.find(record => record.nodeName === 'Review')
    if (currentReview && evidence.reviewRecordId !== currentReview.id) return false
    const review = eligible.find(record => record.id === evidence.reviewRecordId)
    if (!review || evidence.taskId !== task.id || !eligible.some(record => record.id === evidence.recordId)) return false
    const value = content(review.output!), parts = [value, ...(Array.isArray(value.companionPullRequests) ? value.companionPullRequests.map(object) : [])]
    return parts.some(part => prArtifact(part.pullRequestUrl ?? part.url)?.url === evidence.pullRequestUrl
      && text(part.pushedCommitSha ?? part.reviewedCommitSha ?? part.commitSha).toLowerCase() === evidence.headSha)
      && artifacts.some(artifact => artifact.kind === 'pr' && artifact.url === evidence.pullRequestUrl)
  })
  const legacyReport = reportPreview || screenshots?.length ? buildTestReport({ taskId: task.id, preview: reportPreview, pullRequest: previewHead?.pr ?? undefined,
    evidence: screenshots ?? [], artifacts }) : undefined
  if (legacyReport && carried) legacyReport.carried = carried
  // Explicit pages opt any producing stage into the canvas. Invalid requests do
  // not alter the legacy source, and an older request cannot replace newer UAT.
  const requestedReport = eligible.filter(record => record.decidedBy !== 'human' && Array.isArray(record.output!.canvasPages)
    && (!preview || eligible.indexOf(record) <= eligible.indexOf(preview)))
    .map(record => record === preview ? legacyReport! : buildTestReport({ taskId: task.id, preview: record, evidence: [], artifacts }))
    .find(report => report?.pages?.length)
  const testReport = requestedReport ?? legacyReport
  return {
    title: design ? uiText('請 review 這份設計') : pr ? uiText('請 review 這個 PR') : uiText('請 review 這次的成果'),
    issue: field('issue', 'problem', 'issueSummary').length ? field('issue', 'problem', 'issueSummary') : [task.title.trim()],
    rootCause: field('rootCause'),
    changes: firstLines(field('changes', 'changeSummary'), field('summary')),
    findings: firstLines(primary.findings),
    artifacts,
    ...(reportPreview ? { preview: { checks: lines(reportPreview.output!.checks), feedback: lines(reportPreview.output!.feedback), ...(carried ? { carried } : {}) } } : {}),
    ...(screenshots ? { screenshots } : {}),
    ...(testReport ? { testReport } : {}),
    ...(/merge|合併/i.test(stage.name) ? { expectsScreenshots: true } : {})
  }
}

/** Every head a Review covers: its own PR, then its companion PRs, each with the commit it reviewed. */
function reviewHeads(output: Output): Array<{ sha: string; pr: StageReviewArtifact | null }> {
  const value = content(output)
  const parts = [value, ...(Array.isArray(value.companionPullRequests) ? value.companionPullRequests.map(object) : [])]
  return parts.map(part => ({ sha: head(part), pr: prArtifact(part.pullRequestUrl ?? part.prUrl ?? part.url) })).filter(candidate => candidate.sha)
}

const IMAGE = /\.(png|jpe?g|webp)$/i
const LIMIT = { cases: 200, title: 200, group: 80, text: 2000, key: 120, pages: 100, refs: 200 }
const bounded = (value: unknown, max: number) => text(value).slice(0, max)
const fileName = (path: string) => path.split('/').pop() || path
/** `03-mutate_bids-None.png` → `mutate_bids-None`. */
const shotTitle = (path: string) => fileName(path).replace(/\.[^.]+$/, '').replace(/^\d+[-_ ]+/, '') || fileName(path)
const RESULT_PREFIX: Array<[RegExp, TestCaseResult]> = [
  [/^(?:PASS(?:ED)?|OK|通過)\s*[:：]\s*/i, 'pass'],
  [/^(?:FAIL(?:ED)?|未通過|失敗)\s*[:：]\s*/i, 'fail'],
  [/^(?:BLOCKED|SKIP(?:PED)?|NOT[ _]RUN|沒測|未測)\s*[:：]\s*/i, 'not_run']
]
const EVIDENCE_RESULT: Record<ReleaseEvidenceView['result'], TestCaseResult> = { pass: 'pass', fail: 'fail', blocked: 'not_run' }
const ENVIRONMENT: Record<ReleaseEvidenceView['environment'], string> = { get preview() { return uiText('預覽環境') }, get production() { return uiText('正式環境') }, get local() { return uiText('本機隔離環境') } }

function httpUrl(value: unknown): string | undefined {
  try {
    const url = new URL(text(value))
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.toString() : undefined
  } catch { return undefined }
}

/** A check line: an explicit PASS/FAIL/BLOCKED prefix wins, else the record's own verdict. */
function checkResult(check: string, approved: boolean): { title: string; result: TestCaseResult } {
  for (const [prefix, result] of RESULT_PREFIX) if (prefix.test(check)) return { title: check.replace(prefix, '').trim() || check, result }
  return { title: check, result: approved ? 'pass' : 'fail' }
}

/** Agent-reported cases; a screenshot counts only when the same record lists it as an attachment. */
function structuredCases(raw: unknown, taskId: string, attachments: Set<string>): TestReportCase[] {
  if (!Array.isArray(raw)) return []
  const side = (value: unknown): TestReportSide | undefined => {
    const part = object(value)
    const path = text(part.screenshot)
    const shot = path.startsWith('/') && IMAGE.test(path) && attachments.has(path) ? { taskId, path } : undefined
    const body = bounded(part.text, LIMIT.text), provenance = bounded(part.provenance, LIMIT.title)
    if (!body && !shot) return undefined
    return { text: body, ...(provenance ? { provenance } : {}), ...(shot ? { shot } : {}) }
  }
  return raw.slice(0, LIMIT.cases).flatMap((item, index): TestReportCase[] => {
    const value = object(item)
    const result = value.result
    const title = bounded(value.title, LIMIT.title)
    if ((result !== 'pass' && result !== 'fail' && result !== 'not_run') || !title) return []
    const before = side(value.before), after = side(value.after), reason = bounded(value.reason, LIMIT.text), key = text(value.key)
    return [{ id: `case-${index}`, group: bounded(value.group, LIMIT.group) || uiText('檢查'), title, result,
      ...(before ? { before } : {}), ...(after ? { after } : {}), ...(reason ? { reason } : {}),
      ...(key && key.length <= LIMIT.key ? { key } : {}) }]
  })
}

/** Groups stay together in first-seen order; groups with only not-run cases go last, as do not-run cases inside a group. */
export function orderTestCases(cases: TestReportCase[]): TestReportCase[] {
  const groups = new Map<string, TestReportCase[]>()
  for (const item of cases) groups.set(item.group, [...(groups.get(item.group) ?? []), item])
  const sorted = [...groups.values()].map(group => [...group.filter(item => item.result !== 'not_run'), ...group.filter(item => item.result === 'not_run')])
  return [...sorted.filter(group => group.some(item => item.result !== 'not_run')), ...sorted.filter(group => group.every(item => item.result === 'not_run'))].flat()
}

/** The stage's own grouping, with what it names that is not in the report left out; an entry named twice stays where it came first. */
function requestedPages(raw: unknown, ids: Record<string, Array<string | null>>, present: Set<string>): NonNullable<TestReport['pages']> {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, LIMIT.pages).flatMap(entry => {
    const value = object(entry), title = text(value.title), key = text(value.key)
    if (!title || title.length > LIMIT.title || !Array.isArray(value.items)) return []
    const items = value.items.slice(0, LIMIT.refs).flatMap(ref => {
      const match = typeof ref === 'string' ? /^([a-z]+)\/(0|[1-9]\d{0,5})$/.exec(ref) : null
      const id = match && Object.hasOwn(ids, match[1]) ? ids[match[1]][Number(match[2])] : null
      return id && present.delete(id) ? [id] : []
    })
    return items.length ? [{ title, ...(key && key.length <= LIMIT.key ? { key } : {}), items }] : []
  })
}

function buildTestReport({ taskId, preview, pullRequest, evidence, artifacts }: {
  taskId: string
  preview: TaskStageRecord | null
  pullRequest?: StageReviewArtifact
  evidence: ReleaseEvidenceView[]
  artifacts: StageReviewArtifact[]
}): TestReport {
  const output = preview?.output ?? {}
  const attachments = lines(output.attachments)
  const attached = new Set(attachments.filter(path => path.startsWith('/')))
  const approved = text(output.condition) === 'approved'
  let cases = structuredCases(output.cases, taskId, attached)
  const shown = new Set<string>()
  // Where each entry of the result's own arrays ended up: a reference counts what the stage wrote, the ids count what is shown.
  const named = (raw: unknown, kept: (entry: unknown) => boolean, id: (at: number) => string): Array<string | null> => {
    let at = 0
    return (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map(entry => kept(entry) ? id(at++) : null)
  }
  const filled = (entry: unknown) => typeof entry === 'string' && !!entry.trim()
  const ids: Record<string, Array<string | null>> = {
    cases: Array.isArray(output.cases) ? output.cases.map((_, at) => `case-${at}`) : [],
    checks: named(output.checks, filled, at => `check-${at}`),
    brief: (Array.isArray(object(output.brief).checks) ? object(output.brief).checks as unknown[] : []).map((_, at) => `brief-${at}`),
    attachments: named(output.attachments, entry => filled(entry) && IMAGE.test((entry as string).trim()), at => `shot-${at}`)
  }
  const alternatives: TestReportCase[] = lines(output.checks).map((check, index) => {
    const { title, result } = checkResult(check, approved)
    return { id: `check-${index}`, group: uiText('檢查'), title: title.slice(0, LIMIT.title), result, after: { text: title.slice(0, LIMIT.text) } }
  })
  const brief = Array.isArray(object(output.brief).checks) ? (object(output.brief).checks as unknown[]).map(object) : []
  brief.forEach((check, index) => {
    const result = check.result, title = bounded(check.label, LIMIT.title), detail = bounded(check.detail, LIMIT.text)
    if ((result !== 'pass' && result !== 'fail' && result !== 'not_run') || !title) return
    alternatives.push({ id: `brief-${index}`, group: result === 'not_run' ? uiText('沒測') : uiText('檢查'), title, result,
      ...(result === 'not_run' ? (detail ? { reason: detail } : {}) : { after: { text: detail || title } }) })
  })
  attachments.filter(path => IMAGE.test(path)).forEach((path, index) => {
    alternatives.push({ id: `shot-${index}`, group: uiText('畫面'), title: shotTitle(path), result: approved ? 'pass' : 'fail', after: { text: '', shot: { taskId, path } } })
  })
  // Preserve today's report unless a valid page explicitly asks for an entry
  // the legacy presentation hides (such as a passing brief or a separate shot).
  if (!cases.length) cases = alternatives.filter(item => !item.id.startsWith('brief-') || item.result !== 'pass')
  const pages = requestedPages(output.canvasPages, ids, new Set([...cases, ...alternatives].map(item => item.id)))
  const requested = new Set(pages.flatMap(page => page.items)), present = new Set(cases.map(item => item.id))
  cases.push(...alternatives.filter(item => requested.has(item.id) && !present.has(item.id)))
  for (const item of cases) for (const shot of [item.before?.shot, item.after?.shot]) if (shot) shown.add(shot.path)
  for (const item of evidence) {
    const shot: TestReportShot = { taskId: item.taskId, path: `releaseEvidence:${item.id}`, evidence: item }
    const provenance = [ENVIRONMENT[item.environment], item.testedSha?.slice(0, 7)].filter(Boolean).join(' · ')
    const at = cases.findIndex(entry => entry.title === item.scenario && !entry.after?.shot?.evidence)
    if (at >= 0) cases[at] = { ...cases[at], after: { text: cases[at].after?.text ?? '', provenance, shot } }
    else cases.push({ id: `evidence-${item.id}`, group: uiText('畫面'), title: item.scenario, result: EVIDENCE_RESULT[item.result] ?? 'not_run',
      after: { text: item.relevance ?? '', provenance, shot } })
  }
  const shots = cases.flatMap(item => [item.before?.shot, item.after?.shot]).filter((shot): shot is TestReportShot => !!shot)
  const first = evidence[0]
  const previewUrl = httpUrl(output.previewUrl)
  const testedSha = text(output.reviewedCommitSha).toLowerCase() || first?.testedSha
  const pr = pullRequest ?? (first ? artifacts.find(artifact => artifact.kind === 'pr' && artifact.url === first.pullRequestUrl) : undefined)
  const completedAt = preview ? preview.completedAt ?? preview.createdAt : evidence.length ? Math.max(...evidence.map(item => item.capturedAt)) : undefined
  const recordId = preview?.id ?? [...evidence].sort((a, b) => b.capturedAt - a.capturedAt)[0]?.recordId
  return {
    ...(previewUrl ? { previewUrl } : {}),
    ...(testedSha ? { testedSha } : {}),
    ...(pr ? { pullRequest: pr } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(recordId ? { recordId } : {}),
    producerOrder: cases.map(item => item.id),
    cases: orderTestCases(cases),
    ...(pages.length ? { pages } : {}),
    feedback: lines(output.feedback),
    files: attachments.filter(path => path.startsWith('/') && !shown.has(path)).map(path => ({ taskId, path, name: fileName(path) })),
    registered: shots.every(shot => !!shot.evidence)
  }
}

/** The code review's own checks join the report as their own group, so one block holds every test result. */
export function withReviewChecks(report: TestReport | undefined, review: {
  checks: Array<{ label: string; result: TestCaseResult; detail?: string }>
  verification: string[]
  reviewedCommit: string | null
} | null): TestReport | undefined {
  if (!review || (!review.checks.length && !review.verification.length)) return report
  const cases = review.checks.map((check, index): TestReportCase => ({ id: `review-${index}`, group: uiText('審查'), title: check.label, result: check.result,
    after: { text: check.detail || check.label } }))
  if (!report) return { ...(review.reviewedCommit ? { testedSha: review.reviewedCommit.toLowerCase() } : {}), cases, feedback: review.verification, files: [], registered: true }
  return { ...report, cases: orderTestCases([...report.cases, ...cases]), feedback: [...report.feedback, ...review.verification] }
}
