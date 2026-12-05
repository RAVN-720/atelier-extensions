import {createWakeContent} from './wake-content'
import {createOwnerCharter} from './owner-charter'
import {createPromptsOwner} from './prompts-owner'
import {createDispatchOwner} from './dispatch-owner'
import {createAtelierOwnerContext} from './atelier-owner-context'
import {createProjectOwners} from './project-owners'
import type { OwnerAutomationHost } from '@atelier-main/owner-automation-host'
import { createAtelierOwnerSchedule } from './atelier'
import { createMonitors } from './monitors'
import { createOwnerLoop } from './owners'

export function createOwnerAutomation(host: OwnerAutomationHost) {
  const charter = createOwnerCharter(host.policy)
  const context = createAtelierOwnerContext({...host.policy,__owner_charter:charter})
  return {
    ...createWakeContent(host.policy), ...charter, ...context, ...createPromptsOwner(host.policy), ...createDispatchOwner(host.policy), ...createProjectOwners(host.policy),
    ...createOwnerLoop(host.loop),
    ...createAtelierOwnerSchedule(host.atelier),
    ...createMonitors(host.monitors)
  }
}

export function activate(context: { features: { register(id: string, implementation: object): void } }): void {
  context.features.register('owner-automation', { contractVersion: 2, createService: createOwnerAutomation })
}
