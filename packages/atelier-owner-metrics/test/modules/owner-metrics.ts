import {host, metrics} from '../extension'
import * as userMood from './user-mood'
import {createOwnerMetrics} from '../../src/owner-metrics'
// Built against the ./user-mood test module so a test's vi.mock of it reaches the sampler, as the core import did.
const ownerMetrics=createOwnerMetrics(host,{...metrics,'user-mood':{classifyUserMoods:userMood.classifyUserMoods,userMoodDone:userMood.userMoodDone,migrateMoodState:metrics['user-mood'].migrateMoodState}})
export const {BUILTIN_METRICS, DEFAULT_BUILTIN_METRICS, USER_BUILTIN_METRICS, defaultMetricsFor, isBuiltinMetric, computeBuiltinMetric, sha256Hex, runProbe, sampleOwnerMetrics, insertBuiltinMetric, listOwnerMetrics}=ownerMetrics
export type * from '@atelier-main/owner-metrics-contracts/owner-metrics'
