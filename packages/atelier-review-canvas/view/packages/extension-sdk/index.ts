/** Breaking API changes increment the major version. New contributions increment the minor version. */
export const extensionApiVersion = '1.16.0'

export interface SkillContribution {
  key: string
  slug: string
  text: string
  icon?: string
}

export interface ExtensionViewContribution {
  /** A stable ID prefixed with the package name. */
  id: string
  /** A self-contained browser script relative to the package. */
  script: string
  style?: string
  /** Workspace RPCs this view may request through the host. */
  procedures?: string[]
  /** Narrow mount-specific requests; never workspace procedures. */
  hostRequests?: string[]
  capabilities?: Array<'fullscreen' | 'dictation' | 'drawio'>
  /** Exact HTTPS origins and paths the view may open in the system browser. */
  externalUrls?: string[]
  /** A shell slot that discovers the view automatically. */
  slot?: ExtensionViewSlot
  title?: string
}

export type ExtensionViewSlot = 'chat.footer' | 'settings.page' | 'overlay.utility-trigger' | 'overlay.utility-panel' | 'task.detail' | 'review.host-list'

export type ExtensionViewJson = null | boolean | number | string | ExtensionViewJson[] | { [key: string]: ExtensionViewJson }

export interface ExtensionViewState {
  active: boolean
  revision?: number
  params: Record<string, string | null>
  theme?: Record<string, string>
  /** Serializable data supplied by the mounting shell. */
  data?: unknown
  /**
   * The bundled draw.io editor, for views with the 'drawio' capability on a client that serves it
   * (desktop and the browser preview). `url` is the embed page to open in a nested iframe with the
   * embed parameters appended. Absent elsewhere: show the diagram read-only instead.
   */
  drawio?: { url: string }
}

/** Available as globalThis.atelierView inside an extension view. */
export interface ExtensionViewBridge {
  onState(listener: (state: ExtensionViewState) => void): () => void
  call(path: string, input?: unknown, requestId?: string): Promise<unknown>
  /** Device-local JSON shared by this extension's views across app windows. */
  /** Durable device drafts, scoped to this package and host connection. Storage failures reject. */
  getDrafts(): Promise<Record<string, string>>
  setDrafts(changes: Record<string, string | null>): Promise<void>
  onDrafts(listener: (drafts: Record<string, string>) => void): () => void
  draftWindow(): Promise<{ id: string; alive: string[] }>
  /** Atomically transfers keys `prefix + owner + /suffix` from closed views to this view. */
  takeDrafts(prefix: string): Promise<Record<string, string>>
  getDeviceState(): Promise<ExtensionViewJson | undefined>
  setDeviceState(value: ExtensionViewJson): Promise<void>
  onDeviceState(listener: (value: ExtensionViewJson | undefined) => void): () => void
  openExternal(url: string): void
  emit(name: string, value?: unknown): void
  /** Opens the host's full-screen image gallery. Resolves when the user closes it. */
  openMedia(request: ExtensionViewMediaRequest): Promise<void>
  requestHost(name: string, value?: unknown): Promise<unknown>
  setExpanded(expanded: boolean): Promise<void>
  /** Host renders the microphone controls; the sandbox never receives audio permission. */
  dictate(): Promise<{ text: string }>
}

export interface ExtensionViewMediaItem {
  id: string
  page: string
  width: number
  height: number
  label?: string | null
  caption?: string | null
  status?: string
}

/**
 * The host reads each image by calling `image.procedure`, a procedure the view
 * declares, with `{ ...image.input, [image.key]: item.id }` plus `size: 'preview' | 'full'`
 * when `progressive` is set. The procedure returns `{ mimeType, dataBase64 }`.
 */
export interface ExtensionViewMediaRequest {
  title: string
  items: ExtensionViewMediaItem[]
  openId: string
  image: { procedure: string; input?: Record<string, ExtensionViewJson>; key: string; progressive?: boolean }
}

