'use strict'

const { createHash } = require('node:crypto')

const shaPattern = /^[a-f0-9]{40}$/i
const servicePattern = /^(?:srv|crn)-[a-z0-9]+$/
const READ_LIMIT_MS = 30_000
const inProgress = ['created', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress']
const supersededStates = ['deactivated', 'canceled']
const failedStates = ['build_failed', 'update_failed', 'pre_deploy_failed']

function createVerifier({ InvalidDeployment, PendingDeployment, DeploymentTransportError, canonicalGithubRepo, parseHttpsUrl }) {
  function renderServiceId(target) {
    const candidateIds = [...new Set([
      target.identity?.service, target.identity?.project,
      ...(target.label.match(/\b(?:srv|crn)-[a-z0-9]+\b/g) ?? []),
      ...(target.url?.match(/\b(?:srv|crn)-[a-z0-9]+\b/g) ?? [])
    ].filter(id => typeof id === 'string' && servicePattern.test(id)))]
    if (candidateIds.length !== 1) throw new InvalidDeployment(`${target.label} 缺少唯一 Render service ID，不能用 preview 網址推測 production 服務。`)
    return candidateIds[0]
  }

  function renderReader({ options, signal, scope, countRequest, fetch }) {
    return async (path) => {
      const key = options.env?.RENDER_API_KEY ?? process.env.RENDER_API_KEY
      if (!key) throw new InvalidDeployment('Render 部署驗證缺少唯讀 API 金鑰（RENDER_API_KEY）；請在專案環境設定後重試部署驗證。')
      countRequest?.()
      if (scope) await options.reserveRemote?.('http', scope)
      // Cancelling a compressed body can leave the read pending forever when the
      // host's event loop stalls. Ask for plain JSON and allow for the stall.
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(READ_LIMIT_MS)])
      requestSignal.throwIfAborted()
      const response = await (fetch ?? globalThis.fetch)(`https://api.render.com/v1/${path}`, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Accept-Encoding': 'identity' }, signal: requestSignal
      })
      if (response.status === 429) {
        const retry = Number(response.headers.get('retry-after'))
        throw new DeploymentTransportError('Render 部署證據查詢被限流。', true, retry > 0 ? retry * 1000 : undefined)
      }
      if (response.status === 401 || response.status === 403) throw new InvalidDeployment('Render 部署證據缺少存取權限，請修復後重試。')
      if (!response.ok) throw new DeploymentTransportError(`Render 部署證據查詢失敗（HTTP ${response.status}）。`)
      return response.json()
    }
  }

  /** deploymentTargets describe production services, including at Review handoff. */
  function assertProductionService(target, service, serviceId, { canonicalRepo, defaultBranch }) {
    if (service.branch !== defaultBranch) throw new InvalidDeployment(`${target.label} 的 Render service 部署 ${service.branch} 分支，不是預設分支 ${defaultBranch}（${canonicalRepo}）。`)
    if (service.id !== serviceId) throw new InvalidDeployment(`${target.label} 的 Render service ID 與發布目標不符（${canonicalRepo}）。`)
    const actualRepo = canonicalGithubRepo(String(service.repo ?? ''))
    if (actualRepo !== canonicalRepo) throw new InvalidDeployment(`${target.label} 部署自 ${actualRepo ?? '無法確認的儲存庫'}，但審查只宣告了 ${canonicalRepo} 的 PR；請在 companionPullRequests 宣告該儲存庫的 PR（既有等待用部署補登），不能略過此目標。`)
    if (service.serviceDetails?.parentServer || service.suspended === 'suspended') throw new InvalidDeployment(`${target.label} 的 Render 服務已停用或不是主要服務（${canonicalRepo}）。`)
    const serviceUrl = parseHttpsUrl(service.serviceDetails?.url)
    const targetUrl = parseHttpsUrl(target.url)
    if (targetUrl && targetUrl.hostname !== 'dashboard.render.com' && serviceUrl?.origin !== targetUrl.origin) throw new InvalidDeployment(`${target.label} 的宣告網址與 Render service 不符（${canonicalRepo}）。`)
    return serviceUrl
  }

  async function reviewTarget({ target, signal, options, resolveRepository, fetch }) {
    const serviceId = renderServiceId(target)
    const read = renderReader({ options, signal, fetch })
    const service = await read(`services/${serviceId}`)
    const serviceRepo = canonicalGithubRepo(String(service?.repo ?? ''))
    const repository = serviceRepo && await resolveRepository(serviceRepo)
    if (!repository) throw new InvalidDeployment(`${target.label} 部署自 ${serviceRepo ?? '無法確認的 repository'}，但這次 Review 沒有宣告這個 repository 的 PR；跨 repository 的修正要把另一個 PR 寫進 companionPullRequests，否則移除這個目標。`)
    assertProductionService(target, service, serviceId, repository)
  }

  async function bindTarget({ target, proofs, options, signal, countRequest }) {
    const read = renderReader({ options, signal, countRequest, scope: proofs[0].canonicalRepo })
    const service = await read(`services/${renderServiceId(target)}`)
    const repo = canonicalGithubRepo(String(service.repo ?? ''))
    const index = proofs.findIndex(proof => proof.canonicalRepo === repo)
    if (index < 0) throw new InvalidDeployment(`${target.label} 部署自 ${repo ?? '無法確認的 repository'}，但 Review 沒有宣告這個 repository 的 PR；請在 companionPullRequests 宣告它，不能略過這個目標。`)
    return index
  }

  async function verifyTargets({ proof, targets, options, signal, publication, run, countRequest, cache }) {
    if (proof.targetBranch && proof.targetBranch !== proof.defaultBranch) {
      throw new InvalidDeployment(`${targets[0].label} 缺少可核對的目標分支 preview 設定與部署證據。`)
    }
    const read = renderReader({ options, signal, countRequest, scope: proof.canonicalRepo })
    const evidence = []
    let committedAt

    async function newerDeployContains(createdAt, originalCreatedAt, candidateCommit) {
      if (!(Date.parse(createdAt) > Date.parse(originalCreatedAt)) || !shaPattern.test(candidateCommit ?? '')) return false
      try {
        await run(proof.repo, 'git', ['merge-base', '--is-ancestor', proof.commit, candidateCommit.toLowerCase()])
        return true
      } catch (error) {
        if (error.code === 1) return false
        if (error.code === 128) throw new PendingDeployment('較新的部署版本尚未同步到本機，下一輪再確認。')
        throw error
      }
    }

    async function historySettled(items) {
      const deploys = items.map(item => item.deploy)
      if (deploys.some((deploy, i) => i > 0 && !(Date.parse(deploys[i - 1].createdAt) >= Date.parse(deploy.createdAt)))) return false
      const live = deploys.some(deploy => deploy.status === 'live')
      const pinned = deploys.find(deploy => deploy.commit?.id === proof.commit)
      if (pinned) return live || !supersededStates.includes(pinned.status)
      if (!live || !deploys.length) return false
      // Deploys follow the push. The hour absorbs clock skew.
      committedAt ??= Number(await run(proof.repo, 'git', ['show', '-s', '--format=%ct', proof.commit])) * 1000
      return Number.isFinite(committedAt) && Date.parse(deploys.at(-1).createdAt) < committedAt - 3_600_000
    }

    async function history(path) {
      // Reread the first page on every attempt. Keep only cursors from this head.
      const first = await read(`${path}?limit=100`)
      if (!Array.isArray(first)) throw new InvalidDeployment('Render 部署證據回應格式錯誤。')
      const head = createHash('sha256').update(JSON.stringify(first)).digest('hex')
      let page = cache.read(path)
      if (!page || page.head !== head) {
        page = { items: first, nextPage: 2, complete: first.length < 100, head }
        cache.write(path, page)
      }
      // Busy services keep years of history. Stop with enough evidence to resolve the pinned SHA.
      while (!page.complete && !await historySettled(page.items)) {
        const next = page.items.at(-1)?.cursor
        if (!next) throw new InvalidDeployment('Render 部署列表分頁缺少 cursor，無法確認完整證據；請稍後重試部署驗證。')
        const items = await read(`${path}?limit=100&cursor=${encodeURIComponent(next)}`)
        if (!Array.isArray(items)) throw new InvalidDeployment('Render 部署證據回應格式錯誤。')
        page = { items: [...page.items, ...items], nextPage: page.nextPage + 1, complete: items.length < 100, head }
        cache.write(path, page)
      }
      return page.items
    }

    async function liveDeployContaining(target, path, items, originalCreatedAt) {
      const unconfirmed = () => new PendingDeployment(`${target.label} 的此版本已被較新的 Render 部署取代，等待確認目前上線版本（${proof.canonicalRepo}）。`)
      const listed = items.map(item => item.deploy).filter(deploy => deploy.status === 'live').sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
      if (!listed) throw unconfirmed()
      // Cached deploys supply IDs. A fresh read verifies what is serving traffic.
      const fresh = await read(`${path}/${encodeURIComponent(listed.id)}`)
      if (fresh.id !== listed.id || fresh.status !== 'live' || typeof fresh.commit?.id !== 'string' || !shaPattern.test(fresh.commit.id)) throw unconfirmed()
      const liveCommit = fresh.commit.id.toLowerCase()
      // Use the objects already fetched to prove publication this attempt.
      try { await run(proof.repo, 'git', ['merge-base', '--is-ancestor', proof.commit, liveCommit]) }
      catch (error) {
        if (error.code === 1 && originalCreatedAt) {
          for (const { deploy } of items) {
            if (!inProgress.includes(deploy.status) || !(Date.parse(deploy.createdAt) > Date.parse(originalCreatedAt))) continue
            const candidate = await read(`${path}/${encodeURIComponent(deploy.id)}`)
            if (candidate.id === deploy.id && (inProgress.includes(candidate.status) || candidate.status === 'live')
              && await newerDeployContains(candidate.createdAt, originalCreatedAt, candidate.commit?.id)) throw unconfirmed()
          }
        }
        if (error.code === 1) throw new InvalidDeployment(`${target.label} 目前上線的 Render 版本不包含此合併版本（可能已回滾或部署其他版本）；請確認後重試部署驗證（${proof.canonicalRepo}）。`)
        if (error.code === 128) throw new PendingDeployment(`${target.label} 目前上線的 Render 版本尚未同步到本機，下一輪再確認（${proof.canonicalRepo}）。`)
        throw error
      }
      return { id: listed.id, commit: liveCommit }
    }

    for (const target of targets) {
      const serviceId = renderServiceId(target)
      const service = await read(`services/${serviceId}`)
      const serviceUrl = assertProductionService(target, service, serviceId, proof)
      const path = `services/${serviceId}/deploys`
      const items = await history(path)
      const exact = items.map(item => item.deploy).filter(deploy => deploy.commit?.id === proof.commit)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
      const identity = { context: `render:${serviceId}`, environment: proof.defaultBranch, creator: 'render-api', project: serviceId, service: serviceId,
        ...(service.environmentId ? { environmentId: service.environmentId } : {}) }
      const baseEvidence = { ...publication, provider: 'render', label: target.label, identity, statusId: service.id, commit: proof.commit,
        ...(serviceUrl ? { url: serviceUrl.toString() } : {}) }
      const superseded = (deploymentId, live) => evidence.push({ ...baseEvidence, status: 'success', deploymentId,
        deploymentStatusId: live.id, liveCommit: live.commit, liveDeployment: live })

      if (!exact) {
        // A live build predating the merge is normal before the exact build starts.
        let live
        try { live = await liveDeployContaining(target, path, items) }
        catch (error) {
          if (error instanceof PendingDeployment || error instanceof InvalidDeployment) throw new PendingDeployment(`${target.label} 尚無此合併 SHA 的 Render 部署（${proof.canonicalRepo}）。`)
          throw error
        }
        superseded(live.id, live)
        continue
      }
      const latest = await read(`${path}/${encodeURIComponent(exact.id)}`)
      if (latest.id !== exact.id || latest.commit?.id !== proof.commit) throw new InvalidDeployment(`${target.label} 的 Render deploy ID 或 SHA 與固定證據不符（${proof.canonicalRepo}）。`)
      if (failedStates.includes(latest.status)) throw new InvalidDeployment(`${target.label} 的最新 Render 部署失敗（${proof.canonicalRepo}）。`)
      if (supersededStates.includes(latest.status)) {
        superseded(latest.id, await liveDeployContaining(target, path, items, exact.createdAt))
        continue
      }
      const live = latest.status === 'live'
      evidence.push({ ...baseEvidence, status: live ? 'success' : 'pending', deploymentId: latest.id, deploymentStatusId: latest.id,
        ...(live ? { liveCommit: proof.commit } : {}) })
    }
    return evidence
  }

  return { verifyTargets, bindTarget, bindingUsesCommitStatuses: false, reviewTarget }
}

function activate(context) {
  context.deployments.registerVerifier('render', createVerifier(context.deployments.helpers))
}

module.exports = { activate }
