import { expect, it } from 'vitest'
import { calibrate, measureWeight, DAY as DAY_MS, deliveryTrend, forecast, type Sample } from './report'

const now = DAY_MS*100
const task: Sample = { id:'current', created:now-DAY_MS, assessed:now-500, credited:now, lastAt:now-50,
  project:'alpha',workflow:'wf',points:5,effort:1,scope:1,uncertainty:1,verification:1,actual:1000 }
const prior = Array.from({length:20}, (_,i) => ({ ...task, id:'done-'+i, project:i<8?'alpha':'beta', actual:i<8?500:100,
  created:now-8*DAY_MS, assessed:now-7*DAY_MS, credited:now-5*DAY_MS, lastAt:now-6*DAY_MS }))

it('estimates with the nearest eight assessed tasks and the global rate, independent of actual usage', () => {
  const prediction = {baseline:100, expected:300, calibratedPoints:15, samples:8}
  expect(forecast(task,prior)).toEqual(prediction)
  expect(forecast({...task,actual:0,credited:null},[task,...prior].reverse())).toEqual(prediction)
  expect(forecast({...task,effort:0},prior)).toBeNull()
  expect(forecast({...task,assessed:now},prior)).toBeNull()
})
it('excludes late work, simultaneous completions, backfilled scores, missing usage and stale history', () => {
  const sample=prior[0]
  expect(forecast(task,[...prior.slice(0,9), {...sample,credited:task.created}, {...sample,lastAt:task.created},
    {...sample,credited:task.created-31*DAY_MS}, {...sample,assessed:now-1}, {...sample,actual:0}])).toBeNull()
})
it('keeps a matched evaluation set, includes underruns, and ranks by absolute extra tokens', () => {
  const jobs = [500,200,300,100,900].map((actual,i) => ({...task,id:'t'+i,actual}))
  const result=calibrate([...prior,...jobs,{...task,credited:null,actual:9999}],now-100,now,5)
  expect(result).toMatchObject({evaluated:5,activeEvaluated:1,expected:1500,actual:2000,overruns:2,activeOverruns:1,
    wape:1100/2000,baselineWape:1500/2000})
  expect(result.rows.map(t=>t.excess)).toEqual([600,200])
  expect(calibrate([...prior,...jobs.slice(1)],now-100,now,4).wape).toBeNull()
})
it('uses seven-day sums, includes covered work once and leaves sparse windows blank', () => {
  const live = Array.from({length:5},(_,i)=>({at:now-i*DAY_MS,points:2,tokens:100}))
  const trend=deliveryTrend([...live,{at:now,points:0,tokens:100},{at:now-7*DAY_MS,points:0,tokens:700}],2,now)
  expect(trend[0]).toMatchObject({perPoint:null,tasks:4})
  expect(trend[1]).toMatchObject({perPoint:60,tasks:5,points:10,tokens:600})
})

it('keeps a streaming report independent of nested host calculations', () => {
  function* nested() {
    yield prior[0]
    expect(measureWeight(1, 1, 0, 2)).toEqual({ weight: 17, estimated: false })
    expect(measureWeight(2, 100, 20, 3)).toEqual({ weight: 97, estimated: false })
    expect(measureWeight(1, 100, NaN, 3)).toEqual({ weight: 124, estimated: true })
    expect(measureWeight(1, Infinity, 0, 0)).toEqual({ weight: null, estimated: false })
    yield* prior.slice(1)
  }
  expect(forecast(task, nested())).toEqual(forecast(task, prior))
})

it('discards invalid context labels without changing the identity of accepted rows', () => {
  const shared = prior.map((row, i) => ({ ...row, project: i % 2 ? null : row.workflow, workflow: i % 3 ? row.workflow : null }))
  const rejected = shared.flatMap((row, i) => [{ ...row, id: 'bad' + i, project: 'orphan' + i, workflow: 'w' + i, points: -1 }, row])
  expect(forecast(task, rejected)).toEqual(forecast(task, shared))
})