export interface ExtensionManifest {
  name: string
  displayName?: string
  version: string
  engines: { atelier: string }
  main?: string
  contributes?: {
    deploymentVerifiers?: string[]
    previewStatusProviders?: string[]
    calendarProviders?: string[]
    quickLinkStatusProviders?: string[]
    pullRequestStatusProviders?: string[]
    repositoryPublicationProviders?: string[]
    releaseTrackerProviders?: string[]
    accountLoginDrivers?: string[]
    features?: string[]
    views?: ExtensionViewContribution[]
    commands?: string[]
    chatInstructions?: string[]
    skills?: SkillContribution[]
  }
}

export interface DeploymentIdentity {
  context: string
  environment: string
  creator: string
  project: string
  service?: string
  environmentId?: string
}

export interface DeploymentTarget {
  provider: string
  label: string
  url?: string
  identity?: DeploymentIdentity
  /** Original declaration fields for providers with their own identity or evidence format. */
  metadata?: Readonly<{ identity?: unknown; evidence?: unknown }>
}

export interface PublicationProof {
  repo: string
  canonicalRepo: string
  defaultBranch: string
  targetBranch?: string
  kind: 'daemon' | 'external'
  commit: string
  reviewedCommit: string
  pullRequestUrl?: string
  publicationMethod: 'pull_request' | 'direct_push'
  targetDigest: string
}

export interface DeploymentEvidence {
  [detail: string]: unknown
  provider: string
  label: string
  status: 'success' | 'pending' | 'skipped'
  targetBranch?: string
  identity: DeploymentIdentity
  deploymentId: number | string
  deploymentStatusId: number | string
  statusId: number | string
  commit: string
  repository?: string
  pullRequestUrl?: string
  reviewedCommit?: string
  liveCommit?: string
  url?: string
  liveDeployment?: { id: string; commit: string }
  historicalSuccessStatusId?: number
}

export interface DeploymentTargetKey { provider: string; label: string }

export interface ManualTargetCheck extends DeploymentTargetKey {
  [detail: string]: unknown
  commit: string
  reason: string
  checks: string[]
}

/** Return exactly one outcome for each declared target. Existing evidence arrays are also supported. */
export interface DeploymentTargetOutcomes {
  evidence: DeploymentEvidence[]
  pending: DeploymentTargetKey[]
  manual: ManualTargetCheck[]
}

export interface CommitStatus {
  id: number
  state: string
  context: string
  target_url: string
  description?: string
  created_at: string
}

export interface ProbeOptions {
  env?: Readonly<Record<string, string | undefined>>
  reserveRemote?(kind: 'http' | 'git', scope: string): void | Promise<void>
}
export interface ProbePage<T> {
  items: T[]
  nextPage: number
  complete: boolean
  head: string
}

/** A verifier's restart-safe evidence cursor, scoped to its provider and publication. */
export interface ProbeCache {
  read<T>(key: string): ProbePage<T> | undefined
  write<T>(key: string, page: ProbePage<T>): void
}

export interface VerifyTargetsInput {
  proof: PublicationProof
  targets: readonly DeploymentTarget[]
  options: ProbeOptions
  signal: AbortSignal
  publication: { repository: string; reviewedCommit: string; pullRequestUrl?: string }
  run(repo: string, program: string, args: string[], scope?: string, options?: { remote?: 'http' | 'git' }): Promise<string>
  api(path: string): Promise<unknown>
  list<T>(path: string): Promise<T[]>
  countRequest(): void
  cache: ProbeCache
  /** Host artifact directory for verifiers consuming an existing local receipt. */
  artifactsRoot?: string
}

export interface BindTargetInput {
  target: DeploymentTarget
  proofs: readonly PublicationProof[]
  statuses: readonly (readonly CommitStatus[])[]
  options: ProbeOptions
  signal: AbortSignal
  countRequest(): void
}

export interface DeploymentVerifier {
  /** Set false when companion binding identifies the repository from the provider itself. */
  readonly bindingUsesCommitStatuses?: boolean
  readonly supportsCompanionTargets?: boolean
  verifyTargets(input: VerifyTargetsInput): Promise<DeploymentEvidence[] | DeploymentTargetOutcomes>
  bindTarget(input: BindTargetInput): Promise<number>
  reviewTarget?(input: ReviewTargetInput): Promise<void>
  validateSkippedEvidence?(evidence: DeploymentEvidence): boolean
}

