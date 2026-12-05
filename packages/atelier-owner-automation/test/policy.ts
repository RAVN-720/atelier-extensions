import {createOwnerAutomationHost} from '@atelier-main/owner-automation-host'
import {createOwnerAutomation} from '../src/index'
export const policy=createOwnerAutomation(createOwnerAutomationHost())
export const {PROMPTS_HANDLE,PROMPTS_LOOP,DISPATCH_HANDLE,DISPATCH_LOOP,LEGACY_DISPATCH_LOOP,upgradeDispatchMetrics,seedDispatchOwner,seedPromptsOwner,seedProjectOwners,projectOwnerLoop}=policy
export {isProjectOwner,projectOwnerId} from '@atelier-main/project-owners'
