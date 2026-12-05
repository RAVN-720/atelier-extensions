import type { ViewBridge, ViewState } from '../bridge'
import { createTimeboxMock, type TimeboxScenario } from '../client/timebox-mock'
import type { RoutineScenario } from './routine/routine-mock'
import type { WorkspaceClient } from '../client/transport'

/** A workspace client whose `timebox.*` procedures answer from the canvas sample day (11/9 週一); with `routines`, `routine.*` too.
 * `calls` records every request; `fail` makes the next reads of a path reject; `change()` is a workspace change event. */
export function timeboxTestClient(scenario: TimeboxScenario = 'focus', realNow?: () => number, options: { routines?: RoutineScenario | true } = {}) {
  const mock = createTimeboxMock({ scenario, realNow, routines: options.routines })
  const listeners = new Set<() => void>()
  const calls: Array<{ path: string; input: unknown; requestId?: string }> = []
  const failing = new Map<string, string>()
  const change = () => { for (const listener of [...listeners]) listener() }
  mock.subscribe(change)
  const client: WorkspaceClient = {
    connection: { url: 'preview://timebox' },
    async call<T>(path: string, input?: unknown, requestId?: string): Promise<T> {
      calls.push({ path, input, requestId })
      const failure = failing.get(path)
      if (failure) throw new Error(failure)
      if (!mock.handles(path)) throw new Error(`Preview has no ${path}`)
      return await mock.call(path, input) as T
    },
    watch: (onChange, signal) => new Promise<void>(resolve => {
      listeners.add(onChange)
      signal.addEventListener('abort', () => { listeners.delete(onChange); resolve() }, { once: true })
    })
  }
  return {
    client, mock, calls, change,
    fail: (path: string, message = '主機沒有回應') => failing.set(path, message),
    recover: (path: string) => failing.delete(path),
    called: (path: string) => calls.filter(call => call.path === path)
  }
}

export function timeboxTestView(t: ReturnType<typeof timeboxTestClient>, params: ViewState['params'], emit: ViewBridge['emit'] = () => {}) {
  return {
    call: (path, input, requestId) => t.client.call(path, input, requestId),
    onState(listener) {
      let revision = 0
      listener({ active: true, params, revision })
      return t.mock.subscribe(() => listener({ active: true, params, revision: ++revision }))
    },
    openExternal: (url: string) => emit('openExternal', url),
    emit
  } satisfies ViewBridge
}
