'use strict'

const { readFile, realpath } = require('node:fs/promises')
const { homedir } = require('node:os')
const { isAbsolute, join, relative } = require('node:path')
const { AppleReadError, TestFlightKeyUnavailableError, createAppleReader, readTestFlightKey } = require('./apple-reader.cjs')

const missingReceipt = '找不到此版本的上傳收據'
const query = (path, values) => `${path}?${new URLSearchParams(values)}`

async function readReceipt(path, artifactsRoot, configuredRoot) {
  if (!path || !isAbsolute(path)) return { reason: missingReceipt }
  try {
    const resolved = await realpath(path)
    const defaultRoot = artifactsRoot ?? join(homedir(), 'Library/Application Support/atelier/agent/outputs')
    const roots = [defaultRoot, configuredRoot].filter(root => typeof root === 'string' && isAbsolute(root))
    let allowed = false
    for (const root of roots) {
      const canonicalRoot = await realpath(root).catch(() => null)
      if (!canonicalRoot) continue
      const child = relative(canonicalRoot, resolved)
      if (child && !child.startsWith('..') && !isAbsolute(child)) {
        allowed = true
        break
      }
    }
    if (!allowed) return { reason: '上傳收據不在允許讀取的資料夾內' }
    const receipt = JSON.parse(await readFile(resolved, 'utf8'))
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return { reason: missingReceipt }
    return { receipt }
  } catch { return { reason: missingReceipt } }
}

