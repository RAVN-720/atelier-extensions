'use strict'

const apiVersion = 1
const { version } = require('./package.json')

function createVerifier(helpers) {
  const { InvalidDeployment, PendingDeployment, DeploymentTransportError, canonicalGithubRepo, parseHttpsUrl, minimatch } = helpers

  const missingDeployment = Symbol('missingDeployment')

  function vercelReader(options, signal, count, scope) {
    return async (path, missing) => {
      const key = options.env?.VERCEL_TOKEN ?? process.env.VERCEL_TOKEN
      if (!key) throw new InvalidDeployment('Vercel 部署驗證缺少唯讀 API 金鑰（VERCEL_TOKEN）；請在專案環境設定後重試部署驗證。')
      count()
      await options.reserveRemote?.('http', scope)
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      requestSignal.throwIfAborted()
      let response
      try { response = await fetch(`https://api.vercel.com/${path}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, redirect: 'error', signal: requestSignal }) }
      catch { requestSignal.throwIfAborted(); throw new DeploymentTransportError('Vercel 部署證據查詢暫時失敗。') }
      if (response.status === 429) {
        const retry = Number(response.headers.get('retry-after'))
        throw new DeploymentTransportError('Vercel 部署證據查詢被限流。', true, retry > 0 ? retry * 1000 : undefined)
      }
      if (response.status === 401 || response.status === 403) throw new InvalidDeployment('Vercel 部署證據缺少存取權限，請修復後重試。')
      if (response.status === 404 || response.status === 410) {
        if (missing === missingDeployment) return missingDeployment
        throw new InvalidDeployment(missing)
      }
      if (!response.ok) throw new DeploymentTransportError(`Vercel 部署證據查詢失敗（HTTP ${response.status}）。`)
      try { return await response.json() } catch { throw new InvalidDeployment('Vercel 部署證據回應格式錯誤。') }
    }
  }

  function previewProjectRepository(project) {
    return project.link?.type === 'github' ? canonicalGithubRepo(`https://github.com/${project.link.org}/${project.link.repo}`) : null
  }
  /** A declared production hostname is only a project selector, never preview success evidence. */
  async function resolvePreviewProject(target, repositories, options, read, teamSlugs = []) {
    let project
    const scope = new URLSearchParams()
    const team = options.env?.VERCEL_TEAM_ID ?? process.env.VERCEL_TEAM_ID
    if (team) scope.set('teamId', team)
    else if (new Set(teamSlugs).size === 1) scope.set('slug', teamSlugs[0])
    else if (teamSlugs.length && !target.identity) throw new InvalidDeployment('Vercel 部署屬於多個團隊，請宣告目標專案身分或團隊範圍。')
    if (target.identity) {
      const parts = target.identity.project.split('/')
      if (parts.length !== 2 || parts.some(part => !part)) throw new InvalidDeployment('Vercel 目標缺少團隊與專案身分。')
      scope.delete('teamId')
      scope.set('slug', parts[0])
      project = await read(`v9/projects/${encodeURIComponent(parts[1])}?${scope}`, 'Vercel 找不到宣告的專案，不能推定 preview 未啟用。')
      if (project.name !== parts[1]) throw new InvalidDeployment('Vercel 專案與宣告身分不符。')
    } else if (target.url) {
      const host = parseHttpsUrl(target.url)?.hostname
      if (!host) throw new InvalidDeployment('Vercel 目標網址無法核對。')
      const alias = await read(`v4/aliases/${encodeURIComponent(host)}?${scope}`, 'Vercel 找不到宣告的網域，不能推定 preview 未啟用。')
      if (alias.alias !== host || typeof alias.projectId !== 'string' || !alias.projectId || alias.deletedAt || alias.redirect || alias.microfrontends) throw new InvalidDeployment('Vercel 網域缺少唯一專案身分。')
      project = await read(`v9/projects/${encodeURIComponent(alias.projectId)}?${scope}`, 'Vercel 找不到網域所屬專案。')
      if (project.id !== alias.projectId) throw new InvalidDeployment('Vercel 網域與專案身分不符。')
    } else {
      const matches = []
      const cursors = new Set()
      do {
        const result = await read(`v9/projects?limit=100&${scope}`, 'Vercel 無法讀取專案清單。')
        if (!Array.isArray(result.projects)) throw new InvalidDeployment('Vercel 專案清單格式錯誤。')
        matches.push(...result.projects.filter(item => repositories.includes(previewProjectRepository(item) ?? '')))
        const next = result.pagination?.next
        if (next == null) break
        if (cursors.has(String(next))) throw new InvalidDeployment('Vercel 專案分頁未前進。')
        cursors.add(String(next))
        scope.set('from', String(next))
      } while (true)
      if (matches.length !== 1) throw new InvalidDeployment('無法唯一核對 Vercel 專案，請宣告目標網域或專案身分；不能推定 preview 未啟用。')
      project = matches[0]
    }
    if (!project.id || !project.name || !project.accountId || !repositories.includes(previewProjectRepository(project) ?? '')) throw new InvalidDeployment('Vercel 專案的 GitHub 儲存庫與宣告的 PR 不符。')
    return project
  }

  function deploymentDisabled(setting, branch) {
    if (setting === false) return true
    if (!setting || typeof setting !== 'object' || Array.isArray(setting)) return false
    const entries = Object.entries(setting)
    if (entries.some(([, value]) => typeof value !== 'boolean')) return false
    const matched = entries.filter(([pattern]) => minimatch(branch, pattern))
    // Vercel deploys if ANY matching rule enables the branch; no match defaults to enabled.
    return matched.length > 0 && matched.every(([, enabled]) => enabled === false)
  }
  function validateSkippedEvidence(item) {
    const disabled = item.previewDisabled
    return item.provider === 'vercel' && item.status === 'skipped' && !!disabled
      && disabled.source === 'vercel.json' && disabled.commit === item.commit && disabled.branch === item.targetBranch
      && typeof disabled.branch === 'string' && !!disabled.branch && disabled.branch !== item.defaultBranch
      && typeof item.defaultBranch === 'string' && !!item.defaultBranch
      && !!disabled.projectId && item.identity?.project === disabled.projectId && item.identity.environment === 'Preview'
      && typeof disabled.path === 'string' && /(^|\/)vercel\.json$/.test(disabled.path)
      && deploymentDisabled(disabled.setting, disabled.branch) && !item.url && !item.liveCommit
  }
  async function verifyVercelPreview(proof, target, project, read, run) {
    const branch = proof.targetBranch
    const scope = new URLSearchParams({ teamId: project.accountId, projectId: project.id, branch, sha: proof.commit, target: 'preview', limit: '100' })
    const deployments = []
    const cursors = new Set()
    do {
      const page = await read(`v7/deployments?${scope}`, 'Vercel 無法查詢 preview 部署。')
      if (!Array.isArray(page.deployments)) throw new InvalidDeployment('Vercel 部署清單格式錯誤。')
      deployments.push(...page.deployments)
      if (page.pagination?.next == null) break
      const next = String(page.pagination.next)
      if (cursors.has(next)) throw new InvalidDeployment('Vercel 部署分頁未前進。')
      cursors.add(next)
      scope.set('until', next)
    } while (true)
    const matches = deployments.filter(item => item.meta?.githubCommitSha === proof.commit && item.meta?.githubCommitRef === branch)
    if (matches.some(item => typeof item.created !== 'number' || typeof item.uid !== 'string')) throw new InvalidDeployment('Vercel preview 部署缺少版本時間或身分。')
    matches.sort((a, b) => b.created - a.created || b.uid.localeCompare(a.uid))
    const base = { provider: target.provider, label: target.label, repository: proof.canonicalRepo, pullRequestUrl: proof.pullRequestUrl,
      reviewedCommit: proof.reviewedCommit, commit: proof.commit, targetBranch: branch, defaultBranch: proof.defaultBranch,
      identity: { context: 'Vercel', environment: 'Preview', creator: 'vercel[bot]', project: project.id } }
    if (matches.length) {
      const id = matches[0].uid
      const deployment = await read(`v13/deployments/${encodeURIComponent(id)}?teamId=${encodeURIComponent(project.accountId)}&withGitRepoInfo=true`, 'Vercel 找不到此 preview 部署，不能推定未啟用。')
      const source = deployment.gitSource
      const sourceRepo = source?.org && source?.repo ? canonicalGithubRepo(`https://github.com/${source.org}/${source.repo}`) : null
      const repositoryMatches = sourceRepo ? sourceRepo === proof.canonicalRepo : project.link.repoId != null && String(source?.repoId) === String(project.link.repoId)
      if (deployment.id !== id || deployment.projectId !== project.id || deployment.team?.id !== project.accountId
        || source?.type !== 'github' || source.sha !== proof.commit || source.ref !== branch || !repositoryMatches
        || ![null, 'preview'].includes(deployment.target)) throw new InvalidDeployment('Vercel preview 的儲存庫、專案、目標分支或合併版本不符。')
      if (['ERROR', 'CANCELED'].includes(deployment.readyState) || deployment.deletedAt || deployment.aliasError) throw new InvalidDeployment(`${target.label} 的目標分支 preview 部署失敗或已移除。`)
      const ready = deployment.readyState === 'READY'
      const url = typeof deployment.url === 'string' ? parseHttpsUrl(`https://${deployment.url}`) : null
      if (ready && (!url || !url.hostname.endsWith('.vercel.app') || url.pathname !== '/' || url.search || url.hash || url.port)) throw new InvalidDeployment('Vercel preview 缺少有效部署網址。')
      return { ...base, status: ready ? 'success' : 'pending', deploymentId: id, deploymentStatusId: id, statusId: id,
        ...(ready ? { liveCommit: proof.commit, url: url.href } : {}) }
    }
    const root = project.rootDirectory ?? ''
    if (typeof root !== 'string' || root.startsWith('/') || root.split('/').includes('..')) throw new InvalidDeployment('Vercel 專案根目錄無法核對。')
    const prefix = root && root !== '.' ? `${root.replace(/\/$/, '')}/` : ''
    const configPath = `${prefix}vercel.json`
    const dynamicPaths = ['vercel.ts', 'vercel.toml'].map(name => `${prefix}${name}`)
    const files = (await run(proof.repo, 'git', ['ls-tree', '-r', '--name-only', proof.commit, '--', configPath, ...dynamicPaths])).split('\n')
    if (files.includes(configPath) && !dynamicPaths.some(path => files.includes(path))) {
      let config
      try { config = JSON.parse(await run(proof.repo, 'git', ['show', `${proof.commit}:${configPath}`])) }
      catch (error) { if (error instanceof SyntaxError) throw new InvalidDeployment('合併版本的 Vercel 設定格式錯誤。'); throw error }
      if (deploymentDisabled(config?.git?.deploymentEnabled, branch)) {
        return { ...base, status: 'skipped', deploymentId: '', deploymentStatusId: '', statusId: '',
          previewDisabled: { source: 'vercel.json', path: configPath, branch, commit: proof.commit, projectId: project.id, setting: config.git.deploymentEnabled } }
      }
    }
    throw new PendingDeployment(`${target.label} 尚無目標分支與合併版本的 preview 部署，且未確認停用；繼續等待。`)
  }

  function newest(items) {
    return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0]
  }

  function providerStatusIdentity(status) {
    const url = parseHttpsUrl(status.target_url)
    if (url?.hostname !== 'vercel.com') return null
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length !== 3) return null
    return { context: status.context, environment: 'Production', creator: 'vercel[bot]', project: `${parts[0]}/${parts[1]}` }
  }

  // Only the newest status for an identity represents its current state.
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

  function isVercelContext(context) {
    return /^Vercel(?: – .+)?$/.test(context)
  }

  function vercelCandidates(statuses) {
    return statuses.map(status => ({ status, identity: providerStatusIdentity(status) }))
      .filter(item => item.identity !== null && isVercelContext(item.status.context))
  }

  // A pinned context selects the target, but Vercel can rename it between attempts.
  function latestProjectStatus(proof, target, identity, statuses) {
    const candidates = []
    const unknown = []
    for (const status of statuses) {
      if (status.context !== identity.context && !isVercelContext(status.context)) continue
      const owner = providerStatusIdentity(status)
      if (owner && owner.project !== identity.project) continue
      if (!Number.isSafeInteger(status.id) || status.id <= 0 || typeof status.created_at !== 'string' || !Number.isFinite(Date.parse(status.created_at))) {
        throw new InvalidDeployment(`${target.label} 無法確認 Vercel 部署狀態的先後順序。`)
      }
      if (owner) candidates.push(status)
      else unknown.push(status)
    }
    const status = newest(candidates)
    if (unknown.some(item => newest([item, status]) === item) || candidates.some(item => item !== status && item.id === status.id)) {
      throw new InvalidDeployment(`${target.label} 無法確認 Vercel 最新部署狀態的身分（${proof.canonicalRepo}）。`)
    }
    if (status.state === 'inactive') throw new InvalidDeployment(`${target.label} 的最新部署已停用（${proof.canonicalRepo}）。`)
    if (status.context !== identity.context) {
      if (status.state === 'pending') throw new PendingDeployment(`${target.label} 的 Vercel 最新部署仍在進行。`)
      throw new InvalidDeployment(`${target.label} 的 Vercel 最新部署狀態與指定身分不符。`)
    }
    return status
  }

  function isProjectHostname(url, project) {
    const site = parseHttpsUrl(url)
    return !!project && site?.hostname === `${project}.vercel.app` && !site.port
  }

  function statusIdentity(target, status) {
    const identity = providerStatusIdentity(status)
    if (!identity) return null
    if (target.identity) return Object.entries(target.identity).every(([key, value]) => identity[key] === value) ? identity : null
    return status.context === 'Vercel' && isProjectHostname(target.url, identity.project.split('/')[1]) ? identity : null
  }

  function statusDeploymentId(status) {
    const id = parseHttpsUrl(status.target_url).pathname.split('/').filter(Boolean)[2]
    return id.startsWith('dpl_') ? id : `dpl_${id}`
  }

  async function readDomainAlias(site, team, target, read) {
    // A fresh alias lookup binds the exact hostname to an immutable deployment ID.
    const alias = await read(`v4/aliases/${encodeURIComponent(site.hostname)}?slug=${encodeURIComponent(team)}`,
      'Vercel 找不到宣告網域的 alias（已刪除或金鑰無權讀取）；請確認後重試。')
    if (!alias || alias.alias !== site.hostname || typeof alias.uid !== 'string' || !alias.uid.trim()
      || typeof alias.deploymentId !== 'string' || !/^dpl_[a-zA-Z0-9]+$/.test(alias.deploymentId)
      || typeof alias.projectId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(alias.projectId)
      || (alias.deployment && alias.deployment.id !== alias.deploymentId)
      || alias.deletedAt || alias.redirect || alias.microfrontends) {
      throw new InvalidDeployment(`${target.label} 的 Vercel alias 缺少相符的網域與單一部署身分。`)
    }
    return { hostname: site.hostname, aliasId: alias.uid, projectId: alias.projectId, deploymentId: alias.deploymentId }
  }

  async function domainMatches(target, candidates, read) {
    const site = parseHttpsUrl(target.url)
    const teams = new Set(candidates.map(item => item.identity.project.split('/')[0]))
    if (!site || site.port || !candidates.length) return null
    if (teams.size !== 1) throw new InvalidDeployment(`${target.label} 的 Vercel 網域候選屬於不同團隊，無法唯一核對部署身分。`)
    const [team] = teams
    const domainAlias = await readDomainAlias(site, team, target, read)
    const exact = candidates.filter(item => statusDeploymentId(item.status) === domainAlias.deploymentId)
    if (exact.length) return { matches: exact, domainAlias }

    // Resolve siblings by the alias's immutable project ID, never by label or status order.
    if (!candidates.some(item => item.status.state === 'success') && providerStatusPending(candidates.map(item => item.status))) {
      throw new PendingDeployment(`${target.label} 的 Vercel 部署仍在進行，等待正式網域切換。`)
    }
    const project = await read(`v9/projects/${encodeURIComponent(domainAlias.projectId)}?slug=${encodeURIComponent(team)}`,
      'Vercel 找不到網域所屬專案。')
    const matches = candidates.filter(item => item.identity.project === `${team}/${project?.name}`)
    if (project?.id !== domainAlias.projectId || typeof project.name !== 'string' || !matches.length) {
      throw new InvalidDeployment(`${target.label} 的網域與 Vercel 專案目前的正式部署不符。`)
    }
    return { matches, domainAlias, successor: project }
  }

  function projectMatches(proof, target, statuses) {
    const matches = vercelCandidates(statuses)
    if (new Set(matches.map(item => JSON.stringify(item.identity))).size > 1) {
      throw new InvalidDeployment(`${target.label} 沒有宣告網址或身分，但此版本有多個 Vercel 專案的部署狀態；請在 Review 宣告它的正式網址（${proof.canonicalRepo}）。`)
    }
    return matches.length ? { matches } : null
  }

  async function assertProductionDeployment(proof, target, deployment, deploymentId, team, project, sha, readRepository) {
    if (deployment?.id !== deploymentId || deployment.name !== project || deployment.team?.slug !== team
      || deployment.gitSource?.type !== 'github' || deployment.gitSource?.sha !== sha || deployment.target !== 'production') {
      throw new InvalidDeployment(`${target.label} 的 Vercel deployment 的 project、team、SHA 或 production 身分與發布目標不符（${proof.canonicalRepo}）。`)
    }
    const source = deployment.gitSource
    if (source.org && source.repo) {
      const actualRepo = canonicalGithubRepo(`https://github.com/${source.org}/${source.repo}`)
      if (actualRepo !== proof.canonicalRepo) throw new InvalidDeployment(`${target.label} 的 Vercel deployment 部署自 ${actualRepo ?? '無法確認的儲存庫'}，與宣告的 ${proof.canonicalRepo} 不符。`)
    }
    if (source.repoId != null || !source.org || !source.repo) {
      const repository = source.repoId != null ? await readRepository() : null
      if (!repository || String(repository.id) !== String(source.repoId) || `github.com/${String(repository.full_name).toLowerCase()}` !== proof.canonicalRepo) throw new InvalidDeployment(`${target.label} 的 Vercel deployment 缺少相符的 GitHub repository 身分（實際 ${repository?.full_name ?? '無法確認的儲存庫'}，宣告 ${proof.canonicalRepo}）。`)
    }
    if (['ERROR', 'CANCELED'].includes(deployment.readyState) || deployment.deletedAt || deployment.aliasError) throw new InvalidDeployment(`${target.label} 的 Vercel 最新部署失敗、已刪除或 production alias 發布失敗（${proof.canonicalRepo}）。`)
  }

  function isPublished(deployment) {
    return deployment.readyState === 'READY' && deployment.aliasAssigned === true
      && (deployment.readySubstate == null || deployment.readySubstate === 'PROMOTED')
  }

  function belongsToProject(deployment, projectId) {
    return (deployment?.projectId ?? deployment?.project?.id) === projectId
      && (deployment.project?.id == null || deployment.project.id === projectId)
  }

  async function currentProductionContaining(proof, target, team, project, settings, read, run, readRepository, { original, blocked } = {}) {
    const unconfirmed = blocked ?? `${target.label} 無法確認 Vercel 專案目前的正式版本。`
    const currentId = settings?.targets?.production?.id
    if (settings?.name !== project || !settings.id || typeof currentId !== 'string' || !/^dpl_[a-zA-Z0-9]+$/.test(currentId)) throw new InvalidDeployment(unconfirmed)
    const teamId = settings.accountId
    if (typeof teamId !== 'string' || !teamId.trim() || (original && original.team?.id !== teamId)) throw new InvalidDeployment(unconfirmed)
    const deployment = await read(`v13/deployments/${encodeURIComponent(currentId)}?slug=${encodeURIComponent(team)}&withGitRepoInfo=true`, unconfirmed)
    const liveCommit = deployment?.gitSource?.sha
    if (typeof liveCommit !== 'string' || !/^[0-9a-f]{40}$/.test(liveCommit)
      || !belongsToProject(deployment, settings.id)
      || deployment.team?.id !== teamId
      || ((original || blocked) && liveCommit === proof.commit)) throw new InvalidDeployment(unconfirmed)
    if (original && Number.isFinite(original.createdAt) && Number.isFinite(deployment.createdAt) && deployment.createdAt <= original.createdAt) {
      throw new InvalidDeployment(`${target.label} 的網域指向較早的正式部署。`)
    }
    await assertProductionDeployment(proof, target, deployment, currentId, team, project, liveCommit, readRepository)
    if (blocked && !isPublished(deployment)) throw new InvalidDeployment(blocked)
    try {
      await run(proof.repo, 'git', ['merge-base', '--is-ancestor', proof.commit, liveCommit], proof.canonicalRepo)
      if (blocked) await run(proof.repo, 'git', ['merge-base', '--is-ancestor', liveCommit, `refs/remotes/origin/${proof.defaultBranch}`], proof.canonicalRepo)
    } catch (error) {
      if (error.code === 1) throw new InvalidDeployment(blocked ?? `${target.label} 目前正式環境的 Vercel 版本不包含此合併版本（可能已回滾或部署其他版本）；請確認後重試部署驗證（${proof.canonicalRepo}）。`)
      if (error.code === 128) throw new PendingDeployment(`${target.label} 目前正式環境的 Vercel 版本尚未同步到本機，下一輪再確認（${proof.canonicalRepo}）。`)
      throw error
    }
    return { deployment, liveCommit }
  }

  async function confirmDomainAlias(target, team, domainAlias, read) {
    // The domain can move while we read deployments and walk Git history.
    const confirmed = await readDomainAlias(parseHttpsUrl(target.url), team, target, read)
    if (confirmed.aliasId !== domainAlias.aliasId || confirmed.projectId !== domainAlias.projectId
      || confirmed.deploymentId !== domainAlias.deploymentId) {
      throw new PendingDeployment(`${target.label} 的網域在核對期間變更，下一輪重新確認。`)
    }
  }

  // A blocked build may have no readable deployment. Prove the live release independently.
  async function verifyAfterFailure(proof, target, status, identity, resolved, read, run, readRepository) {
    const [team, project] = identity.project.split('/')
    const blocked = `${target.label} 合併版本的部署被 Vercel 擋下，且尚無包含它的後續正式部署（${proof.canonicalRepo}，版本 ${proof.commit.slice(0, 8)}）。`
    const failedId = statusDeploymentId(status)
    if ((status.creator != null && status.creator.login !== 'vercel[bot]') || !/^dpl_[a-zA-Z0-9]+$/.test(failedId)) {
      throw new InvalidDeployment(blocked)
    }
    let { domainAlias } = resolved
    if (!domainAlias && target.url) domainAlias = await readDomainAlias(parseHttpsUrl(target.url), team, target, read)
    if (domainAlias?.deploymentId === failedId) throw new InvalidDeployment(blocked)
    const projectPath = `v9/projects/${encodeURIComponent(domainAlias?.projectId ?? project)}?slug=${encodeURIComponent(team)}`
    const settings = resolved.successor ?? await read(projectPath, blocked)
    const currentId = settings?.targets?.production?.id
    if (!currentId || currentId === failedId || (domainAlias && (settings.id !== domainAlias.projectId || currentId !== domainAlias.deploymentId))) {
      throw new InvalidDeployment(blocked)
    }
    const current = await currentProductionContaining(proof, target, team, project, settings, read, run, readRepository, { blocked })
    if (domainAlias) {
      await confirmDomainAlias(target, team, domainAlias, read)
    } else {
      // A saved target without a URL is bound to the project's production pointer.
      const confirmed = await read(projectPath, blocked)
      if (confirmed?.id !== settings.id || confirmed.accountId !== settings.accountId || confirmed.targets?.production?.id !== currentId) {
        throw new PendingDeployment(`${target.label} 的正式部署在核對期間變更，下一輪重新確認。`)
      }
    }
    return { ...current, domainAlias }
  }

  async function readProductionDeployment(proof, target, status, identity, { domainAlias, successor }, read, run, readRepository) {
    const [team, project] = identity.project.split('/')
    const deploymentId = statusDeploymentId(status)
    if (domainAlias && domainAlias.deploymentId !== deploymentId) {
      if (status.state === 'pending') throw new PendingDeployment(`${target.label} 的 Vercel 最新部署仍在進行，等待正式網域切換。`)
      // An alias matching an older status for this merge is not a successor.
      if (successor?.targets?.production?.id !== domainAlias.deploymentId || status.state !== 'success'
        || (status.creator != null && status.creator.login !== 'vercel[bot]') || !/^dpl_[a-zA-Z0-9]+$/.test(deploymentId)) {
        throw new InvalidDeployment(`${target.label} 的 Vercel 網域與最新部署狀態不一致。`)
      }
    }
    const missing = 'Vercel 找不到此狀態指向的 deployment（已刪除或金鑰無權讀取）；請確認後重試。'
    // Retention can remove an old deployment. Custom domains require both deployment records.
    const allowMissing = status.state === 'success' && !domainAlias
    const deployment = await read(`v13/deployments/${encodeURIComponent(deploymentId)}?slug=${encodeURIComponent(team)}&withGitRepoInfo=true`,
      allowMissing ? missingDeployment : missing)
    if (deployment === missingDeployment) {
      const settings = await read(`v9/projects/${encodeURIComponent(project)}?slug=${encodeURIComponent(team)}`, missing)
      return currentProductionContaining(proof, target, team, project, settings, read, run, readRepository)
    }
    if (domainAlias && !belongsToProject(deployment, domainAlias.projectId)) throw new InvalidDeployment(`${target.label} 的 Vercel alias 與 deployment project 不一致。`)
    await assertProductionDeployment(proof, target, deployment, deploymentId, team, project, proof.commit, readRepository)
    if (successor) {
      if (!isPublished(deployment)) throw new InvalidDeployment(`${target.label} 的原部署缺少正式發布證明。`)
      const current = await currentProductionContaining(proof, target, team, project, successor, read, run, readRepository, { original: deployment })
      await confirmDomainAlias(target, team, domainAlias, read)
      return current
    }
    return { deployment, liveCommit: proof.commit }
  }

  async function verifyTargets({ proof, targets, options, signal, publication, run, api, list, countRequest }) {
    const evidence = []
    const read = vercelReader(options, signal, countRequest, proof.canonicalRepo)
    if (proof.targetBranch && proof.targetBranch !== proof.defaultBranch) {
      const statuses = await list(`commits/${proof.commit}/statuses`)
      const teamSlugs = vercelCandidates(statuses).map(item => item.identity.project.split('/')[0])
      for (const target of targets) {
        const project = await resolvePreviewProject(target, [proof.canonicalRepo], options, read, teamSlugs)
        evidence.push(await verifyVercelPreview(proof, target, project, read, run))
      }
      return evidence
    }

    if (targets.filter(target => !target.identity && !target.url).length > 1) {
      throw new InvalidDeployment(`多個 Vercel 目標沒有宣告網址或身分，無法分辨各自的部署；請在 Review 宣告它們的正式網址（${proof.canonicalRepo}）。`)
    }
    const statuses = await list(`commits/${proof.commit}/statuses`)
    // Both deployment records may supply only repoId. Resolve it once per probe.
    let repository
    const readRepository = () => repository ??= api('')
    for (const target of targets) {
      const direct = statuses.map(status => ({ status, identity: statusIdentity(target, status) })).filter(item => item.identity !== null)
      let resolved = { matches: direct }
      const project = direct[0]?.identity.project.split('/')[1]
      if (target.url && !isProjectHostname(target.url, project)) {
        const candidates = target.identity ? direct : vercelCandidates(statuses)
        resolved = await domainMatches(target, candidates, read) ?? { matches: [] }
      } else if (!target.url && !target.identity) {
        resolved = projectMatches(proof, target, statuses) ?? { matches: [] }
      }
      const { matches } = resolved
      const identities = new Set(matches.map(item => JSON.stringify(item.identity)))
      if (identities.size > 1) throw new InvalidDeployment(`無法將 ${target.provider} 目標 ${target.label} 唯一對應至 repository 的部署身分（${proof.canonicalRepo}）。`)
      if (!identities.size) {
        if (providerStatusPending(statuses)) throw new PendingDeployment(`${target.label} 的 ${target.provider} 部署尚未完成，等待部署狀態（${proof.canonicalRepo}）。`)
        throw new InvalidDeployment(`無法將 ${target.provider} 目標 ${target.label} 對應至此版本的部署狀態；請確認 Review 宣告的目標網址或身分（${proof.canonicalRepo}）。`)
      }
      const { identity } = matches[0]
      const status = latestProjectStatus(proof, target, identity, statuses)
      const failed = ['failure', 'error', 'blocked', 'canceled', 'cancelled'].includes(status.state)
      const verify = failed ? verifyAfterFailure : readProductionDeployment
      const { deployment, liveCommit, domainAlias = resolved.domainAlias } = await verify(proof, target, status, identity, resolved, read, run, readRepository)
      const published = (failed || status.state === 'success') && isPublished(deployment)
      evidence.push({
        ...publication, provider: target.provider, label: target.label, status: published ? 'success' : 'pending',
        identity, ...(domainAlias ? { domainAlias } : {}), deploymentId: deployment.id, deploymentStatusId: deployment.id, statusId: status.id,
        ...(deployment.id !== statusDeploymentId(status) ? { supersededDeploymentId: statusDeploymentId(status) } : {}),
        commit: proof.commit, ...(published ? { liveCommit } : {}), ...(target.url ? { url: target.url } : {})
      })
    }
    return evidence
  }

  async function bindTarget({ target, proofs, statuses, options, signal, countRequest }) {
    if (proofs.some(proof => proof.targetBranch && proof.targetBranch !== proof.defaultBranch)) {
      const teamSlugs = vercelCandidates(statuses.flat()).map(item => item.identity.project.split('/')[0])
      const read = vercelReader(options, signal, countRequest, proofs[0].canonicalRepo)
      const project = await resolvePreviewProject(target, proofs.map(proof => proof.canonicalRepo), options, read, teamSlugs)
      return proofs.findIndex(proof => proof.canonicalRepo === previewProjectRepository(project))
    }

    let matching = statuses.flatMap((items, index) => items.some(status => statusIdentity(target, status)) ? [index] : [])
    // Alias and sole-project fallbacks need one reporting PR before its provider evidence is checked.
    if (!matching.length && !target.identity) {
      matching = statuses.flatMap((items, index) => vercelCandidates(items).length ? [index] : [])
      if (matching.length > 1) throw new InvalidDeployment(`多個宣告的 PR 都有 Vercel 部署狀態，無法判斷 ${target.label} 屬於哪一個；請在 Review 宣告它的部署身分。`)
    }
    if (matching.length > 1) throw new InvalidDeployment(`無法將 ${target.label} 唯一對應到一個宣告的 PR。`)
    if (!matching.length) {
      if (providerStatusPending(statuses.flat())) throw new PendingDeployment(`${target.label} 的 ${target.provider} 部署尚未完成，等待部署狀態。`)
      throw new InvalidDeployment(`無法將 ${target.provider} 目標 ${target.label} 對應到任何宣告 PR 的部署狀態；請確認目標屬於哪個 repository。`)
    }
    return matching[0]
  }

  return { verifyTargets, bindTarget, validateSkippedEvidence }
}

function activate(context) {
  const previewStatusProvider = require('./preview-status.cjs')
  context.deployments.registerVerifier('vercel', createVerifier(context.deployments.helpers))
  context.previews.registerStatusProvider('vercel', previewStatusProvider)
}

function register(host) {
  host.hooks.deploymentVerifier('vercel', createVerifier(host.deployment))
}

module.exports = { activate, apiVersion, version, register }
