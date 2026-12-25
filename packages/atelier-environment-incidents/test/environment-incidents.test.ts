// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { migrateEnvironmentIncidents } from '@atelier-main/db/environment-incidents'
import { assessIncidentEvidence, decideIncident as decideWithHost } from '../src/index'
import { environmentIncidentHost, type EnvironmentIncidentHost } from '@atelier-main/environment-incident-runtime'
import { deliverIncidentEvents, enqueueObservation, incidentBlocked, openIncidents, pendingObservation, type IncidentObservation } from '@atelier-main/environment-incident-store'
import { setIncidentMode, incidentMode, incidentCircuitOpen, recordIncidentDecisionFailure } from '@atelier-main/environment-incident-policy'
import { resolveIncident } from '@atelier-main/environment-incident-resolution'
import { incidentStormCases, replayContext } from './fixtures/incident-storm'
import type { IncidentContext } from '@atelier-shared/incident-evidence'
let db: Database.Database
// The package decision takes the whole host; these cases vary only the JEV answer.
const decideIncident = (db: Database.Database, o: IncidentObservation, create: Parameters<typeof decideWithHost>[2],
  decide: EnvironmentIncidentHost['decide'], running?: () => boolean) => decideWithHost(db, o, create, { ...environmentIncidentHost, decide }, running)
