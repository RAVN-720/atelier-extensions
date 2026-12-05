import type { RoutineClient } from './bridge'
import { createRoutineMock, type RoutineScenario } from './routine-mock'

export function routineTestClient(scenario: RoutineScenario) {
  const listeners = new Set<() => void>()
  const calls: Array<{ path: string; input: unknown; requestId?: string }> = []
  const failing = new Map<string, string>()
  const change = () => { for (const listener of [...listeners]) listener() }
  const mock = createRoutineMock({ scenario, today: '2026-11-09', now: () => new Date(2026, 10, 9, 7, 38).getTime(), emit: change })
  const client: RoutineClient = {
    async call<T>(path: string, input?: unknown, requestId?: string) {
      calls.push({ path, input, requestId })
      const failure = failing.get(path)
      if (failure) throw Object.assign(new Error(failure), { definitive: true })
      return mock.call(path, input) as T
    },
    visible: () => true,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
  }
  return {
    client,
    change,
    fail: (path: string, message = '主機沒有回應') => failing.set(path, message),
    called: (path: string) => calls.filter(call => call.path === path)
  }
}
