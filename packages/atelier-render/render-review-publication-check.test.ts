import { checkReviewPublication, type ReviewPublicationContext } from '@atelier-main/review-publication-check'
import type { DeploymentCommand } from '@atelier-main/repository-deployment-proof'
import { describe, expect, it, vi } from 'vitest'
import './integration-setup'

// 41bc16b3: patch-identical rebasing still destroys the reviewed ancestry.
const reviewed = '65594750b1086b44b036646a7556311565594750'
const published = '48809cf56762547888567db876f1d7e1a34e5815'
const backendPr = 'https://github.com/example-co/shop_backend/pull/1770'
const companionPr = 'https://github.com/example-co/shop_agents/pull/363'
const serviceId = 'srv-d2sgfixture'
const cronId = 'crn-fk2p9qhm51zw64yr80t3'
const companionHead = 'b6a5ae031e0f4ac61d05585f4bce47ecb6a5ae03'
const companionMerge = '4dc74b32c021e2bda69fd0e1b790bf044dc74b32'
const companion = () => ({ url: companionPr, repositoryPath: '/shop_agents', reviewedCommitSha: companionHead,
  pushedCommitSha: companionMerge, mergedCommitSha: companionMerge })
const direct = () => ({ decision: 'merged', publicationMethod: 'direct_push', repositoryPath: '/atelier', reviewedCommitSha: reviewed,
  mergedCommitSha: published, pushedCommitSha: published, deploymentTargets: [{ provider: 'atelier-daemon', label: 'Atelier daemon' }] })
const backend = () => ({ ...direct(), repositoryPath: '/shop_backend', publicationMethod: 'pull_request', pullRequestUrl: backendPr,
  deploymentTargets: [{ provider: 'render', label: `shop_agents (${serviceId})` }] })
