import {createAtelierOwnerContext, createProjectOwners} from './atelier-owner-context'
import type { OwnerAutomationHost } from '@atelier-main/owner-automation-host'
import { createMonitors, createAtelierOwnerSchedule, createOwnerLoop } from './owners'

export function createOwnerAutomation(host: OwnerAutomationHost) {
  const context = createAtelierOwnerContext(host.policy)
  return {
    ...context, ...createProjectOwners(host.policy, host.loop),
    ...createOwnerLoop(host.loop),
    ...createAtelierOwnerSchedule(host.atelier),
    ...createMonitors(host.monitors)
  }
}

export function activate(context: { features: { register(id: string, implementation: object): void } }): void {
  context.features.register('owner-automation', { contractVersion: 2, createService: createOwnerAutomation })
}