function createVerifier({ InvalidDeployment, DeploymentTransportError }) {
  function parseIdentity(target) {
    const metadata = target.metadata
    if (metadata?.identity === null) throw new InvalidDeployment('部署目標 identity 不得為 null。')
    const legacy = /^.+ — ([A-Za-z0-9.-]+) \/ (\d+(?:\.\d+){0,2}) \((\d+)\)$/.exec(target.label)
    const identity = metadata?.identity ?? (legacy ? { bundleId: legacy[1], version: legacy[2], build: legacy[3] } : undefined)
    if (!identity || typeof identity.bundleId !== 'string' || !/^[A-Za-z0-9.-]+$/.test(identity.bundleId)
      || typeof identity.version !== 'string' || !/^\d+(?:\.\d+){0,2}$/.test(identity.version)
      || typeof identity.build !== 'string' || !/^\d+$/.test(identity.build)
      || (identity.appId !== undefined && (typeof identity.appId !== 'string' || !identity.appId))) return null
    const path = metadata?.evidence?.receiptPath
    return {
      bundleId: identity.bundleId, version: identity.version, build: identity.build,
      ...(identity.appId ? { appId: identity.appId } : {}), ...(typeof path === 'string' ? { receiptPath: path } : {})
    }
  }

  function readError(error) {
    if (error instanceof AppleReadError && [401, 403].includes(error.status)) {
      throw new InvalidDeployment('TestFlight 唯讀金鑰無法讀取，請更新金鑰後重試。')
    }
    if (error instanceof AppleReadError && error.status === 429) {
      throw new DeploymentTransportError('TestFlight 部署證據查詢被限流。', true, error.retryAfterMs)
    }
    throw new DeploymentTransportError('TestFlight 部署證據查詢失敗，請稍後重試。')
  }

  async function verifyTarget(target, { proof, options, signal, countRequest, artifactsRoot }) {
    signal.throwIfAborted()
    const identity = parseIdentity(target)
    const base = { provider: 'testflight', label: target.label }
    const human = reason => ({ manual: {
      ...base, ...(identity ? { bundleId: identity.bundleId, version: identity.version, build: identity.build } : {}),
      commit: proof.commit, reason,
      checks: [
        identity ? `在 App Store Connect 確認 ${identity.bundleId} ${identity.version} (${identity.build}) 處理狀態為 VALID`
          : '確認此 TestFlight 目標的 bundle、版本與 build，並確認處理狀態為 VALID',
        `確認上傳收據對應合併版本 ${proof.commit.slice(0, 7)}`, reason
      ]
    } })
    if (!identity) return human('此 TestFlight 目標沒有 bundle/版本/build')

    const { receipt, reason } = await readReceipt(identity.receiptPath, artifactsRoot, options.env?.TESTFLIGHT_RECEIPTS_DIR)
    if (reason) return human(reason)
    if (receipt.commit !== proof.commit || receipt.version !== identity.version || String(receipt.build) !== identity.build) {
      throw new InvalidDeployment('TestFlight 上傳收據的版本與合併版本不符。')
    }
    if (receipt.status !== 'uploaded' || receipt.steps?.upload !== 'passed') {
      return human('找不到此版本的成功上傳收據')
    }

    const key = await readTestFlightKey()
    if (!key) return human('此主機沒有 TestFlight 唯讀金鑰')
    let get
    try { get = await createAppleReader(key, signal) }
    catch (error) {
      if (error instanceof TestFlightKeyUnavailableError) return human('此主機無法使用 TestFlight 唯讀金鑰，請人工確認部署')
      return readError(error)
    }

    // Keep host admission errors outside the Apple error classification.
    const read = async path => {
      signal.throwIfAborted()
      countRequest()
      await options.reserveRemote?.('http', proof.canonicalRepo)
      signal.throwIfAborted()
      try { return await get(path) }
      catch (error) {
        signal.throwIfAborted()
        return readError(error)
      }
    }
    const apps = await read(query('/v1/apps', { 'filter[bundleId]': identity.bundleId, 'fields[apps]': 'bundleId,name', limit: '2' }))
    const app = apps?.data?.[0]
    if (!Array.isArray(apps?.data) || apps.data.length !== 1 || apps.links?.next || app?.attributes?.bundleId !== identity.bundleId
      || !app.id || app.type !== 'apps' || (identity.appId && app.id !== identity.appId)) {
      throw new InvalidDeployment('TestFlight app 身分與宣告的目標不符。')
    }
    const builds = await read(query('/v1/builds', {
      'filter[app]': app.id, 'filter[version]': identity.build, 'filter[preReleaseVersion.version]': identity.version,
      include: 'preReleaseVersion', limit: '2'
    }))
    if (!Array.isArray(builds?.data) || builds.data.length > 1 || builds.links?.next) {
      throw new InvalidDeployment('TestFlight build 無法唯一對應至宣告的目標。')
    }
    if (!builds.data.length) return { pending: base }
    const build = builds.data[0]
    const relation = build?.relationships?.preReleaseVersion?.data
    const version = relation && !Array.isArray(relation) && Array.isArray(builds.included)
      ? builds.included.find(item => item?.type === relation.type && item.id === relation.id) : undefined
    if (!build?.id || build.type !== 'builds' || build.attributes?.version !== identity.build || version?.attributes?.version !== identity.version) {
      throw new InvalidDeployment('TestFlight build 的版本與宣告的目標不符。')
    }
    if (build.attributes.expired === true || ['FAILED', 'INVALID'].includes(String(build.attributes.processingState))) {
      throw new InvalidDeployment('TestFlight build 處理失敗或已過期，請確認後重試。')
    }
    if (build.attributes.processingState === 'PROCESSING') return { pending: base }
    if (build.attributes.processingState !== 'VALID' || build.attributes.expired !== false) {
      throw new InvalidDeployment('TestFlight build 的處理狀態尚無有效證據。')
    }

    return { evidence: {
      ...base, status: 'success',
      identity: { context: 'testflight', environment: 'TestFlight', creator: 'app-store-connect', project: app.id },
      deploymentId: build.id, deploymentStatusId: 'VALID', statusId: build.id, commit: proof.commit,
      repository: proof.canonicalRepo, reviewedCommit: proof.reviewedCommit, liveCommit: proof.commit,
      ...(proof.pullRequestUrl ? { pullRequestUrl: proof.pullRequestUrl } : {})
    } }
  }

  return {
    supportsCompanionTargets: false,
    bindingUsesCommitStatuses: false,
    async reviewTarget({ target }) { parseIdentity(target) },
    async bindTarget() {
      throw new InvalidDeployment('跨 repository 的發布只支援可跨儲存庫的外部目標；Atelier 與 TestFlight 不能和其他 repository 一起發布。')
    },
    async verifyTargets(input) {
      const { targets, proof } = input
      if (targets.length && proof.targetBranch && proof.targetBranch !== proof.defaultBranch) {
        throw new InvalidDeployment(`${targets[0].label} 缺少可核對的目標分支 preview 設定與部署證據。`)
      }
      const evidence = []
      const pending = []
      const manual = []
      for (const target of targets) {
        const result = await verifyTarget(target, input)
        if (result.evidence) evidence.push(result.evidence)
        if (result.pending) pending.push(result.pending)
        if (result.manual) manual.push(result.manual)
      }
      return { evidence, pending, manual }
    }
  }
}

function activate(context) {
  context.deployments.registerVerifier('testflight', createVerifier(context.deployments.helpers))
}

module.exports = { activate }
