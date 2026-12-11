'use strict'

// Deployment verifier: a merged version counts as deployed when a CI job
// reports the declared GitHub commit status context as success on a
// default-branch commit that contains it. Release mode follows a bot commit
// in another repository whose message names the merged SHA.

const PROVIDER = 'github-commit-status'
const RELEASE_MODE = 'contains-merged-sha'
const SHA = /^[0-9a-f]{40}$/
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/
const IDENTITY_KEYS = new Set(['statusContext', 'repository', 'releaseCommit'])
// Newest default-branch commits read per probe; one GraphQL request.
const HISTORY = 20
// Containment checks per target; the probe shares a 20-request cap.
const MAX_COMPARES = 3

const statusFields = 'status { context(name:$context){ id state targetUrl description createdAt } }'
const query = 'query($owner:String!,$name:String!,$sourceOwner:String!,$sourceName:String!,$oid:GitObjectID!,$context:String!){'
  + ` source: repository(owner:$sourceOwner,name:$sourceName){ object(oid:$oid){ ... on Commit { oid committedDate url ${statusFields} } } }`
  + ` target: repository(owner:$owner,name:$name){ nameWithOwner defaultBranchRef { name target { ... on Commit { history(first:${HISTORY}){ nodes { oid committedDate message url ${statusFields} } } } } } }`
  + ' }'

