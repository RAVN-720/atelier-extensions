import { afterEach, expect, it, vi } from 'vitest'
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { decideWithJev, routeWithJev } from '@atelier-main/jev-router'
import adapter from '../index.cjs'

afterEach(resetExtensionsForTest)
it('uses the installed choice API in a single host-owned routing call', async () => {
  registerExtension({ id: 'routing-integration', version: '1.0.0', source: 'installed' }, hooks => {
    adapter.activate({ features: { register: (id, provider) => hooks.feature(id, () => provider) } })
  })
  const request = vi.fn(async (_url, options) => {
    const { questions } = JSON.parse(options.body)
    expect(Object.keys(questions)).toEqual(['project', 'workflow'])
    expect(questions.workflow.criteria.w0.name).toEqual('Build')
    return Response.json({ answers: { project: { type: 'choice', choice: 'p0' }, workflow: { type: 'choice', choice: 'w0' } } })
  })
  const input = {
    text: 'Build the planner',
    projects: [{ id: 'studio', name: 'Studio', description: null, lastTaskAt: 42 }],
    workflows: [{ id: 'build', name: 'Build', description: null, status: 'active', appliesToAllProjects: false, projectIds: ['studio'] }]
  }
  const result = await routeWithJev(input, q => decideWithJev(q, { request, key: 'fixture' }))
  expect(result).toEqual({ kind: 'workflow', workflowId: 'build', projectId: 'studio', model: 'jev-latest' })
  expect(request).toHaveBeenCalledOnce()
})