export interface ReviewTargetInput {
  target: DeploymentTarget
  signal: AbortSignal
  options: ProbeOptions
  resolveRepository(canonicalRepo: string): Promise<{ canonicalRepo: string; defaultBranch: string } | undefined>
  fetch?: typeof fetch
}

export interface DeploymentHelpers {
  InvalidDeployment: new (message: string) => Error
  PendingDeployment: new (message: string) => Error
  DeploymentTransportError: new (message: string, rateLimited?: boolean, retryAfterMs?: number) => Error
  canonicalGithubRepo(value: string): string | null
  parseHttpsUrl(value: unknown): URL | null
  minimatch(path: string, pattern: string): boolean
}

/** Return the preview key for a recognized commit status context. An empty key is the default preview. */
export type PreviewStatusProvider = (context: string) => string | undefined

const issueStates = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled', 'duplicate'] as const
export type QuickLinkIssueState = typeof issueStates[number]

export function isQuickLinkIssueState(value: unknown): value is QuickLinkIssueState {
  return issueStates.includes(value as QuickLinkIssueState)
}

export interface QuickLinkStatusTarget {
  readonly url: string
  readonly externalId?: string
  readonly projectId: string | null
}

export type QuickLinkStatusRead = { state: QuickLinkIssueState; stateLabel: string } | { error: string }

/** Return reads by target URL. Omitted URLs retain their cached state. */
export type QuickLinkStatusProvider = (input: {
  readonly targets: readonly QuickLinkStatusTarget[]
  readonly fetch: typeof fetch
  apiKeyFor(projectId: string | null): string | undefined
}) => Promise<ReadonlyMap<string, QuickLinkStatusRead>>

export type PullRequestState = 'draft' | 'open' | 'conflict' | 'merged' | 'closed'
export type PreviewState = 'queued' | 'building' | 'ready' | 'failed' | 'not_deployed' | 'skipped'

export interface PullRequestStatusTarget {
  readonly url: string
  readonly owner: string
  readonly repo: string
  readonly number: number
}

/** An observation for the current head only. The host keeps previous ready versions. */
export interface PullRequestPreview {
  key: string
  environment: string
  state: PreviewState
  url?: string
  logUrl?: string
}

export type PullRequestStatusRead = {
  state: PullRequestState
  stateLabel: string
  headSha?: string
  previews?: readonly PullRequestPreview[]
  previewUnknown?: boolean
} | { error: string }

export type PullRequestStatusProvider = (input: {
  readonly targets: readonly PullRequestStatusTarget[]
  readonly trackPreviews: boolean
  /** Requests run with the host's credentials for this scope. */
  readGraphql(query: string): Promise<string>
  previewStatusKey(context: string): string | undefined
  /** Null signals an exceeded limit. Reset times are epoch milliseconds. */
  onRateLimit(snapshot: { remaining: number; resetAt: number } | null): void
}) => Promise<ReadonlyMap<string, PullRequestStatusRead>>

export type PublicationPullRequestField = 'state' | 'url' | 'headSha' | 'mergeSha' | 'baseBranch'

export interface PublicationPullRequest {
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  url?: string
  headSha?: string
  mergeSha?: string
  baseBranch?: string
}

export interface PublicationCommitComparison {
  status: 'ahead' | 'diverged' | 'behind' | 'identical'
  ahead: number
}

/** Provider-owned pagination over host-owned, publication-scoped durable cursors. */
export interface PublicationEvidenceReader {
  api(path: string): Promise<unknown>
  list<T>(path: string): Promise<T[]>
}
export interface PublicationEvidenceInput {
  repository: string
  run(args: string[]): Promise<string>
  cache: ProbeCache
  digest(value: unknown): string
  invalid(message: string): Error
}
export interface PublicationCommandFailure {
  kind: 'rate_limited' | 'unauthorized'
  retryAfterMs?: number
}