function fixture() {
  const prStates = new Map<string, string>([[backendPr, 'MERGED'], [companionPr, 'MERGED']])
  const prHeads = new Map([[companionPr, companionHead]])
  const branches = new Map([['/shop_agents', 'main']])
  const service = { id: serviceId, repo: 'https://github.com/example-co/shop_backend', branch: 'main' }
  const run = vi.fn<DeploymentCommand>(async (repo, program, args) => {
    if (program === 'git') {
      if (args[0] === 'remote') return repo === '/atelier' ? 'git@github.com:ACMECorp/atelier.git' : `https://github.com/example-co/${repo.slice(1)}.git`
      if (args[0] === 'ls-remote') return `ref: refs/heads/${branches.get(repo) ?? 'main'}\tHEAD\n${published}\tHEAD`
      if (args[0] === 'fetch' || args[0] === 'merge-base') return ''
      if (args[0] === 'rev-parse') return args[2].replace(/\^\{commit\}$/, '')
    }
    if (program === 'gh' && args[0] === 'pr') return JSON.stringify({ state: prStates.get(args[2]) ?? 'MERGED', url: args[2], mergeCommit: { oid: args[2] === companionPr ? companionMerge : published }, headRefOid: prHeads.get(args[2]), baseRefName: branches.get(repo) ?? 'main' })
    throw new Error(`Unexpected command ${program} ${args.join(' ')}`)
  })
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(service))
  const ctx: ReviewPublicationContext = { sourceRepo: '/atelier', run, fetch, env: { RENDER_API_KEY: 'fixture-key' } }
  return { run, fetch, ctx, service, prStates, prHeads, branches }
}
describe('Review publication checks for Render', () => {
  it.each([
  'merged',
  'frontend_preview'
])('rejects a cross-repository Render service for %s', async decision => {
    const f = fixture()
    f.service.repo = 'https://github.com/example-co/shop_agents'
    await expect(checkReviewPublication({ ...backend(), decision }, f.ctx)).rejects.toMatchObject({ code: 'review_publication',
      message: expect.stringMatching(/shop_agents.*github.com\/example-co\/shop_agents.*沒有宣告.*companionPullRequests/) })
  })
  it.each(['merged', 'backend_ready'].flatMap(decision => [serviceId, cronId].map(id => ({ decision, id }))))('accepts a same-repository Render target for $decision / $id', async ({ decision, id }) => {
    const f = fixture()
    f.service.id = id
    if (decision === 'backend_ready') f.prStates.set(backendPr, 'OPEN')
    await expect(checkReviewPublication({ ...backend(), decision, deploymentTargets: [{ provider: 'render', label: `Production (${id})` }] }, f.ctx)).resolves.toBeUndefined()
    expect(f.fetch).toHaveBeenCalledWith(`https://api.render.com/v1/services/${id}`, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })
  it.each([
  'merged',
  'frontend_preview'
])('rejects a feature-branch deployment target before accepting %s', async decision => {
    const f = fixture()
    f.service.branch = 'develop'
    f.prStates.set(backendPr, decision.startsWith('merged') ? 'MERGED' : 'OPEN')
    await expect(checkReviewPublication({ ...backend(), decision }, f.ctx)).rejects.toMatchObject({ code: 'review_publication', message: expect.stringContaining('不是預設分支 main') })
  })
  it.each([
  'backend_ready'
])('rejects a preview child even on the default branch for %s', async decision => {
    const f = fixture()
    f.prStates.set(backendPr, 'OPEN')
    f.fetch.mockResolvedValue(Response.json({ ...f.service, serviceDetails: { parentServer: { id: 'srv-parent' } } }))
    await expect(checkReviewPublication({ ...backend(), decision }, f.ctx)).rejects.toMatchObject({ code: 'review_publication', message: expect.stringContaining('不是主要服務') })
  })
  it.each([
  'frontend_preview'
])('accepts an open PR with a production target and separate preview evidence for %s', async decision => {
    const f = fixture()
    f.prStates.set(backendPr, 'OPEN')
    const result = { ...backend(), decision, previewUrl: 'https://shop-agents-pr-446.onrender.com',
      findings: ['Preview was checked at the reviewed PR head.'] }
    await expect(checkReviewPublication(result, f.ctx)).resolves.toBeUndefined()
    expect(f.fetch).toHaveBeenCalledTimes(1)
    expect(f.run.mock.calls.some(call => call[1] === 'git' && ['fetch', 'merge-base'].includes(call[2][0]))).toBe(false)
    expect(f.run.mock.calls.some(call => call[1] === 'gh')).toBe(false)
  })
  it('rejects unresolvable default-branch identity before accepting a handoff', async () => {
    const f = fixture(), original = f.run.getMockImplementation()!
    f.run.mockImplementation(async (repo, program, args, signal) => program === 'git' && args[0] === 'ls-remote' ? '' : original(repo, program, args, signal))
    await expect(checkReviewPublication({ ...backend(), decision: 'backend_ready' }, f.ctx)).rejects.toMatchObject({ code: 'review_publication', message: expect.stringContaining('無法從 GitHub 確認') })
  })
  it('rejects a missing Render key', async () => {
    const f = fixture()
    await expect(checkReviewPublication(backend(), { ...f.ctx, env: { RENDER_API_KEY: '' } })).rejects.toMatchObject({ code: 'review_publication', message: expect.stringContaining('RENDER_API_KEY') })
    expect(f.fetch).not.toHaveBeenCalled()
  })
  it.each(['transport', 'rate limit'])('fails closed for Render %s failures', async failure => {
    const f = fixture()
    if (failure === 'transport') f.fetch.mockRejectedValue(new Error('network failed'))
    else f.fetch.mockResolvedValue(new Response('', { status: 429, headers: { 'retry-after': '30' } }))
    await expect(checkReviewPublication(backend(), f.ctx)).rejects.toMatchObject({ code: 'review_publication_unavailable' })
  })
})

describe('declared companion publication checks', () => {
  const input = (decision = 'backend_ready') => ({ ...backend(), decision,
    companionPullRequests: [{ ...companion(), pushedCommitSha: companionHead, mergedCommitSha: undefined }] })

  it('accepts both Shop Render services against their declared repositories', async () => {
    const f = fixture(), backendService = 'srv-f7p0i6vpri8l49t2pbap', agentsService = 'srv-x1gkukjr7fpy91zvfh7j'
    f.fetch.mockImplementation(async url => Response.json({ id: String(url).split('/').at(-1), branch: 'main',
      repo: String(url).endsWith(backendService) ? 'https://github.com/example-co/shop_backend' : 'https://github.com/example-co/shop_agents' }))
    await expect(checkReviewPublication({ ...input(), deploymentTargets: [
      { provider: 'render', label: `shop_backend (${backendService})` },
      { provider: 'render', label: `shop_agents (${agentsService})` }
    ] }, f.ctx)).resolves.toBeUndefined()
    expect(f.fetch).toHaveBeenCalledTimes(2)
  })
  it('rejects an undeclared repository even when another companion is declared', async () => {
    const f = fixture()
    f.service.repo = 'https://github.com/example-co/shop_frontend'
    await expect(checkReviewPublication(input(), f.ctx)).rejects.toMatchObject({ code: 'review_publication', message: expect.stringMatching(/shop_frontend.*沒有宣告.*companionPullRequests/) })
  })
  it.each([
  'merged',
  'frontend_preview'
])('checks a companion Render target against its own non-main default branch for %s', async decision => {
    const f = fixture()
    f.branches.set('/shop_agents', 'develop')
    f.service.repo = 'https://github.com/example-co/shop_agents'
    f.service.branch = 'develop'
    const result = { ...backend(), decision, companionPullRequests: [decision === 'merged' ? companion() : { ...companion(), pushedCommitSha: companionHead, mergedCommitSha: undefined }] }
    if (decision !== 'merged') f.prStates.set(companionPr, 'OPEN')
    await expect(checkReviewPublication(result, f.ctx)).resolves.toBeUndefined()
    f.service.branch = 'main'
    await expect(checkReviewPublication(result, f.ctx)).rejects.toMatchObject({ code: 'review_publication', message: expect.stringContaining('不是預設分支 develop') })
  })
})

describe('Render service identity at Review submission', () => {
  it.each([
  ...[serviceId, cronId].flatMap(id => [
      { label: `Production (${id})`, expected: id },
      { label: 'Production', url: `https://dashboard.render.com/cron/${id}`, expected: id },
      { label: 'Production', identity: { service: id }, expected: id },
      { label: 'Production', identity: { project: id }, expected: id },
      { label: `Production (${id})`, url: `https://dashboard.render.com/cron/${id}`, identity: { service: id, project: id }, expected: id }
    ]),
  { label: `${serviceId} srv-other`, expected: undefined },
  { label: `${serviceId} ${cronId}`, expected: undefined },
  { label: 'Production', identity: { service: cronId, project: serviceId }, expected: undefined },
  { label: 'Production', identity: { service: 'crn-' }, expected: undefined }
])('requires exactly one service identity across label, URL and explicit identity: %j', async ({ expected, identity, ...target }) => {
    const f = fixture()
    if (expected) f.service.id = expected
    const declaration = { provider: 'render', ...target,
      ...(identity ? { identity: { context: 'render', environment: 'main', creator: 'render-api', ...identity, project: identity.project ?? 'production' } } : {}) }
    const outcome = checkReviewPublication({ ...backend(), deploymentTargets: [declaration] }, f.ctx)
    if (expected) {
      await expect(outcome).resolves.toBeUndefined()
      expect(f.fetch).toHaveBeenCalledWith(`https://api.render.com/v1/services/${expected}`, expect.anything())
    } else {
      await expect(outcome).rejects.toMatchObject({ code: 'review_publication', message: expect.stringContaining('唯一 Render service ID') })
      expect(f.fetch).not.toHaveBeenCalled()
    }
  })
})
