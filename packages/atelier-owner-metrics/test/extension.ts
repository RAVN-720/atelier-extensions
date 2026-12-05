import {extensionFeature,registerExtension} from '@atelier-main/extensions/registry'
import {createOwnerMetricsHost} from '@atelier-main/owner-metrics-host'
import {createOwnerMetrics,activate} from '../src/index'
export const fixtureIdentity={packageId:'atelier-owner-metrics',version:'1.0.0',contentHash:'1'.repeat(64)}
export const host=createOwnerMetricsHost(()=>true,fixtureIdentity)
// A fixed UTC+8 zone keeps the day boundaries in the fixtures stable on any machine.
export const TEST_TIME_ZONE='Asia/Singapore'
export const metrics=createOwnerMetrics(host,{timeZone:()=>TEST_TIME_ZONE})
export function registerOwnerMetrics(){if(extensionFeature('owner-metrics'))return;registerExtension({id:fixtureIdentity.packageId,version:fixtureIdentity.version,source:'installed',contentHash:fixtureIdentity.contentHash},hooks=>activate({features:{register:(id,value)=>hooks.feature(id,()=>value)},profile:()=>({}),timeZone:()=>TEST_TIME_ZONE}))}