/** The host supplies the CLI runner for the chosen checkout, credentials and request budget. */
export interface RepositoryPublicationProvider {
  /** Optional for older packages: evidence reads wait for an upgrade, never use a built-in fallback. */
  createEvidenceReader?(input: PublicationEvidenceInput): PublicationEvidenceReader
  classifyCommandError?(error: unknown): PublicationCommandFailure | undefined
  readPullRequest(input: {
    url: string
    /** Include state and any other fields needed by the checkpoint. */
    fields: readonly PublicationPullRequestField[]
    run(args: string[]): Promise<string>
  }): Promise<PublicationPullRequest>
  compareCommits(input: {
    repository: string; baseSha: string; headSha: string
    run(args: string[]): Promise<string>
  }): Promise<PublicationCommitComparison>
}

export interface ReleaseTrackerScope {
  issueId: string
  teamId: string
  workspaceId: string
}

export interface ReleaseTrackerIssue extends ReleaseTrackerScope {
  stateType: string
}

export type ReleaseTrackerFailureCategory = 'service' | 'auth' | 'scope' | 'invariant'
export type ReleaseRemoteDisposition = 'uncertain' | 'blocked' | 'retry'

export interface ReleaseRemoteError extends Error {
  readonly disposition: ReleaseRemoteDisposition
  readonly retryAt?: number
  readonly category: ReleaseTrackerFailureCategory
  readonly reason: string
}

export interface ReleaseTrackerClientOptions {
  key: string
  /** Check authority before dispatch and before accepting remote responses. */
  current(): void
  /** Reserve each network request, including readbacks and upload destinations. */
  reserve(mutation: boolean): void
  succeeded?(): void
  fetch?: typeof fetch
  now?(): number
  signal?: AbortSignal
}

export interface ReleaseTrackerClient {
  issue(issueId: string, expected?: ReleaseTrackerScope): Promise<ReleaseTrackerIssue>
  comment(commentId: string, scope: ReleaseTrackerScope, body: string): Promise<boolean>
  createComment(commentId: string, scope: ReleaseTrackerScope, body: string): Promise<void>
  complete(scope: ReleaseTrackerScope): Promise<void>
  readAsset(assetUrl: string, sha256: string): Promise<boolean>
  /** Persist the private asset locator through checkpoint before putting any bytes. */
  upload(bytes: Uint8Array, mime: string, checkpoint: (assetUrl: string) => void): Promise<string>
}

export interface ReleaseTrackerProvider {
  createClient(options: ReleaseTrackerClientOptions): ReleaseTrackerClient
  assetUrl(value: string): URL
  acceptsIssueId?(value: string): boolean
}

export interface CalendarBusyEvent {
  id: string
  title: string
  start: number
  end: number
}

export interface CalendarBlockWrite {
  blockId: string
  date: string
  kind: 'focus' | 'fragment'
  title: string
  start: number
  end: number
  description: string | null
}

export interface CalendarSource {
  readonly kind: string
  readonly displayName?: string
  busyEvents(date: string): Promise<CalendarBusyEvent[]>
  createBlock(block: CalendarBlockWrite): Promise<string>
  updateBlock(eventId: string, block: CalendarBlockWrite): Promise<'updated' | 'not_found' | void>
  removeBlock(eventId: string): Promise<void>
}

export interface CalendarProviderStatus {
  clientConfigured: boolean
  connected: boolean
  calendarName: string
  calendarId: string | null
  lastError: string | null
}

export interface CalendarSelection {
  id: string
  name: string
  color: string | null
  primary: boolean
  busyOnly: boolean
  selected: boolean
}

export interface CalendarProviderSources {
  state: 'not_configured' | 'disconnected' | 'connected' | 'needs_reauth'
  error: string | null
  calendars: CalendarSelection[]
}

export interface CalendarProvider {
  status(): CalendarProviderStatus
  source(): CalendarSource | null
  listSources(): Promise<CalendarProviderSources>
  selectCalendars(input: { calendarIds: string[] }): Promise<CalendarProviderSources>
  startAuth(input?: { redirectUri?: string }): { url: string; redirectUri: string; scopes: string[] }
  connect(input: { code: string }): Promise<CalendarProviderStatus>
  disconnect(): CalendarProviderStatus
}

/** Provider-scoped storage. The vault handles secret encryption on the daemon host. */
export interface CalendarProviderStorage {
  exists(key: string): boolean
  read(key: string): string
  write(key: string, text: string): void
  remove(key: string): void
  displayPath(key: string): string
  readonly vault: {
    encrypt(text: string): Promise<string>
    decrypt(text: string): Promise<string>
  }
}