beforeEach(() => {
  db = new Database(':memory:'); db.pragma('foreign_keys=ON')
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,workflow_id TEXT);
    CREATE TABLE task_node_visits(id TEXT PRIMARY KEY,task_id TEXT,node_id TEXT,status TEXT);
    INSERT INTO tasks VALUES('a','in_progress',NULL),('b','in_progress',NULL),('w','in_progress','wf');
    INSERT INTO task_node_visits VALUES('v1','w','node','active'),('v0','w','node','done');`)
  migrateEnvironmentIncidents(db); setIncidentMode(db, 'active')
})
afterEach(() => db.close())
const observation = (id = 'o', taskId = 'a'): IncidentObservation => ({ id,taskId,visitId:null,nodeId:null,stepId:`task:${taskId}`,host:'host-a',message:'ENOSPC: no space left on device',createdAt:Date.now(),
  context:{version:1,sourceId:'run',kind:'command',command:'npm run build',cwd:'/work',runtime:'codex',exitCode:1,observedAt:Date.now(),sourceStartedAt:Date.now(),executionId:id,recovered:false} })
function create(o: IncidentObservation) { const taskId=`repair-${o.id}`;db.prepare("INSERT INTO tasks VALUES(?,'in_progress','repair')").run(taskId);return{taskId,nodeId:`fix-${o.id}`,title:'Repair disk'} }
const decision = (match='new') => vi.fn().mockResolvedValueOnce({incident:'environmental'}).mockResolvedValueOnce({match})
async function link(o=observation(), match='new') {enqueueObservation(db,o);return (await decideIncident(db,o,create,decision(match)))!}
function close(id:string,kind:'repaired'|'recovered'|'false_positive'='recovered') {return resolveIncident(db,{id,kind,verification:'Verified a fresh successful operation in the same scope.',verifiedAt:Date.now()})}
const state = (id='o') => (db.prepare('SELECT state FROM environment_observations WHERE id=?').get(id) as {state:string})?.state
it('defaults off and preserves the emergency stop across migrations',()=>{setIncidentMode(db,'off');migrateEnvironmentIncidents(db);expect(incidentMode(db)).toBe('off');enqueueObservation(db,observation());expect(pendingObservation(db)).toBeUndefined();expect(()=>db.prepare("INSERT INTO environment_incidents VALUES('i','a','n','t','e','h',1,NULL,NULL,NULL,NULL,NULL)").run()).toThrow('disabled')})
it('calls JEV twice, creates one independent task and idempotently links another source',async()=>{const id=await link();const o=observation('second','b');enqueueObservation(db,o);const jev=decision('i0');expect(await decideIncident(db,o,create,jev)).toBe(id);expect(await decideIncident(db,o,create,jev)).toBe(id);expect(jev).toHaveBeenCalledTimes(2);expect(openIncidents(db,'host-a')).toHaveLength(1);expect(incidentBlocked(db,'b')).toBe(true)})
it('shadow records decisions but cannot create tasks, links or events',async()=>{setIncidentMode(db,'shadow');await link();expect(state()).toBe('shadow');expect(db.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({n:3});expect(db.prepare('SELECT count(*) AS n FROM environment_incident_links').get()).toEqual({n:0});expect(db.prepare('SELECT count(*) AS n FROM environment_incident_events').get()).toEqual({n:0})})
it('mode switches fence in-flight calls and never promote shadow results',async()=>{const o=observation();enqueueObservation(db,o);const jev=vi.fn().mockImplementation(async()=>{setIncidentMode(db,'off');return{incident:'environmental'}});await decideIncident(db,o,create,jev);expect(openIncidents(db,'host-a')).toEqual([]);expect(jev).toHaveBeenCalledTimes(1);setIncidentMode(db,'active');expect(state()).toBe('stale')})
it('keeps failures retryable but trips after three JEV failures',async()=>{const o=observation();enqueueObservation(db,o);await expect(decideIncident(db,o,create,vi.fn().mockRejectedValue(new Error('offline')))).rejects.toThrow('offline');expect(state()).toBe('pending');for(let n=0;n<3;n++)recordIncidentDecisionFailure(db);expect(incidentCircuitOpen(db)).toBe(true);const jev=decision();await decideIncident(db,o,create,jev);expect(jev).not.toHaveBeenCalled()})
it('keys blocks to current visits and rejects retired steps',async()=>{const o={...observation(),taskId:'w',nodeId:'node',visitId:'v1',stepId:'visit:v1'};await link(o);expect(incidentBlocked(db,'w','v1')).toBe(true);expect(incidentBlocked(db,'w','v0')).toBe(false);enqueueObservation(db,{...o,id:'old',visitId:'v0'});expect(state('old')).toBeUndefined()})
it('fences a concurrent create and rematches before linking',async()=>{const a=observation('a'),b=observation('b','b');enqueueObservation(db,a);enqueueObservation(db,b);let release!:(r:{match:string})=>void;const jev=vi.fn().mockResolvedValueOnce({incident:'environmental'}).mockImplementationOnce(()=>new Promise(resolve=>{release=resolve})).mockResolvedValueOnce({match:'i0'});const pending=decideIncident(db,a,create,jev);await vi.waitFor(()=>expect(jev).toHaveBeenCalledTimes(2));const id=await decideIncident(db,b,create,decision());release({match:'new'});expect(await pending).toBe(id);expect(openIncidents(db,'host-a')).toHaveLength(1)})
it('rolls back orphan repair tasks when creation fails',async()=>{const o=observation();enqueueObservation(db,o);await expect(decideIncident(db,o,x=>{create(x);throw new Error('failed')},decision())).rejects.toThrow('failed');expect(db.prepare("SELECT 1 FROM tasks WHERE id='repair-o'").get()).toBeUndefined()})
it('requires fresh verification then emits durable recovery events',async()=>{const id=await link();await link(observation('b','b'),'i0');expect(()=>resolveIncident(db,{id,kind:'recovered',verification:'wait',verifiedAt:0})).toThrow();close(id);expect(incidentBlocked(db,'a')).toBe(false);expect(()=>deliverIncidentEvents(db,()=>{throw new Error('delivery')})).toThrow();const publish=vi.fn();deliverIncidentEvents(db,publish);deliverIncidentEvents(db,publish);expect(publish.mock.calls.filter(([c])=>c==='incident:resolved')).toHaveLength(2)})
it('false positives emit dismissal and suppress recreation',async()=>{const id=await link();close(id,'false_positive');const publish=vi.fn();deliverIncidentEvents(db,publish);expect(publish.mock.calls.some(([c])=>c==='incident:resolved')).toBe(false);expect(publish.mock.calls.some(([c])=>c==='incident:dismissed')).toBe(true);await link(observation('again'));expect(state('again')).toBe('needs_evidence');expect(openIncidents(db,'host-a')).toEqual([])})
it('caps concurrent incidents and latches the circuit',async()=>{await link();await link({...observation('two'),context:{...observation().context!,cwd:'/other'}});await link({...observation('three'),context:{...observation().context!,cwd:'/third'}});expect(incidentCircuitOpen(db)).toBe(true);expect(openIncidents(db,'host-a')).toHaveLength(2)})
it('repair tasks cannot recursively create incidents',async()=>{await link();enqueueObservation(db,observation('recursive','repair-o'));expect(state('recursive')).toBeUndefined()})
it('transfers duplicate dependencies to the canonical incident without waking blocked work', async () => {
  const first = await link()
  db.exec("INSERT INTO tasks VALUES('duplicate-repair','in_progress','repair')")
  db.prepare(`INSERT INTO environment_incidents(id,task_id,node_id,title,evidence,host,created_at,fingerprint)
    SELECT 'duplicate','duplicate-repair','duplicate-node',title,evidence,host,created_at,fingerprint FROM environment_incidents WHERE id=?`).run(first)
  db.prepare("INSERT INTO environment_incident_links VALUES('duplicate','b','task:b',NULL,NULL,?)").run(Date.now())
  resolveIncident(db, { id: 'duplicate', kind: 'duplicate', duplicateOf: first, verification: 'Same failed host filesystem and current recovery scope verified.', verifiedAt: Date.now() })
  expect(incidentBlocked(db, 'b')).toBe(true)
  close(first)
  expect(incidentBlocked(db, 'b')).toBe(false)
})
it('caps total classifier attempts, even when every result is none', async () => {
  for (let index = 0; index < 21; index++) {
    const o = observation(`budget-${index}`)
    enqueueObservation(db, o)
    const jev = vi.fn().mockResolvedValue({ incident: 'none' })
    await decideIncident(db, o, create, jev)
    expect(jev).toHaveBeenCalledTimes(index < 20 ? 1 : 0)
  }
  expect(incidentCircuitOpen(db)).toBe(true)
})
it.each(incidentStormCases)('replays sanitized production incident $name through the evidence gate in shadow mode', async row => {
  setIncidentMode(db, 'shadow')
  const context = replayContext(row)
  expect(assessIncidentEvidence(row.message, context).verdict).toBe(row.expected)
  const o = { ...observation(row.name), message: row.message, context }
  enqueueObservation(db, o)
  // Even an overconfident classifier cannot bypass provenance or shadow mode.
  const jev = decision()
  await decideIncident(db, o, () => { throw new Error('Shadow must not create work') }, jev)
  expect(jev).toHaveBeenCalledTimes(row.expected === 'candidate' ? 2 : 0)
  expect(db.prepare('SELECT count(*) AS n FROM environment_incidents').get()).toEqual({ n: 0 })
})
const replayed = (index: number, change: Partial<IncidentContext> = {}): IncidentContext => ({ ...replayContext(incidentStormCases[index]), ...change })
const resourceWaits = [incidentStormCases[3], incidentStormCases[14]]
const evidence: Array<[string, string, IncidentContext, Record<string, unknown>]> = [
  // A real missing dependency still needs fresh operation evidence, not a log naming it.
  ['a fresh missing dependency', "error TS2307: Cannot find module '@capacitor/core'", replayed(11, { command: 'npx tsc --noEmit', exitCode: 2 }),
    { verdict: 'candidate', problem: { type: 'dependency_missing', resource: '/isolated-worktree' } }],
  ['a stale disk error', 'ENOSPC: no space left on device', replayed(11, { command: 'npm run build', exitCode: 2, observedAt: Date.now() - 3600_000 }), { verdict: 'needs_evidence' }],
  ['expected stderr inside a failing assertion suite', "Cannot find module '@capacitor/core'\nAssertionError: expected true received false\nTest Files 1 failed",
    replayed(11, { command: 'npm test', exitCode: 1 }), { verdict: 'needs_evidence', reason: 'mixed_test_failure_requires_probe' }],
  ...resourceWaits.map(row => [row.name, row.message, replayContext(row), { verdict: 'none', reason: 'normal_resource_wait' }] as [string, string, IncidentContext, Record<string, unknown>]),
  ...resourceWaits.map(row => [`${row.name} beside a real error`, `${row.message}\nENOSPC: no space left on device`, replayContext(row), { verdict: 'candidate', problem: { type: 'disk_space' } }] as [string, string, IncidentContext, Record<string, unknown>])
]
it.each(evidence)('gates %s on its execution evidence', (_, message, context, expected) => {
  expect(assessIncidentEvidence(message, context)).toMatchObject(expected)
})

it('does not treat ordinary task completion as verified recovery',async()=>{await link();db.exec("UPDATE tasks SET status='done' WHERE id='repair-o'");expect(incidentBlocked(db,'a')).toBe(true)})

it('does not allow JEV to create a second open incident with the same fingerprint',async()=>{await link();await link(observation('again'));expect(state('again')).toBe('needs_evidence');expect(openIncidents(db,'host-a')).toHaveLength(1)})

it('rejects invalid JEV matches',async()=>{const o=observation();enqueueObservation(db,o);await expect(decideIncident(db,o,create,decision('i999'))).rejects.toThrow('Invalid incident match')})

it('retains a genuine recurrence after cooldown but does not reopen the old event', async () => {
  const first = await link()
  close(first)
  db.prepare('UPDATE environment_incidents SET resolved_at=? WHERE id=?').run(Date.now() - 3600_000, first)
  const next = await link(observation('recurrence', 'b'))
  expect(next).toBeTruthy()
  expect(next).not.toBe(first)
  expect(openIncidents(db, 'host-a')).toHaveLength(1)
})

it('closes changed snapshots and rechecks edited evidence before linking', async () => {
  const first = await link()
  const item = observation('changed', 'b')
  enqueueObservation(db, item)
  const vote = vi.fn().mockResolvedValueOnce({ incident: 'environmental' })
    .mockImplementationOnce(async () => {
      db.prepare('UPDATE environment_incidents SET evidence=? WHERE id=?').run('Updated failure', first)
      return { match: 'i0' }
    }).mockResolvedValueOnce({ match: 'i0' })
  expect(await decideIncident(db, item, create, vote)).toBe(first)
  expect(vote).toHaveBeenCalledTimes(3)
  expect(vote.mock.calls[2][0].questions.match.criteria.i0.evidence).toBe('Updated failure')
  // A live SQLite reader from the first, short-circuited pass would block DDL.
  db.exec('CREATE TABLE cursor_check(value); DROP TABLE cursor_check')
})

it('keeps a changing snapshot pending and never narrows an overflowing match into i0', async () => {
  const first = await link()
  const item = observation('unstable', 'b')
  enqueueObservation(db, item)
  const vote = vi.fn().mockResolvedValueOnce({ incident: 'environmental' })
    .mockImplementation(async () => {
      db.prepare("UPDATE environment_incidents SET evidence=evidence || '!' WHERE id=?").run(first)
      return { match: 'i0' }
    })
  await expect(decideIncident(db, item, create, vote)).rejects.toThrow('Incident candidates changed')
  expect(vote).toHaveBeenCalledTimes(5)
  await expect(decideIncident(db, item, create, decision('i4294967296'))).rejects.toThrow('Invalid incident match')
  expect(state(item.id)).toBe('pending')
  expect(incidentBlocked(db, 'b')).toBe(false)
})
