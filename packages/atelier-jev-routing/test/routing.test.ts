import { describe, expect, it, vi } from 'vitest'
import { routeWithJev as route } from '../src/routing'
import { ROUTING_INTENTS, ROUTING_INTENT_CRITERIA, NON_DEVELOPMENT_WORKFLOW_RULE } from '@atelier-main/routing-intents'
import type { RoutingDecide } from '@atelier/extension-sdk/routing'
const routeWithJev = (input: Parameters<typeof route>[0], decide: RoutingDecide) => route(input, decide, { intents: ROUTING_INTENTS, criteria: ROUTING_INTENT_CRITERIA, nonDevelopmentWorkflowRule: NON_DEVELOPMENT_WORKFLOW_RULE })
import type { OverlayInitialRouteDecision, OverlayInitialRouteInput, RouteWorkflow } from '@atelier-shared/contracts/routing'
describe('routeWithJev', () => {
  const projects = [
    { id: 'atelier', name: 'Atelier', description: 'Desktop planner', lastTaskAt: 20 },
    { id: 'music', name: 'Music', description: 'Songs', lastTaskAt: 10 },
    { id: 'shop', name: 'Shop', description: 'Online store SaaS (Cargo)', lastTaskAt: 5 }
  ]
  const feature: RouteWorkflow = { id: 'feature', name: 'Feature', description: null, appliesToAllProjects: false, projectIds: ['atelier'], status: 'active' }
  const draft: RouteWorkflow = { id: 'draft', name: 'Draft', description: null, appliesToAllProjects: true, projectIds: [], status: 'draft' }
  const development: RouteWorkflow = { id: 'development', name: 'New Feature Development', description: 'Implement and verify features', appliesToAllProjects: true, projectIds: [], status: 'active' }
  const shopIntake: RouteWorkflow = { id: 'shop-intake', name: 'Shop — Incident / Enhancement Intake', description: 'Shop／Cargo 的 bug、production incident、系統告警，或既有功能的改善（通常來自 Linear issue）。', appliesToAllProjects: false, projectIds: ['shop'], status: 'active' }
  const report: RouteWorkflow = { id: 'report', name: 'Investigation Report', description: 'Investigate failures and compile a report without changing code or the product.', appliesToAllProjects: false, projectIds: ['atelier'], status: 'active' }
  const shopReport = 'Shop main 上面的測試失敗，錯誤請依照作者、功能負責人列出哪些錯誤是誰在做那項改動時造成，整理給我就好，不要發到 Slack 或 Linear'
  const shopAlert = 'Shop 監控告警：兩次執行都 exit 1，runtime 證據無法取得；先取得 runtime 證據，找出失敗階段與根因，以便修復'
  const routed = (kind: 'chat' | 'workflow', projectId: string | null, workflowId: string | null): OverlayInitialRouteDecision => ({ kind, projectId, workflowId, model: 'jev-latest' })
  /** [case, input change, Jev answers in call order, decision or refusal, Jev calls] */
  const routes: Array<[string, Partial<OverlayInitialRouteInput & { selectedProjectId: string }>, Array<Record<string, string>>, OverlayInitialRouteDecision | RegExp, number]> = [
    ['offers only workflows that apply to the chosen project', {}, [{ intent: 'task', project: 'p0' }, { workflow: 'w0' }], routed('workflow', 'atelier', 'feature'), 2],
    ['keeps a question as chat in its project without a workflow step', {}, [{ intent: 'chat', project: 'p1' }], routed('chat', 'music', null), 1],
    ['never offers another project workflow or a draft', {}, [{ intent: 'task', project: 'p1' }], routed('chat', 'music', null), 1],
    ['keeps work as chat when every workflow is declined', {}, [{ intent: 'task', project: 'p0' }, { workflow: 'none' }], routed('chat', 'atelier', null), 2],
    ['keeps a Shop test-failure report out of the development workflow', { text: shopReport, workflows: [shopIntake] }, [{ intent: 'report', project: 'p2' }, { workflow: 'none' }], routed('chat', 'shop', null), 2],
    ['routes a real Shop bug fix to Shop Intake', { text: '修正 Shop 銷售報表匯出失敗的 bug', workflows: [shopIntake] }, [{ intent: 'development', project: 'p2' }, { workflow: 'w0' }], routed('workflow', 'shop', 'shop-intake'), 2],
    ['routes an alert awaiting a fix with a legacy incident description', { text: shopAlert, workflows: [{ ...shopIntake, description: 'Shop production incidents and bug fixes.' }] }, [{ intent: 'development', project: 'p2' }, { workflow: 'w0' }], routed('workflow', 'shop', 'shop-intake'), 2],
    ['routes a scheduler investigation in an explicitly selected project', { text: 'Shop scheduler cron run failed; find the failing step and root cause so it can be fixed', selectedProjectId: 'shop', workflows: [shopIntake] }, [{ intent: 'development' }, { workflow: 'w0' }], routed('workflow', 'shop', 'shop-intake'), 2],
    ['preserves an alert awaiting a fix when no workflow applies', { text: shopAlert, workflows: [] }, [{ intent: 'development', project: 'p2' }], /工作流程/, 1],
    ['keeps an unmatched report as chat when no workflow applies', { text: '幫我整理這週的發票清單', workflows: [] }, [{ intent: 'report', project: 'none' }], routed('chat', null, null), 1],
    ['routes a report to a workflow that explicitly covers it', { text: '調查並整理 Atelier 測試失敗原因，不改程式', workflows: [report] }, [{ intent: 'report', project: 'p0' }, { workflow: 'w0' }], routed('workflow', 'atelier', 'report'), 2],
    ['routes development without a project to a global workflow', { projects: [], workflows: [development] }, [{ intent: 'development' }, { workflow: 'w0' }], routed('workflow', null, 'development'), 2],
    ['refuses development when no workflow is active', { projects: [], workflows: [] }, [{ intent: 'development' }], /工作流程/, 1],
    ['refuses development when every workflow is declined', { projects: [], workflows: [development] }, [{ intent: 'development' }, { workflow: 'none' }], /工作流程/, 2],
    ['refuses development rather than borrow another project workflow', { projects: [], workflows: [{ ...development, appliesToAllProjects: false, projectIds: ['other'] }] }, [{ intent: 'development', project: 'none' }], /工作流程/, 1],
    ['rejects a missing intent instead of treating it as a plain task', {}, [{ project: 'p0' }], /工作類型/, 1],
    ['rejects a deleted explicit project before consulting the model', { selectedProjectId: 'missing' }, [], /專案/, 0]
  ]
  it.each(routes)('%s', async (_, change, answers, expected, calls) => {
    const decide = vi.fn()
    for (const answer of answers) decide.mockResolvedValueOnce(answer)
    const result = routeWithJev({ text: 'Fix it', projects, workflows: [feature, draft], ...change }, decide)
    if (expected instanceof RegExp) await expect(result).rejects.toThrow(expected)
    else await expect(result).resolves.toEqual(expected)
    expect(decide).toHaveBeenCalledTimes(calls)
  })

  it('offers every shared intent and carries the report intent into a workflow choice with none first', async () => {
    const decide = vi.fn().mockResolvedValueOnce({ intent: 'report', project: 'p2' }).mockResolvedValueOnce({ workflow: 'none' })
    await routeWithJev({ text: shopReport, projects, workflows: [shopIntake] }, decide)
    const criteria = decide.mock.calls[0][0].questions.intent.criteria
    expect(Object.keys(criteria)).toEqual([...ROUTING_INTENTS])
    expect(criteria).toEqual(ROUTING_INTENT_CRITERIA)
    expect(criteria.development).toContain('incident or alert with an unknown cause and a fix expected')
    expect(criteria.development).toContain('gather runtime evidence or find the failing step or root cause of a failed service, job, or cron run')
    expect(criteria.report).toContain('with no fix or product change expected')
    expect(criteria.report).toContain('An incident or alert investigation awaiting a fix is development')
    expect(criteria.report).toContain('a list, breakdown, or report rather than a fix')
    expect(NON_DEVELOPMENT_WORKFLOW_RULE).toContain('Incident or alert investigations awaiting a fix are development; the non-development restriction below does not apply to them')
    expect(decide.mock.calls[1][0].questions.workflow.instructions).toContain(NON_DEVELOPMENT_WORKFLOW_RULE)
    expect(decide.mock.calls[1][0].state.intent).toBe('report')
    expect(Object.keys(decide.mock.calls[1][0].questions.workflow.criteria)[0]).toBe('none')
  })

  it('isolates concurrent intents and permits a fresh route after an interrupted workflow choice', async () => {
    let interrupt!: (error: Error) => void
    let workflowStarted!: () => void
    const started = new Promise<void>(resolve => { workflowStarted = resolve })
    const pending = new Promise<Record<string, string>>((_, reject) => { interrupt = reject })
    let interrupted = false
    const decide = vi.fn(async (request: Parameters<RoutingDecide>[0]): Promise<Record<string, string>> => {
      const state = request.state as { message: string; intent?: string }
      if ('intent' in request.questions) return { intent: state.message === shopReport ? 'report' : 'development', project: 'p2' }
      if (state.intent === 'report' && !interrupted) {
        interrupted = true
        workflowStarted()
        return pending
      }
      return { workflow: state.intent === 'report' ? 'none' : 'w0' }
    })
    const reportInput = { text: shopReport, projects, workflows: [shopIntake] }
    const firstReport = routeWithJev(reportInput, decide)
    const rejected = expect(firstReport).rejects.toThrow('interrupted')
    await started
    await expect(routeWithJev({ ...reportInput, text: shopAlert }, decide))
      .resolves.toEqual(routed('workflow', 'shop', 'shop-intake'))
    interrupt(new Error('interrupted'))
    await rejected
    await expect(routeWithJev(reportInput, decide)).resolves.toEqual(routed('chat', 'shop', null))
  })

  it('sends Jev only bounded project and workflow summaries, never full rows', async () => {
    // Regression: a project created with an 86 KB data-URL favicon made the
    // workflow step exceed Jev's token limit (400 max_tokens_exceeded), so every
    // task or development request routed to that project failed to classify.
    const favicon = `data:image/webp;base64,${'A'.repeat(90_000)}`
    const row = {
      id: 'painted', name: 'Painted Studio', description: 'Painting studio website', lastTaskAt: null,
      faviconUrl: favicon, instructions: 'x'.repeat(5_000), directory: '/home/me/painted', icon: 'flame', color: '#f60'
    }
    const workflows = [
      { id: 'preview', name: 'Painted Studio — Preview first', description: 'Site changes', appliesToAllProjects: false, projectIds: ['painted'], status: 'active' as const },
      { id: 'long', name: 'Long workflow', description: 'w'.repeat(20_000), appliesToAllProjects: true, projectIds: [], status: 'active' as const }
    ]
    const wordy = { ...row, id: 'wordy', name: 'Wordy', description: 'd'.repeat(20_000) }
    const decide = vi.fn().mockResolvedValueOnce({ intent: 'development', project: 'p0' }).mockResolvedValueOnce({ workflow: 'w0' })
    await expect(routeWithJev({ text: '移除首頁橫幅', projects: [row, wordy], workflows }, decide))
      .resolves.toMatchObject({ kind: 'workflow', projectId: 'painted', workflowId: 'preview' })
    const scoped = vi.fn().mockResolvedValueOnce({ intent: 'development' }).mockResolvedValueOnce({ workflow: 'w0' })
    await routeWithJev({ text: '移除首頁橫幅', projects: [row], workflows, selectedProjectId: 'painted' }, scoped)
    for (const [request] of [...decide.mock.calls, ...scoped.mock.calls]) {
      const body = JSON.stringify(request)
      expect(body).not.toContain('base64')
      expect(body).not.toContain('instructions":"xxx')
      expect(body).not.toContain('w'.repeat(601))
      expect(body).not.toContain('d'.repeat(601))
      expect(body.length).toBeLessThan(8_000)
    }
    expect(decide.mock.calls[1][0].state.project).toEqual({ name: 'Painted Studio', description: 'Painting studio website', lastTaskAt: null })
    expect(scoped.mock.calls[0][0].state.selectedProject).toEqual({ name: 'Painted Studio', description: 'Painting studio website', lastTaskAt: null })
  })
})
