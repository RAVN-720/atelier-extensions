'use strict'

// Deployment verifier: a merged version counts as deployed when a CI job
// reports the declared GitHub commit status context as success on a
// commit on the merged branch that contains it. Release mode follows a bot commit
// in another repository whose message names the merged SHA.

const PROVIDER = 'github-commit-status'
const RELEASE_MODE = 'contains-merged-sha'
const SHA = /^[0-9a-f]{40}$/
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._\/-]{1,200}(?<![/.])$/
const IDENTITY_KEYS = new Set(['statusContext', 'repository', 'releaseCommit'])
// Newest commits read per status repository and branch; one GraphQL request
// serves every target on that branch.
const HISTORY = 20
// Own requests per probe (branch reads plus containment checks), below the
// host's 20-request cap. Containment results persist in the probe cache, so a
// probe that runs out of checks continues where it stopped.
const REQUEST_BUDGET = 14
const CONTAINMENT_KEY = 'containment'
const TRANSIENT = 'GitHub 狀態查詢暫時失敗，請稍後重試。'

const commitFields = 'oid committedDate url message status { contexts { id context state targetUrl description createdAt } }'
const history = `... on Commit { history(first:${HISTORY}){ nodes { ${commitFields} } } }`
const sourceField = `source: repository(owner:$sourceOwner,name:$sourceName){ object(oid:$oid){ ... on Commit { ${commitFields} } } }`
const variables = '$owner:String!,$name:String!,$sourceOwner:String!,$sourceName:String!,$oid:GitObjectID!'
const branchQuery = `query(${variables},$ref:String!){ ${sourceField} target: repository(owner:$owner,name:$name){ ref(qualifiedName:$ref){ target { ${history} } } } }`
const defaultBranchQuery = `query(${variables}){ ${sourceField} target: repository(owner:$owner,name:$name){ defaultBranchRef { target { ${history} } } } }`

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

  // One request per status repository and branch, carrying every status
  // context, so all targets on that branch share it.
  async function readBranch(input, { statusRepo, sourceRepo, branch }) {
    const [owner, name] = statusRepo.split('/')
    const [sourceOwner, sourceName] = sourceRepo.split('/')
    const { output } = await gh(input, ['api', 'graphql', '-f', `query=${branch ? branchQuery : defaultBranchQuery}`,
      '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `sourceOwner=${sourceOwner}`, '-f', `sourceName=${sourceName}`,
      '-f', `oid=${input.proof.commit}`, ...(branch ? ['-f', `ref=refs/heads/${branch}`] : [])])
    let response
    try { response = JSON.parse(output) }
    catch { throw new DeploymentTransportError('GitHub 狀態查詢回應格式錯誤，請稍後重試。') }
    // Classify errors before reading data: only a missing repository or a
    // refused access is a declaration problem; anything else is transient.
    const errors = Array.isArray(response?.errors) ? response.errors : []
    const kind = error => String(error?.type ?? error?.extensions?.code ?? '').toUpperCase()
    if (errors.some(error => kind(error) === 'RATE_LIMITED' || /rate.?limit/i.test(String(error?.message)))) {
      throw new DeploymentTransportError('GitHub 狀態查詢被限流。', true)
    }
    if (errors.some(error => ['FORBIDDEN', 'UNAUTHORIZED'].includes(kind(error)))) {
      throw new InvalidDeployment('GitHub 狀態查詢缺少認證或存取權限，請修復後重試部署驗證。')
    }
    for (const [alias, repository] of [['source', sourceRepo], ['target', statusRepo]]) {
      if (errors.some(error => kind(error) === 'NOT_FOUND' && error?.path?.[0] === alias)) {
        throw new InvalidDeployment(`無法讀取 ${repository}，請確認儲存庫名稱與存取權限。`)
      }
    }
    const data = response?.data
    if (errors.length || !data?.source || !data.target) throw new DeploymentTransportError(TRANSIENT)
    const merged = data.source.object
    if (!merged || merged.oid !== input.proof.commit) throw new InvalidDeployment(`${sourceRepo} 找不到合併版本 ${input.proof.commit.slice(0, 7)}。`)
    const ref = branch ? data.target.ref : data.target.defaultBranchRef
    if (!ref) throw new InvalidDeployment(`${statusRepo} 找不到${branch ? `分支 ${branch}` : '預設分支'}。`)
    const nodes = ref.target?.history?.nodes
    if (!Array.isArray(nodes)) throw new DeploymentTransportError(TRANSIENT)
    return { merged, nodes: nodes.filter(node => SHA.test(node?.oid ?? '')) }
  }

  // Containment of one commit in another never changes, so results are kept in
  // the restart-safe probe cache and shared by every target.
  function containment(input, maxCompares) {
    const page = input.cache?.read(CONTAINMENT_KEY)
    const known = new Map((Array.isArray(page?.items) ? page.items : [])
      .filter(item => typeof item?.key === 'string' && typeof item.contains === 'boolean').map(item => [item.key, item.contains]))
    let compares = 0
    return async (repository, head) => {
      const base = input.proof.commit
      if (base === head) return true
      const key = `${repository}:${base}...${head}`
      if (known.has(key)) return known.get(key)
      if (compares >= maxCompares) return null
      compares++
      const { output, notFound } = await gh(input, ['api', `repos/${repository}/compare/${base}...${head}`, '--jq', '.status'], { notFound: true })
      const status = notFound ? 'missing' : String(output).trim()
      if (!['ahead', 'identical', 'behind', 'diverged', 'missing'].includes(status)) throw new DeploymentTransportError('GitHub 版本比較回應格式錯誤，請稍後重試。')
      known.set(key, status === 'ahead' || status === 'identical')
      input.cache?.write(CONTAINMENT_KEY, { items: [...known].map(([key, contains]) => ({ key, contains })), nextPage: 0, complete: true, head: '' })
      return known.get(key)
    }
  }

  function after(node, mergedDate) {
    const date = Date.parse(node.committedDate)
    return Number.isFinite(date) && date >= mergedDate
  }

  function statusOf(node, statusContext) {
    const contexts = node.status?.contexts
    return Array.isArray(contexts) ? contexts.find(context => context?.context === statusContext) ?? null : null
  }

  function firstLine(message) {
    return String(message ?? '').split('\n')[0].trim()
  }

  // Newest first. `version` is the merged-repository commit the candidate
  // deploys and `compareRepo` where its containment is checked.
  function candidates(proof, plan, merged, nodes) {
    const mergedDate = Date.parse(merged.committedDate)
    const withStatus = node => ({ node, status: statusOf(node, plan.statusContext) })
    if (!plan.release) {
      return [...nodes.filter(node => node.oid !== proof.commit && after(node, mergedDate)), merged]
        .map(node => ({ ...withStatus(node), version: node.oid, compareRepo: plan.statusRepo }))
    }
    const exact = new RegExp(`(?<![0-9a-f])${proof.commit}(?![0-9a-f])`)
    const direct = nodes.filter(node => exact.test(node.message ?? ''))
    // Later bumps count only on the release line that reports this target's
    // status (staging, not an alpha line naming the same SHA).
    const line = direct.find(node => statusOf(node, plan.statusContext))
    const template = line ? firstLine(line.message).toLowerCase().replace(exact, '\0') : null
    return nodes.flatMap(node => {
      if (direct.includes(node)) return [{ ...withStatus(node), version: proof.commit, compareRepo: plan.sourceRepo }]
      if (!after(node, mergedDate)) return []
      const versions = [...new Set((node.message ?? '').toLowerCase().match(/(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g) ?? [])]
      if (versions.length !== 1) return []
      if (template !== null && firstLine(node.message).toLowerCase().replace(versions[0], '\0') !== template) return []
      return [{ ...withStatus(node), version: versions[0], compareRepo: plan.sourceRepo }]
    })
  }

  // The newest commit that reports the context and contains the merge decides.
  async function decide(plan, list, contains) {
    for (const candidate of list) {
      if (!candidate.status) continue
      const included = await contains(candidate.compareRepo, candidate.version)
      if (included === null) return { pending: '版本比對尚未完成，下一輪繼續' }
      if (!included) continue
      const state = candidate.status.state
      if (state === 'SUCCESS') return { success: candidate }
      if (state === 'FAILURE' || state === 'ERROR') return { failure: candidate }
      return { pending: '狀態仍在執行' }
    }
    return { pending: plan.release ? '尚未在包含此合併版本的 release commit 上回報狀態（可能等待核准）' : '尚未在包含此合併版本的提交上回報狀態（可能等待核准）' }
  }

  function planTarget(proof, target) {
    const mode = parseIdentity(target)
    const sourceRepo = ownerName(proof.canonicalRepo).toLowerCase()
    const statusRepo = mode.repository ?? sourceRepo
    if (mode.release && statusRepo === sourceRepo) throw invalid(target, 'releaseCommit 的 identity.repository 必須是另一個儲存庫。')
    if (!mode.release && statusRepo !== sourceRepo) throw invalid(target, `狀態在 ${statusRepo}，與合併的 ${sourceRepo} 不同；請改用 releaseCommit。`)
    // Direct statuses live on the branch the PR merged into; a release
    // repository is read on its default branch.
    let branch = null
    if (!mode.release) {
      branch = proof.targetBranch ?? proof.defaultBranch
      if (typeof branch !== 'string' || !BRANCH.test(branch)) throw new InvalidDeployment(`${target.label}：無法確認 ${proof.canonicalRepo} 的目標分支。`)
    }
    return { ...mode, target, sourceRepo, statusRepo, branch }
  }

  function evidenceFor(input, plan, { node, status, version }) {
    const { proof } = input
    const statusUrl = parseHttpsUrl(status.targetUrl)?.href
    return {
      ...input.publication,
      provider: plan.target.provider,
      label: plan.target.label,
      status: 'success',
      identity: { context: plan.statusContext, environment: plan.target.label, creator: PROVIDER, project: `github.com/${plan.statusRepo}` },
      deploymentId: node.oid,
      deploymentStatusId: status.id,
      statusId: status.id,
      commit: proof.commit,
      repository: proof.canonicalRepo,
      liveCommit: version,
      statusRepository: `github.com/${plan.statusRepo}`,
      statusCommit: node.oid,
      ...(parseHttpsUrl(node.url) ? { statusCommitUrl: node.url } : {}),
      ...(plan.release ? { releaseCommit: node.oid } : {}),
      ...(statusUrl ? { statusUrl } : {}),
      ...(typeof status.createdAt === 'string' ? { statusCreatedAt: status.createdAt } : {}),
      ...(parseHttpsUrl(plan.target.url) ? { url: plan.target.url } : {})
    }
  }

  async function verifyTargets(input) {
    const plans = input.targets.map(target => planTarget(input.proof, target))
    const branches = new Map()
    const groups = new Set(plans.map(plan => `${plan.statusRepo}\0${plan.branch ?? ''}`))
    const contains = containment(input, Math.max(1, REQUEST_BUDGET - groups.size))
    const evidence = [], pending = []
    for (const plan of plans) {
      const key = `${plan.statusRepo}\0${plan.branch ?? ''}`
      if (!branches.has(key)) branches.set(key, await readBranch(input, plan))
      const { merged, nodes } = branches.get(key)
      const result = await decide(plan, candidates(input.proof, plan, merged, nodes), contains)
      if (result.failure) {
        const { node, status } = result.failure
        const link = parseHttpsUrl(status.targetUrl)?.href ?? node.url
        throw new InvalidDeployment(`${plan.target.label}：${plan.statusContext} 在 ${plan.statusRepo}@${node.oid.slice(0, 7)} 執行失敗（${link}）。`)
      }
      if (result.success) evidence.push(evidenceFor(input, plan, result.success))
      else pending.push({ provider: plan.target.provider, label: plan.target.label, reason: `${plan.target.label}：${plan.statusContext} ${result.pending}。` })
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