function createVerifier({ InvalidDeployment, PendingDeployment, DeploymentTransportError, parseHttpsUrl }) {
  function invalid(target, detail) {
    return new InvalidDeployment(`${typeof target?.label === 'string' ? target.label : PROVIDER} 的部署目標宣告無效：${detail}`)
  }

  function parseIdentity(target) {
    const identity = target?.metadata?.identity
    if (!identity || typeof identity !== 'object' || Array.isArray(identity)) throw invalid(target, '需要 identity.statusContext。')
    const unknown = Object.keys(identity).filter(key => !IDENTITY_KEYS.has(key))
    if (unknown.length) throw invalid(target, `不支援的 identity 欄位 ${unknown.slice(0, 3).join('、')}。`)
    const { statusContext, repository, releaseCommit } = identity
    if (typeof statusContext !== 'string' || !statusContext.trim() || statusContext.length > 255
      || statusContext !== statusContext.trim() || /[\u0000-\u001f\u007f]/.test(statusContext)) {
      throw invalid(target, 'identity.statusContext 必須是非空的狀態名稱。')
    }
    if (repository !== undefined && (typeof repository !== 'string' || !REPOSITORY.test(repository)
      || ['.', '..'].includes(repository.split('/')[1]) || repository.endsWith('.git'))) {
      throw invalid(target, 'identity.repository 必須是 owner/name。')
    }
    if (releaseCommit !== undefined && releaseCommit !== RELEASE_MODE) throw invalid(target, `identity.releaseCommit 只接受 "${RELEASE_MODE}"。`)
    if (releaseCommit && !repository) throw invalid(target, 'releaseCommit 需要同時宣告 identity.repository。')
    return { statusContext, repository: repository?.toLowerCase(), release: releaseCommit === RELEASE_MODE }
  }

  function ownerName(canonicalRepo) {
    const match = /^github\.com\/([^/]+)\/([^/]+)$/.exec(canonicalRepo ?? '')
    const repository = match && `${match[1]}/${match[2]}`
    if (!repository || !REPOSITORY.test(repository)) throw new InvalidDeployment(`無法解析發布儲存庫 ${canonicalRepo}。`)
    return repository
  }

  async function gh(input, args, { notFound } = {}) {
    const { proof, run, signal, countRequest } = input
    signal.throwIfAborted()
    countRequest()
    try {
      return { output: await run(proof.repo, 'gh', args, proof.canonicalRepo) }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof PendingDeployment || error instanceof InvalidDeployment
        || error instanceof DeploymentTransportError || error?.name === 'AbortError') throw error
      if (error?.code === 'ENOENT') throw new InvalidDeployment('部署驗證找不到 GitHub CLI（gh）；請先在主機安裝並登入後重試。')
      // Host admission failures are not process failures; keep their identity.
      if (typeof error?.code !== 'number' && error?.stderr == null && error?.stdout == null && !error?.killed && !error?.signal) throw error
      const detail = `${error.stderr ?? ''}\n${error.message ?? ''}`
      if (/rate.?limit|HTTP 429/i.test(detail)) throw new DeploymentTransportError('GitHub 狀態查詢被限流。', true)
      if (/HTTP 40[13]|bad credentials|authentication|gh auth login/i.test(detail)) {
        throw new InvalidDeployment('GitHub 狀態查詢缺少認證或存取權限，請修復後重試部署驗證。')
      }
      if (notFound && /HTTP 404|Not Found/i.test(detail)) return { notFound: true }
      // gh exits non-zero on GraphQL errors and prints the response body.
      if (typeof error.stdout === 'string' && error.stdout.trim().startsWith('{')) return { output: error.stdout }
      throw new DeploymentTransportError('GitHub 狀態查詢失敗，請稍後重試。')
    }
  }

  async function readCommits(input, target, statusRepo, sourceRepo, statusContext) {
    const [owner, name] = statusRepo.split('/')
    const [sourceOwner, sourceName] = sourceRepo.split('/')
    const { output } = await gh(input, ['api', 'graphql', '-f', `query=${query}`,
      '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `sourceOwner=${sourceOwner}`, '-f', `sourceName=${sourceName}`,
      '-f', `oid=${input.proof.commit}`, '-f', `context=${statusContext}`])
    let response
    try { response = JSON.parse(output) }
    catch { throw new DeploymentTransportError('GitHub 狀態查詢回應格式錯誤，請稍後重試。') }
    const errors = Array.isArray(response?.errors) ? response.errors : []
    if (errors.some(error => /rate.?limit/i.test(`${error?.type} ${error?.message}`))) throw new DeploymentTransportError('GitHub 狀態查詢被限流。', true)
    const data = response?.data
    if (!data?.source || errors.some(error => error?.path?.[0] === 'source')) throw new InvalidDeployment(`${target.label}：無法讀取 ${sourceRepo}，請確認儲存庫與存取權限。`)
    if (!data.target || errors.some(error => error?.path?.[0] === 'target')) throw new InvalidDeployment(`${target.label}：無法讀取 ${statusRepo}，請確認 identity.repository 與存取權限。`)
    if (errors.length) throw new DeploymentTransportError('GitHub 狀態查詢回應不完整，請稍後重試。')
    const merged = data.source.object
    if (!merged || merged.oid !== input.proof.commit) throw new InvalidDeployment(`${target.label}：${sourceRepo} 找不到合併版本 ${input.proof.commit.slice(0, 7)}。`)
    const nodes = data.target.defaultBranchRef?.target?.history?.nodes
    if (!Array.isArray(nodes)) throw new InvalidDeployment(`${target.label}：無法讀取 ${statusRepo} 的預設分支。`)
    return { merged, nodes: nodes.filter(node => SHA.test(node?.oid ?? '')) }
  }

  async function contains(input, repository, base, head) {
    if (base === head) return true
    const { output, notFound } = await gh(input, ['api', `repos/${repository}/compare/${base}...${head}`, '--jq', '.status'], { notFound: true })
    if (notFound) return false
    const status = String(output).trim()
    if (['ahead', 'identical'].includes(status)) return true
    if (['behind', 'diverged'].includes(status)) return false
    throw new DeploymentTransportError('GitHub 版本比較回應格式錯誤，請稍後重試。')
  }

  function after(node, mergedDate) {
    const date = Date.parse(node.committedDate)
    return Number.isFinite(date) && date >= mergedDate
  }

  // Newest first. `version` is the merged-repo commit the candidate deploys;
  // `contains` is true when that version is known to include the merged commit.
  function candidates(proof, statusRepo, sourceRepo, mode, merged, nodes) {
    const mergedDate = Date.parse(merged.committedDate)
    if (!mode.release) {
      const list = nodes.filter(node => node.oid !== proof.commit && after(node, mergedDate))
        .map(node => ({ node, version: node.oid, contains: null, compareRepo: statusRepo }))
      list.push({ node: { ...merged, message: '' }, version: merged.oid, contains: true, compareRepo: statusRepo })
      return list
    }
    const exact = new RegExp(`(?<![0-9a-f])${proof.commit}(?![0-9a-f])`)
    const direct = nodes.filter(node => exact.test(node.message ?? ''))
    // A later bump of the same release line deploys a newer version.
    const template = direct.length ? firstLine(direct[direct.length - 1].message).replace(exact, '\0') : null
    return nodes.flatMap(node => {
      if (direct.includes(node)) return [{ node, version: proof.commit, contains: true, compareRepo: sourceRepo }]
      if (!after(node, mergedDate)) return []
      const versions = [...new Set((node.message ?? '').toLowerCase().match(/(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g) ?? [])]
      if (versions.length !== 1) return []
      if (template !== null && firstLine(node.message).toLowerCase().replace(versions[0], '\0') !== template.toLowerCase()) return []
      return [{ node, version: versions[0], contains: null, compareRepo: sourceRepo }]
    })
  }

  function firstLine(message) {
    return String(message ?? '').split('\n')[0].trim()
  }

  function stateOf(candidate) {
    return candidate.node.status?.context?.state ?? null
  }

  async function decide(input, target, mode, list) {
    let compares = 0
    let unresolved = false
    const check = async candidate => {
      if (candidate.contains !== null) return candidate.contains
      if (compares >= MAX_COMPARES) { unresolved = true; return null }
      compares++
      candidate.contains = await contains(input, candidate.compareRepo, input.proof.commit, candidate.version)
      return candidate.contains
    }
    for (const candidate of list) {
      if (stateOf(candidate) === 'SUCCESS' && await check(candidate)) return { success: candidate }
    }
    const known = list.filter(candidate => candidate.contains === true)
    if (!known.length) {
      return { pending: mode.release ? '尚未找到包含此合併版本的 release commit' : '尚未在預設分支找到包含此合併版本的狀態' }
    }
    if (unresolved) return { pending: '較新的成功狀態尚待比對' }
    // Other release lines (e.g. alpha) may name the same SHA without this context.
    const decisive = known.find(candidate => stateOf(candidate)) ?? known[0]
    const state = stateOf(decisive)
    if (state === 'FAILURE' || state === 'ERROR') {
      const index = list.indexOf(decisive)
      for (const newer of list.slice(0, index)) {
        if (['PENDING', 'EXPECTED'].includes(stateOf(newer)) && await check(newer)) return { pending: '較新的版本仍在執行' }
      }
      return { failure: decisive }
    }
    return { pending: state ? '狀態仍在執行或等待核准' : '尚未回報狀態（可能等待核准）' }
  }

  function describe(statusRepo, candidate) {
    return `${statusRepo}@${candidate.node.oid.slice(0, 7)}`
  }

  async function verifyTarget(input, target) {
    const { proof } = input
    const mode = parseIdentity(target)
    const sourceRepo = ownerName(proof.canonicalRepo)
    const statusRepo = mode.repository ?? sourceRepo.toLowerCase()
    if (mode.release && statusRepo === sourceRepo.toLowerCase()) {
      throw invalid(target, 'releaseCommit 的 identity.repository 必須是另一個儲存庫。')
    }
    if (!mode.release && statusRepo !== sourceRepo.toLowerCase()) {
      throw invalid(target, `狀態在 ${statusRepo}，與合併的 ${sourceRepo} 不同；請改用 releaseCommit。`)
    }
    const { merged, nodes } = await readCommits(input, target, statusRepo, sourceRepo, mode.statusContext)
    const result = await decide(input, target, mode, candidates(proof, statusRepo, sourceRepo, mode, merged, nodes))
    if (result.pending) return { pending: { provider: target.provider, label: target.label, reason: `${target.label}：${mode.statusContext} ${result.pending}。` } }
    if (result.failure) {
      const status = result.failure.node.status.context
      const link = parseHttpsUrl(status.targetUrl)?.href ?? result.failure.node.url
      throw new InvalidDeployment(`${target.label}：${mode.statusContext} 在 ${describe(statusRepo, result.failure)} 執行失敗（${link}）。`)
    }
    const { node, version } = result.success
    const status = node.status.context
    const statusUrl = parseHttpsUrl(status.targetUrl)?.href
    return { evidence: {
      ...input.publication,
      provider: target.provider,
      label: target.label,
      status: 'success',
      identity: { context: mode.statusContext, environment: target.label, creator: PROVIDER, project: `github.com/${statusRepo}` },
      deploymentId: node.oid,
      deploymentStatusId: status.id,
      statusId: status.id,
      commit: proof.commit,
      repository: proof.canonicalRepo,
      liveCommit: version,
      statusRepository: `github.com/${statusRepo}`,
      statusCommit: node.oid,
      ...(parseHttpsUrl(node.url) ? { statusCommitUrl: node.url } : {}),
      ...(mode.release ? { releaseCommit: node.oid } : {}),
      ...(statusUrl ? { statusUrl } : {}),
      ...(typeof status.createdAt === 'string' ? { statusCreatedAt: status.createdAt } : {}),
      ...(parseHttpsUrl(target.url) ? { url: target.url } : {})
    } }
  }

  async function verifyTargets(input) {
    const evidence = [], pending = []
    for (const target of input.targets) {
      const outcome = await verifyTarget(input, target)
      if (outcome.evidence) evidence.push(outcome.evidence)
      else pending.push(outcome.pending)
    }
    return { evidence, pending, manual: [] }
  }

  // A direct target belongs to the PR in its own repository; a release target
  // belongs to the one PR outside the repository that carries the release commit.
  async function bindTarget({ target, proofs }) {
    const mode = parseIdentity(target)
    const repos = proofs.map(proof => String(proof.canonicalRepo ?? '').toLowerCase())
    const statusRepo = mode.repository && `github.com/${mode.repository}`
    const matching = repos.flatMap((repo, index) => (mode.release ? repo !== statusRepo : !statusRepo || repo === statusRepo) ? [index] : [])
    if (matching.length === 1) return matching[0]
    if (!matching.length) throw invalid(target, `找不到對應 ${mode.repository ?? '此目標'} 的已宣告 PR。`)
    throw invalid(target, mode.release
      ? '多個 PR 都可能是此 release commit 的來源；請將其拆成各自的審查。'
      : '有多個 PR；請宣告 identity.repository 指定狀態所在的儲存庫。')
  }

  return {
    bindingUsesCommitStatuses: false,
    verifyTargets,
    bindTarget,
    async reviewTarget({ target }) { parseIdentity(target) }
  }
}

module.exports = { createVerifier }