/** Dates and minutes on the daemon's local clock, including daylight-saving transitions. */
export interface CalendarTime {
  localDate(at: number): string
  minuteOfDay(at: number): number
  instantAt(date: string, minute: number): number
  addDays(date: string, days: number): string
  isTimeboxDate(value: unknown): value is string
}

export interface AccountLoginPage { url: string; userCode: string | null }

export interface AccountLoginEvents {
  /** Report a page the user can open, including a replacement after a refusal. */
  page(page: AccountLoginPage, refused?: 'wrong_code' | 'failed'): void
  /** The CLI holds a login. The host independently verifies which account it belongs to. */
  signedIn(): void
  ended(): void
}

export interface AccountLoginProcess {
  /** Accept pasted text from the login form. Do not store or log it. */
  submit(text: string): void
  /** Allow the native CLI time to finish committing a login at shutdown if `keep` is true. */
  stop(graceMs?: number, keep?: boolean): Promise<void>
}

export interface AccountLoginRpcEvents {
  onNotification?(method: string, params: Record<string, unknown>): void
  onEnd?(): void
}

export interface AccountLoginRpc {
  request<T = Record<string, unknown>>(method: string, params?: object, timeoutMs?: number): Promise<T>
  stop(graceMs?: number, keep?: boolean): Promise<void>
}

export interface AccountLoginServices {
  readonly LoginInputError: new (message: string, code: string) => Error
  /** Open the host's native transport for the home allocated to this sign-in. */
  openRpc(home: string | null, callbacks?: AccountLoginRpcEvents): AccountLoginRpc
  /** Match a sanitized CLI refusal without returning its private contents. */
  isRefusal?(error: unknown, pattern?: RegExp): boolean
}

export interface AccountLoginDriver {
  /** A null home requests the provider's default configuration directory. */
  start(input: { home: string | null; method: string }, events: AccountLoginEvents, services: AccountLoginServices): AccountLoginProcess
}

export type ExtensionCommand = (input: unknown) => unknown | Promise<unknown>

export interface ExtensionContext {
  readonly id: string
  readonly version: string
  readonly deployments: {
    readonly helpers: DeploymentHelpers
    registerVerifier(id: string, verifier: DeploymentVerifier): void
  }
  readonly previews: {
    registerStatusProvider(id: string, provider: PreviewStatusProvider): void
  }
  readonly quickLinks: {
    registerStatusProvider(id: string, provider: QuickLinkStatusProvider): void
  }
  readonly pullRequests: {
    registerStatusProvider(id: string, provider: PullRequestStatusProvider): void
  }
  readonly publication: {
    registerProvider(id: string, provider: RepositoryPublicationProvider): void
  }
  readonly releaseTrackers: {
    readonly helpers: {
      ReleaseRemoteError: new (disposition: ReleaseRemoteDisposition, retryAt?: number, category?: ReleaseTrackerFailureCategory, reason?: string) => ReleaseRemoteError
    }
    registerProvider(id: string, provider: ReleaseTrackerProvider): void
  }
  readonly calendars: {
    registerProvider(id: string, provider: CalendarProvider): void
    storage(id: string): CalendarProviderStorage
    readonly time: CalendarTime
  }
  readonly accountLogins: {
    registerDriver(id: string, driver: AccountLoginDriver): void
  }
  readonly features: {
    /** Supply the declared feature's public implementation for its host adapter. */
    register<T extends object>(id: string, implementation: T): void
  }
  readonly commands: {
    /** Register a declared, package-prefixed daemon procedure. Validate its input before using it. */
    register(id: string, run: ExtensionCommand): void
    readonly ValidationError: new (message: string, code?: string) => Error
  }
  onDispose(dispose: () => void): void
}

export interface ExtensionModule {
  activate(context: ExtensionContext): void
  deactivate?(): void
}

export function defineExtension(extension: ExtensionModule): ExtensionModule {
  return extension
}

export type { VoiceEvent, VoiceStartInput, VoiceBridge, RealtimeVoiceHost, RealtimeVoiceFeature } from './voice'

export type * from './routing'
