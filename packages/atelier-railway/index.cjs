'use strict'

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const SHA = /^[a-f0-9]{40}$/i
const inProgress = ['INITIALIZING', 'QUEUED', 'BUILDING', 'DEPLOYING', 'WAITING']
const activeQuery = `query DeploymentWatchActive($environment: String!, $service: String!) {
  environment(id: $environment) { id name projectId }
  serviceInstance(environmentId: $environment, serviceId: $service) {
    serviceId environmentId activeDeployments { id projectId serviceId environmentId status meta }
  }
}`
const successorQuery = `query DeploymentWatchSuccessor($id: String!, $environment: String!, $service: String!, $pending: DeploymentListInput!) {
  deployment(id: $id) { id projectId serviceId environmentId status meta createdAt }
  deployments(input: $pending, first: 100) {
    edges { node { id projectId serviceId environmentId status meta createdAt } }
    pageInfo { hasNextPage }
  }
  serviceInstance(environmentId: $environment, serviceId: $service) {
    serviceId environmentId activeDeployments { id projectId serviceId environmentId status meta }
  }
}`

function newest(items) {
  return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0]
}

function createVerifier({ InvalidDeployment, PendingDeployment, DeploymentTransportError, canonicalGithubRepo, parseHttpsUrl }) {
  function providerStatusIdentity(status) {
    const url = parseHttpsUrl(status.target_url)
    if (!url || !['railway.com', 'railway.app'].includes(url.hostname)) return null
    const service = /^\/project\/([^/]+)\/service\/([^/]+)\/?$/.exec(url.pathname)
    const environmentId = url.searchParams.get('environmentId')
    const serviceName = /^(.*?) - [^\n]+$/.exec(status.context)?.[1]
    if (!service || !environmentId || !serviceName) return null
    return {
      context: status.context, environment: `${serviceName} / production`, creator: 'railway-app[bot]',
      project: service[1], service: service[2], environmentId
    }
  }

  function providerStatusPending(statuses) {
    const latest = new Map()
    for (const status of statuses) {
      const identity = providerStatusIdentity(status)
      if (!identity) continue
      const key = JSON.stringify(identity)
      const previous = latest.get(key)
      if (!previous || newest([previous, status]) === status) latest.set(key, status)
    }
    return latest.size === 0 || [...latest.values()].some(status => status.state === 'pending')
  }

  function statusIdentity(target, status) {
    const identity = providerStatusIdentity(status)
    if (!identity) return null
    if (target.identity) {
      return Object.entries(target.identity).every(([key, value]) => identity[key] === value) ? identity : null
    }
    const site = parseHttpsUrl(target.url)
    return status.description === `Success - ${site?.hostname}` ? identity : null
  }

  function authFailure() {
    return new InvalidDeployment('Railway 部署證據缺少認證或存取權限，請修復後重試部署驗證。')
  }

  function rateLimit() {
    return new DeploymentTransportError('Railway 部署證據查詢被限流。', true)
  }

  function incompleteEvidence() {
    return new DeploymentTransportError('Railway 未提供完整部署證據，請稍後重試。')
  }

  async function readRailway({ proof, countRequest, run, signal }, query, variables) {
    countRequest()
    let raw
    try {
      raw = await run(proof.repo, 'railway', ['api', query, '--variables', JSON.stringify(variables)], proof.canonicalRepo, { remote: 'http' })
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof PendingDeployment || error instanceof InvalidDeployment
        || error instanceof DeploymentTransportError || error?.name === 'AbortError') throw error
      if (error?.code === 'ENOENT') {
        throw new InvalidDeployment('部署驗證找不到 Railway CLI；請先在主機安裝並設定登入後重試。')
      }
      // The host runner can reject on admission before starting a child. Only
      // classify process failures. Host failures retain their original identity.
      if (typeof error?.code !== 'number' && error?.stderr == null && !error?.killed && !error?.signal) throw error
      const detail = String(error.stderr ?? error.message ?? error)
      if (/429|rate.?limit/i.test(detail)) throw rateLimit()
      if (/401|403|unauthori[sz]ed|forbidden|not (?:logged|signed) in|authentication|railway login/i.test(detail)) throw authFailure()
      throw new DeploymentTransportError('Railway 部署證據查詢失敗，請稍後重試。')
    }

    let response
    try { response = JSON.parse(raw) }
    catch { throw new DeploymentTransportError('Railway 部署證據回應格式錯誤，請稍後重試。') }
    if (Array.isArray(response?.errors)) {
      const codes = response.errors.map(error => error?.extensions?.code)
      if (codes.some(code => code === 'UNAUTHENTICATED' || code === 'FORBIDDEN')) throw authFailure()
      if (codes.some(code => code === 'RATE_LIMITED' || code === 'TOO_MANY_REQUESTS')) throw rateLimit()
    }
    if (!response || response.errors?.length) throw incompleteEvidence()
    return response.data
  }

  async function newerDeployContains({ run, proof }, candidate, originalCreatedAt) {
    const commit = candidate.meta?.commitHash
    if (!(Date.parse(candidate.createdAt) > Date.parse(originalCreatedAt)) || !SHA.test(commit ?? '')) return false
    try {
      await run(proof.repo, 'git', ['merge-base', '--is-ancestor', proof.commit, commit.toLowerCase()])
      return true
    } catch (error) {
      if (error?.code === 1) return false
      if (error?.code === 128) throw new PendingDeployment('較新的部署版本尚未同步到本機，下一輪再確認。')
      throw error
    }
  }

  async function liveSuccessor(input, target, identity, historicalStatus) {
    const { proof, run } = input
    const originalId = historicalStatus && parseHttpsUrl(historicalStatus.target_url)?.searchParams.get('id')
    const ids = [identity.project, identity.service, identity.environmentId]
    if (historicalStatus) ids.push(originalId)
    if (!ids.every(id => typeof id === 'string' && UUID.test(id))) {
      throw new InvalidDeployment(`${target.label} 缺少可核對的 Railway 部署與服務身分（${proof.canonicalRepo}）。`)
    }

    const scope = { environment: identity.environmentId, service: identity.service }
    const response = historicalStatus ? await readRailway(input, successorQuery, {
      ...scope, id: originalId,
      pending: { projectId: identity.project, serviceId: identity.service, environmentId: identity.environmentId, status: { in: inProgress } }
    }) : await readRailway(input, activeQuery, scope)
    const original = response?.deployment
    const instance = response?.serviceInstance
    const repoOf = item => typeof item.meta?.repo === 'string' ? canonicalGithubRepo(`https://github.com/${item.meta.repo}`) : null
    const assertRepository = item => {
      const actualRepo = repoOf(item)
      if (actualRepo !== proof.canonicalRepo) throw new InvalidDeployment(`${target.label} 的 Railway 部署自 ${actualRepo ?? '無法確認的儲存庫'}，與宣告的 ${proof.canonicalRepo} 不符。`)
    }
    const sameSource = item => item.projectId === identity.project && item.serviceId === identity.service
      && item.environmentId === identity.environmentId && repoOf(item) === proof.canonicalRepo && item.meta.branch === proof.defaultBranch
    if (!instance || instance.serviceId !== identity.service || instance.environmentId !== identity.environmentId) {
      throw new InvalidDeployment(`${target.label} 的 Railway 服務與發布目標不符（${proof.canonicalRepo}）。`)
    }
    if (historicalStatus) {
      if (original) assertRepository(original)
      if (!original || original.id !== originalId || !sameSource(original) || original.meta?.commitHash !== proof.commit) {
        throw new InvalidDeployment(`${target.label} 的 Railway 原始部署與發布證據不符（${proof.canonicalRepo}）。`)
      }
      if (['FAILED', 'CRASHED', 'SKIPPED'].includes(original.status)) throw new InvalidDeployment(`${target.label} 的原始 Railway 部署失敗（${proof.canonicalRepo}）。`)
      if (!['SUCCESS', 'REMOVED'].includes(original.status)) throw new PendingDeployment(`${target.label} 的原始 Railway 部署狀態尚未確認（${proof.canonicalRepo}）。`)
    } else {
      const environment = response.environment
      if (environment?.name !== 'production' || environment.id !== identity.environmentId || environment.projectId !== identity.project) {
        throw new InvalidDeployment(`${target.label} 的 Railway 正式環境與發布目標不符。`)
      }
    }

    const active = instance.activeDeployments
    if (!Array.isArray(active) || active.length !== 1) throw new PendingDeployment(`${target.label} 尚無唯一可核對的 Railway 上線版本（${proof.canonicalRepo}）。`)
    const current = active[0]
    if (current) assertRepository(current)
    if (!current || typeof current.id !== 'string' || !UUID.test(current.id) || !sameSource(current)
      || typeof current.meta.commitHash !== 'string' || !SHA.test(current.meta.commitHash)) {
      throw new InvalidDeployment(`${target.label} 目前上線的 Railway 版本身分與發布目標不符（${proof.canonicalRepo}）。`)
    }
    if (['FAILED', 'CRASHED', 'REMOVED', 'SKIPPED'].includes(current.status)) {
      throw new InvalidDeployment(`${target.label} 目前的 Railway 部署失敗或已移除（${proof.canonicalRepo}）。`)
    }
    if (current.status !== 'SUCCESS') throw new PendingDeployment(`${target.label} 目前的 Railway 版本尚未成功上線（${proof.canonicalRepo}）。`)

    const liveCommit = current.meta.commitHash.toLowerCase()
    if (!historicalStatus && liveCommit === proof.commit) throw new PendingDeployment(`${target.label} 等待原版的 Railway 部署紀錄。`)
    try {
      await run(proof.repo, 'git', ['merge-base', '--is-ancestor', proof.commit, liveCommit])
    } catch (error) {
      if (error?.code === 128) throw new PendingDeployment(`${target.label} 目前上線的 Railway 版本尚未同步到本機，下一輪再確認（${proof.canonicalRepo}）。`)
      if (error?.code !== 1) throw error
      // Before the first receipt, the old live version can simply predate this merge.
      if (!historicalStatus) throw new PendingDeployment(`${target.label} 等待包含此合併版本的 Railway 部署。`)
      const pending = response.deployments
      if (!pending || !Array.isArray(pending.edges) || typeof pending.pageInfo?.hasNextPage !== 'boolean') throw incompleteEvidence()
      for (const edge of pending.edges) {
        const candidate = edge?.node
        if (!candidate) throw incompleteEvidence()
        if (UUID.test(candidate.id) && sameSource(candidate) && inProgress.includes(candidate.status)
          && await newerDeployContains(input, candidate, original.createdAt)) {
          throw new PendingDeployment(`${target.label} 較新的 Railway 部署仍在進行，等待上線後再確認（${proof.canonicalRepo}）。`)
        }
      }
      if (pending.pageInfo.hasNextPage) throw new PendingDeployment('Railway 進行中的部署證據尚未完整，下一輪再確認。')
      throw new InvalidDeployment(`${target.label} 目前上線的 Railway 版本不包含此合併版本（可能已回滾或部署其他版本）（${proof.canonicalRepo}）。`)
    }
    return { id: current.id, commit: liveCommit }
  }

  function resolveStatus(proof, target, statuses) {
    const identities = new Map()
    for (const status of statuses) {
      const identity = statusIdentity(target, status)
      if (identity) identities.set(JSON.stringify(identity), identity)
    }
    if (identities.size > 1) throw new InvalidDeployment(`無法將 ${target.provider} 目標 ${target.label} 唯一對應至 repository 的部署身分（${proof.canonicalRepo}）。`)
    if (!identities.size) {
      if (providerStatusPending(statuses)) throw new PendingDeployment(`${target.label} 的 ${target.provider} 部署尚未完成，等待部署狀態（${proof.canonicalRepo}）。`)
      throw new InvalidDeployment(`無法將 ${target.provider} 目標 ${target.label} 對應至此版本的部署狀態；請確認 Review 宣告的目標網址或身分（${proof.canonicalRepo}）。`)
    }
    const [identity] = identities.values()
    const status = newest(statuses.filter(item => statusIdentity({ ...target, identity }, item)))
    // Newer states with the same context must still identify their target.
    const ambiguousNewer = statuses.some(item => item.context === identity.context && item.id !== status.id
      && newest([item, status]) === item && !providerStatusIdentity(item))
    if (ambiguousNewer) throw new InvalidDeployment(`${target.label} 的較新狀態缺少可核對的目標身分（${proof.canonicalRepo}）。`)
    if (['failure', 'error', 'inactive'].includes(status.state)) throw new InvalidDeployment(`${target.label} 的最新部署失敗或已停用（${proof.canonicalRepo}）。`)

    return { identity, status }
  }

  function deploymentFor(deployments, sha, identity) {
    return newest(deployments.filter(item => item.sha === sha && item.environment === identity.environment
      && item.creator?.login === identity.creator && item.payload?.environmentId === identity.environmentId))
  }

  // A previous deployment can identify a service, never prove what is live.
  // Railway may reactivate an older GitHub deployment after a later one went inactive.
  async function discoverService(input, target, recent, statusesFor) {
    const seen = new Set()
    for (const item of recent) {
      if (item.creator?.login !== 'railway-app[bot]' || typeof item.environment !== 'string' || !item.environment.endsWith(' / production')
        || typeof item.sha !== 'string' || !SHA.test(item.sha) || item.sha === input.proof.commit) continue
      const key = JSON.stringify([item.environment, item.payload?.environmentId])
      if (seen.has(key)) continue
      seen.add(key)
      const statuses = await statusesFor(item.sha)
      if (!statuses.some(status => status.creator?.login === 'railway-app[bot]' && statusIdentity(target, status))) continue
      const { identity } = resolveStatus(input.proof, target, statuses)
      if (identity.environment === item.environment && identity.environmentId === item.payload?.environmentId) return identity
    }
    throw new PendingDeployment(`${target.label} 等待可核對的 Railway 正式服務紀錄。`)
  }

  async function verifyMissingPublication(input, target, recent, statusesFor) {
    const { proof, publication, list } = input
    const identity = await discoverService(input, target, recent, statusesFor)
    const liveDeployment = await liveSuccessor(input, target, identity)
    const liveCommit = liveDeployment.commit
    const { status } = resolveStatus(proof, target, await statusesFor(liveCommit))
    if (status.state !== 'success') throw new PendingDeployment(`${target.label} 等待 Railway 上線版本的成功狀態。`)
    if (status.creator?.login !== identity.creator || !statusIdentity({ identity }, status)
      || (target.url && !statusIdentity({ url: target.url }, status))
      || parseHttpsUrl(status.target_url)?.searchParams.get('id') !== liveDeployment.id) {
      throw new InvalidDeployment(`${target.label} 的 Railway 上線版本與 GitHub 部署狀態不符。`)
    }
    const deployment = deploymentFor(await list(`deployments?sha=${liveCommit}`), liveCommit, identity)
    if (!deployment) throw new PendingDeployment(`${target.label} 等待 Railway 上線版本的正式部署紀錄。`)
    if (!Number.isSafeInteger(deployment.id) || !Number.isSafeInteger(status.id)) throw incompleteEvidence()
    const receipt = newest(await list(`deployments/${deployment.id}/statuses`))
    if (['failure', 'error'].includes(receipt?.state)) throw new InvalidDeployment(`${target.label} 的 Railway 上線版本部署失敗。`)
    if (receipt?.state !== 'success' || receipt.creator?.login !== identity.creator) {
      throw new PendingDeployment(`${target.label} 等待 Railway 確認正式部署成功。`)
    }
    if (!Number.isSafeInteger(receipt.id)) throw incompleteEvidence()
    return { ...publication, provider: target.provider, label: target.label, identity, status: 'success',
      commit: proof.commit, liveCommit, liveDeployment, deploymentId: deployment.id,
      deploymentStatusId: receipt.id, statusId: status.id, ...(target.url ? { url: target.url } : {}) }
  }

  async function verifyTargets(input) {
    const { proof, targets, list, publication } = input
    if (!targets.length) return []
    if (proof.targetBranch && proof.targetBranch !== proof.defaultBranch) {
      throw new InvalidDeployment(`${targets[0].label} 缺少可核對的目標分支 preview 設定與部署證據。`)
    }

    const statuses = await list(`commits/${proof.commit}/statuses`)
    const deployments = await list(`deployments?sha=${proof.commit}`)
    // Never bypass a partial, failed or conflicting Railway receipt on the publication.
    const missing = !statuses.some(item => providerStatusIdentity(item) || item.creator?.login === 'railway-app[bot]')
      && !deployments.some(item => item.creator?.login === 'railway-app[bot]')
    const recent = missing ? await list('deployments') : []
    const byCommit = new Map()
    const statusesFor = sha => {
      if (!byCommit.has(sha)) byCommit.set(sha, list(`commits/${sha}/statuses`))
      return byCommit.get(sha)
    }
    const evidence = []
    for (const target of targets) {
      if (missing) {
        evidence.push(await verifyMissingPublication(input, target, recent, statusesFor))
        continue
      }
      const { identity, status } = resolveStatus(proof, target, statuses)
      const deployment = deploymentFor(deployments, proof.commit, identity)
      if (!deployment) {
        if (status.state === 'pending') throw new PendingDeployment(`${target.label} 尚未建立此版本的部署紀錄，等待部署完成（${proof.canonicalRepo}）。`)
        throw new InvalidDeployment(`${target.label} 缺少相同 SHA、provider 與 production environment 的部署（${proof.canonicalRepo}）。`)
      }
      const history = await list(`deployments/${deployment.id}/statuses`)
      const receipt = newest(history)
      if (!receipt) throw new PendingDeployment(`${target.label} 尚未提供部署狀態（${proof.canonicalRepo}）。`)
      const base = { ...publication, provider: target.provider, label: target.label, identity, deploymentId: deployment.id,
        deploymentStatusId: receipt.id, statusId: status.id, commit: proof.commit }
      if (receipt.state === 'inactive') {
        // GitHub auto_inactive records supersession. Prove a historical success
        // and check the current Railway service before accepting it.
        const historical = newest(history.filter(item => item.state !== 'inactive'))
        if (status.state !== 'success' || historical?.state !== 'success') {
          throw new InvalidDeployment(`${target.label} 的停用部署缺少先前成功的完整證據（${proof.canonicalRepo}）。`)
        }
        const liveDeployment = await liveSuccessor(input, target, identity, status)
        evidence.push({ ...base, status: 'success', liveCommit: liveDeployment.commit, historicalSuccessStatusId: historical.id,
          liveDeployment, ...(target.url ? { url: target.url } : {}) })
        continue
      }
      if (['failure', 'error'].includes(receipt.state)) throw new InvalidDeployment(`${target.label} 的最新部署失敗或已停用（${proof.canonicalRepo}）。`)
      const success = status.state === 'success' && receipt.state === 'success'
      evidence.push({ ...base, status: success ? 'success' : 'pending', ...(success ? { liveCommit: proof.commit } : {}),
        ...(target.url ? { url: target.url } : {}) })
    }
    return evidence
  }

  async function bindTarget({ target, statuses }) {
    const matching = statuses.flatMap((items, index) => items.some(status => statusIdentity(target, status)) ? [index] : [])
    if (matching.length > 1) throw new InvalidDeployment(`無法將 ${target.label} 唯一對應到一個宣告的 PR。`)
    if (!matching.length) {
      if (providerStatusPending(statuses.flat())) throw new PendingDeployment(`${target.label} 的 ${target.provider} 部署尚未完成，等待部署狀態。`)
      throw new InvalidDeployment(`無法將 ${target.provider} 目標 ${target.label} 對應到任何宣告 PR 的部署狀態；請確認目標屬於哪一個 repository。`)
    }
    return matching[0]
  }

  return { verifyTargets, bindTarget }
}

function activate(context) {
  context.deployments.registerVerifier('railway', createVerifier(context.deployments.helpers))
}

module.exports = { activate }
