// @vitest-environment node
import { CANVAS_REPLY_CHARS } from '@atelier-main/canvas-protocol-limits'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { migrateCanvas } from '@atelier-main/db/canvas'
import { initDb, getDb } from '@atelier-main/db'
import { loadExtensions } from '@atelier-main/extensions/loader'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { published, detail, list, publish, seedReviewTask, png, writeOutput, writeAttachment } from '@atelier-main/test-support/canvas-fixture'
import { dispatch } from '@atelier-main/handlers'
import { commentOnCanvas, replyOnCanvas, editCanvasMessage, dropCanvasItem, restoreCanvasItem } from '@atelier-main/canvas-threads'
import { drainCanvasReplies, recoverCanvasReplies, retryCanvasAgent, queueCanvasMessage } from '@atelier-main/canvas-agent'
import { canvasAssetPath, storeCanvasImage } from '@atelier-main/canvas-assets'
import { agentDir } from '@atelier-main/paths'
import { canvasHandlers } from '@atelier-main/canvas-handlers'
import { AccountUnavailable } from '@atelier-main/account-routing'
import { carryCanvases, canvasItemQuotes } from '@atelier-main/canvas-decision'
import { canvasItem } from '@atelier-main/canvas-store'
import type { CodexOptions } from '@atelier-main/codex'
import { requireExecution } from '@atelier-main/vault-execution'
import { fetchCredential, initializeCredentialVault, resetCredentialVaultForTests, saveCredential, setCredentialInjectionGuard } from '@atelier-main/credential-vault'
import type { TextVault } from '@atelier-main/sops-vault'
vi.mock('@atelier-main/codex', () => ({ runCodex: vi.fn(() => { throw new Error('Unexpected live runtime') }) }))
vi.mock('@atelier-main/task-complexity-queue', () => ({ taskComplexityPending: () => false, settleTaskComplexity: vi.fn(), recoverTaskComplexities: () => {}, recordTaskTitlePresentation: () => {} }))
const directory = mkdtempSync(join(tmpdir(), 'canvas-agent-'))
beforeAll(() => {
  vi.stubEnv('ATELIER_DATA', directory)
  // The host builds an explicit endpoint even for injected offline runners.
  vi.stubEnv('ATELIER_URL', 'http://127.0.0.1:1')
  const installed = join(directory, 'extensions', 'atelier-review-canvas')
  mkdirSync(installed, { recursive: true, mode: 0o700 })
  mkdirSync(join(installed, 'dist'), { recursive: true, mode: 0o700 })
  for (const name of ['package.json', 'index.cjs', 'dist/review-view.js', 'dist/review-view.css']) copyFileSync(new URL(`../${name}`, import.meta.url), join(installed, name))
  writeFileSync(join(directory, 'extensions.json'), JSON.stringify({ enabled: ['atelier-review-canvas'] }), { mode: 0o600 })
  // The checkout's canvas fixture installs a stand-in projection; this suite mounts the package's own.
  resetExtensionsForTest()
  loadExtensions(directory)
  initDb()
})
afterAll(() => { resetExtensionsForTest(); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }) })
const db = () => getDb().$client
const answer = (body = '說明', results: unknown[] = [{ id: 'answer', kind: 'answered', text: body }]) => ({ reply: JSON.stringify({ body, results }), sessionId: 'isolated-session', usage: null })
let seq = 0
async function fixture(body = '@agent 為什麼這樣？') {
  const seed = await published([{ title: 'Order', after: { text: 'Example' } }]), id = `thread-${++seq}`
  const post = () => commentOnCanvas({ id, messageId: `${id}-message`, itemId: `${id}-item`, canvasId: seed.canvasId, anchor: { pageId: seed.doc.pages[0].id, blockId: null, shape: { kind: 'page' } }, anchorRev: 1, body })
  return { ...seed, id, post }
}
it.each([
  ['audits a credential fetch after the CLI spawns', true],
  ['audits nothing when the CLI fails to launch', false]
])('scopes the canvas vault capability to one task turn and %s', async (_case, spawns) => {
  const f = await fixture(), projectId = `${f.taskId}-vault`
  // Reversible stand-in for sops; never a real secret.
  const scramble = (text: string) => Buffer.from(Buffer.from(text).map(byte => byte ^ 0x5a)).toString('base64')
  const vault: TextVault = {
    encrypt: async json => `fake:${scramble(json)}`,
    decrypt: async file => Buffer.from(Buffer.from(file.slice(5), 'base64').map(byte => byte ^ 0x5a)).toString()
  }
  db().prepare('INSERT INTO projects (id,name,created_at) VALUES (?,?,1)').run(projectId, 'Vault')
  db().prepare('UPDATE tasks SET project_id=? WHERE id=?').run(projectId, f.taskId)
  try {
    resetCredentialVaultForTests({ vault })
    setCredentialInjectionGuard({ owner: 'test' })
    await initializeCredentialVault()
    await saveCredential({ name: 'WIRED_TOKEN', scope: 'project', projectId, value: 'vault-wired-value-1' })
    f.post()
    let fetched: string | undefined
    const runner = vi.fn(async (options: CodexOptions) => {
      if (!spawns) throw new Error('launch unavailable')
      options.onSpawn?.(process.pid)
      fetched = (await fetchCredential(options.environment?.ATELIER_EXECUTION_TOKEN, 'WIRED_TOKEN')).value
      return answer()
    })
    await drainCanvasReplies(runner)
    const env = runner.mock.calls[0][0].environment!
    expect(env).not.toHaveProperty('WIRED_TOKEN')
    expect(env).not.toHaveProperty('ATELIER_SECRET_NAMES')
    expect(env.ATELIER_EXECUTION_TOKEN).toBeTruthy()
    expect(() => requireExecution(env.ATELIER_EXECUTION_TOKEN)).toThrow()
    expect(fetched).toBe(spawns ? 'vault-wired-value-1' : undefined)
    expect(db().prepare('SELECT name, outcome, execution_kind, task_id, project_id FROM credential_fetches').all())
      .toEqual(spawns ? [{ name: 'WIRED_TOKEN', outcome: 'issued', execution_kind: 'canvas', task_id: f.taskId, project_id: projectId }] : [])
  } finally {
    resetCredentialVaultForTests()
    db().exec('DELETE FROM credential_fetches; DELETE FROM credential_secrets')
    rmSync(join(directory, 'credential-vault'), { recursive: true, force: true })
  }
})

it('creates sessions only on mention, replays user delivery once, answers without inventing work and queues plain replies as work', async () => {
  const f = await fixture('這裡要改'); f.post()
  expect(db().prepare('SELECT * FROM canvas_sessions WHERE canvas_id=?').get(f.canvasId)).toBeUndefined()
  replyOnCanvas({ id: 'first-mention', itemId: null, threadId: f.id, body: '@agent 為什麼？' })
  const runner = vi.fn(async () => answer())
  await drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledOnce()
  const first = runner.mock.calls[0] as unknown as [CodexOptions]
  expect(first[0]).toMatchObject({ explicit: true, canvas: { mcpUrl: expect.stringContaining('http://127.0.0.1:') } })
  expect(first[0].continueSessionId).toBeUndefined()
  const read = await detail(f.canvasId)
  expect(read.threads[0].messages.at(-1)?.author.kind).toBe('agent')
  expect(read.threads[0].items.filter(item => item.state === 'open').map(item => item.text)).toEqual(['這裡要改'])
  f.post(); await drainCanvasReplies(runner); expect(runner).toHaveBeenCalledOnce()
})

it.each(['agent', 'owners', 'legacy', 'off', 'archived', 'same-time'] as const)('inherits the latest user reply recipients safely: %s', async mode => {
  const firstOwner = canvasOwner(`inherit-${mode}`), secondOwner = canvasOwner(`override-${mode}`)
  const f = await fixture(mode === 'owners' || mode === 'archived' ? `@inherit-${mode} @agent First` : '@agent First')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100000)
  try {
    f.post()
    if (mode === 'legacy') db().prepare("UPDATE canvas_reply_jobs SET responders='[]' WHERE thread_id=?").run(f.id)
    if (mode === 'archived') db().prepare("UPDATE owners SET status='archived' WHERE id=?").run(firstOwner)
    if (mode === 'off') process.env.ATELIER_CANVAS_AUTO_REPLY = 'off'
    clock.mockReturnValue(mode === 'same-time' ? 100000 : 100001)
    const next = { id: `${f.id}-aaa-follow`, itemId: `${f.id}-follow-item`, threadId: f.id, body: 'Continue' }
    replyOnCanvas(next); replyOnCanvas(next)
    const jobs = () => db().prepare('SELECT message_id,responders FROM canvas_reply_jobs WHERE thread_id=? ORDER BY created_at,id').all(f.id) as { message_id: string; responders: string }[]
    const inherited = jobs().find(job => job.message_id === next.id)
    if (mode === 'off') expect(inherited).toBeUndefined()
    else expect(JSON.parse(inherited!.responders).map((target: { handle: string }) => target.handle)).toEqual(mode === 'owners' ? [`inherit-${mode}`, 'agent'] : ['agent'])
    expect((await detail(f.canvasId)).threads[0].autoReply).toEqual(mode === 'off' ? [] : mode === 'owners' ? [`inherit-${mode}`, 'agent'] : ['agent'])
    delete process.env.ATELIER_CANVAS_AUTO_REPLY
    clock.mockReturnValue(mode === 'same-time' ? 100000 : 100002)
    replyOnCanvas({ id: `${f.id}-override`, itemId: `${f.id}-override-item`, threadId: f.id, body: `@override-${mode} Change responder` })
    clock.mockReturnValue(mode === 'same-time' ? 100000 : 100003)
    replyOnCanvas({ id: `${f.id}-last`, itemId: `${f.id}-last-item`, threadId: f.id, body: 'Continue again' })
    expect(JSON.parse(jobs().find(job => job.message_id === `${f.id}-last`)!.responders)).toEqual([expect.objectContaining({ ownerId: secondOwner, handle: `override-${mode}` })])
    // Recovery and overlapping drains preserve once-only delivery of inherited jobs.
    recoverCanvasReplies()
    const runner = vi.fn(async (options: CodexOptions) => {
      const { requests } = JSON.parse(options.prompt) as { requests: { messageId: string }[] }
      return requests.length === 1 ? answer() : { ...answer(), reply: JSON.stringify({ replies: requests.map(request => ({ messageId: request.messageId, body: 'Answer', results: [{ id: 'answer', kind: 'answered', text: 'Answer' }] })) }) }
    })
    await Promise.all([drainCanvasReplies(runner), drainCanvasReplies(runner)])
    expect(db().prepare("SELECT count(*) AS n FROM canvas_reply_jobs WHERE thread_id=? AND status!='done'").get(f.id)).toEqual({ n: mode === 'archived' ? 1 : 0 })
    const delivered = runner.mock.calls.length
    await drainCanvasReplies(runner)
    expect(runner).toHaveBeenCalledTimes(delivered)
  } finally { clock.mockRestore(); delete process.env.ATELIER_CANVAS_AUTO_REPLY }
})

it.each(['agent', 'related'] as const)('does not inherit across threads, from %s messages, or over an explicit inactive mention', async mode => {
  const f = await fixture(); f.post()
  const other = await fixture('No mention'); other.post()
  expect(db().prepare('SELECT 1 FROM canvas_reply_jobs WHERE thread_id=?').get(other.id)).toBeUndefined()
  const owner = canvasOwner('inactive-inheritance')
  db().prepare("UPDATE owners SET status='archived' WHERE id=?").run(owner)
  replyOnCanvas({ id: `${f.id}-inactive`, itemId: `${f.id}-inactive-item`, threadId: f.id, body: '@inactive-inheritance Only this recipient' })
  expect(db().prepare('SELECT 1 FROM canvas_reply_jobs WHERE message_id=?').get(`${f.id}-inactive`)).toBeUndefined()
  db().prepare("INSERT INTO canvas_messages (id,thread_id,author_kind,body,request,created_at) VALUES (?,?,'agent',?,'test',?)").run(`${f.id}-agent`, f.id, mode === 'agent' ? '@agent Loop' : 'Related request without a mention', Date.now() + 1)
  if (mode === 'related') db().prepare('INSERT INTO canvas_related_requests (message_id,canvas_id,item_id,source_message_id,outcome_id) VALUES (?,?,?,?,?)')
    .run(`${f.id}-agent`, f.canvasId, `${f.id}-item`, `${f.id}-message`, 'related')
  queueCanvasMessage(f.canvasId, `${f.id}-agent`, `${f.id}-item`)
  expect(db().prepare('SELECT 1 FROM canvas_reply_jobs WHERE message_id=?').get(`${f.id}-agent`)).toBeUndefined()
  await drainCanvasReplies(async () => answer())
})

it('gives each mentioned responder the captured inputs of the viewed revision’s producer', async () => {
  canvasOwner('catalog')
  const f = await fixture('@agent @catalog Explain the evidence')
  const snapshot = db().prepare('INSERT INTO workflow_stage_inputs (record_id,cwd,prompt,turn_prompt) VALUES (?,?,?,?)')
  snapshot.run(f.node('review-record'), '/old/checkout', 'Superseded producer prompt', 'Superseded turn')
  snapshot.run(f.previewRecordId, '/original/catalog-checkout', 'Original product research brief', 'Accepted turn instructions')
  db().prepare('UPDATE tasks SET notes=? WHERE id=?').run('Notes edited after publication', f.taskId)
  db().prepare(`INSERT INTO canvas_revisions (canvas_id,rev,doc,visit_id,record_id,sources,created_at)
    SELECT canvas_id,2,doc,visit_id,record_id,sources,created_at+1 FROM canvas_revisions WHERE canvas_id=? AND rev=1`).run(f.canvasId)
  db().prepare('UPDATE canvas_revisions SET record_id=? WHERE canvas_id=? AND rev=1').run(f.node('review-record'), f.canvasId)
  db().prepare('UPDATE canvases SET current_rev=2 WHERE id=?').run(f.canvasId)
  f.post()
  const prompts: string[] = []
  await drainCanvasReplies(async options => { prompts.push(options.prompt); return answer() })
  expect(prompts).toHaveLength(2)
  for (const prompt of prompts) {
    const { producerInputs } = JSON.parse(prompt)
    expect(producerInputs).toMatchObject({ recordId: f.previewRecordId })
    const supplied = JSON.stringify(producerInputs)
    for (const sent of ['Original product research brief', 'Accepted turn instructions', '/original/catalog-checkout']) expect(supplied).toContain(sent)
    for (const unrelated of ['Superseded producer prompt', 'Superseded turn', 'Notes edited after publication']) expect(supplied).not.toContain(unrelated)
  }
})

it('reconstructs legacy producer evidence from its host and completed work preceding that attempt', async () => {
  const f = await fixture()
  const other = await fixture()
  const projectId = `${f.taskId}-project`
  const checkout = mkdtempSync(join(directory, 'catalog-research-'))
  const interviews = writeAttachment('seller-interviews.md', 'Interview notes.')
  db().prepare('INSERT INTO projects (id,name,directory,created_at) VALUES (?,?,?,1)').run(projectId, 'Catalog research', checkout)
  db().prepare('UPDATE tasks SET project_id=?,notes=?,attachments=? WHERE id=?')
    .run(projectId, 'Investigate seller language', JSON.stringify([interviews]), f.taskId)
  db().prepare('UPDATE workflow_nodes SET goal=? WHERE id=?').run('Use shop terminology', f.node('preview'))
  db().prepare('UPDATE task_stage_records SET output=? WHERE id=?').run(JSON.stringify({ summary: 'Merchants call this a buying plan' }), f.node('review-record'))
  db().prepare('UPDATE task_stage_records SET output=? WHERE id=?').run(JSON.stringify({ summary: 'Foreign research is confidential' }), other.node('review-record'))
  db().prepare(`INSERT INTO task_stage_records (id, task_id, node_id, status, output, created_at, completed_at)
    SELECT ?, task_id, node_id, 'done', ?, created_at-1, completed_at+100 FROM task_stage_records WHERE id=?`)
    .run(`${f.taskId}-later`, JSON.stringify({ summary: 'Finding completed after the producer started' }), f.previewRecordId)
  db().prepare('INSERT INTO task_skill_texts (sha,text) VALUES (?,?)').run(f.taskId, 'Check terms with a merchant before publication.')
  db().prepare(`INSERT INTO task_record_skills (record_id,skill_id,slug,rev,sha,mode,position)
    VALUES (?,?,?,1,?,'required',0)`).run(f.previewRecordId, 'interviews', 'merchant-language', f.taskId)
  f.post()
  const runner = vi.fn(async (_options: CodexOptions) => answer())
  await drainCanvasReplies(runner)
  const { producerInputs } = JSON.parse(runner.mock.calls[0][0].prompt)
  expect(producerInputs).toMatchObject({ recordId: f.previewRecordId })
  const supplied = JSON.stringify(producerInputs)
  for (const evidence of ['Investigate seller language', interviews, checkout, 'Use shop terminology', 'Merchants call this a buying plan', 'Check terms with a merchant before publication.']) expect(supplied).toContain(evidence)
  expect(supplied).not.toContain('Foreign research is confidential')
  expect(supplied).not.toContain('Finding completed after the producer started')
})

it('omits producer inputs when a revision points to a record owned by a different task', async () => {
  const f = await fixture(), other = await fixture()
  db().prepare('UPDATE canvas_revisions SET record_id=? WHERE canvas_id=? AND rev=1').run(other.previewRecordId, f.canvasId)
  db().prepare('INSERT INTO workflow_stage_inputs (record_id,cwd,prompt,turn_prompt) VALUES (?,?,?,?)')
    .run(other.previewRecordId, '/other/checkout', 'Private other-task prompt', 'Private other-task turn')
  f.post()
  const runner = vi.fn(async (_options: CodexOptions) => answer())
  await drainCanvasReplies(runner)
  const prompt = runner.mock.calls[0][0].prompt
  expect(JSON.parse(prompt).producerInputs).toBeFalsy()
  expect(prompt).not.toContain('Private other-task')
})

it.each(['own', 'foreign'] as const)('checks the task identity before using a large %s legacy script input', async scope => {
  const f = await fixture('@catalog Explain these inputs')
  canvasOwner('catalog')
  db().prepare("UPDATE workflow_nodes SET assignee_type='script' WHERE id=?").run(f.node('preview'))
  const scriptDir = join(agentDir(), 'workflow-scripts', f.previewRecordId)
  mkdirSync(scriptDir, { recursive: true })
  const input = JSON.stringify({
    current: { recordId: f.previewRecordId }, task: { id: scope === 'own' ? f.taskId : 'foreign-task' },
    evidence: 'original script interview '.repeat(3000)
  })
  const sourcePath = join(scriptDir, 'context.json')
  writeFileSync(sourcePath, input)
  f.post()
  const runner = vi.fn(async (_options: CodexOptions) => answer())
  await drainCanvasReplies(runner)
  const { producerInputs } = JSON.parse(runner.mock.calls[0][0].prompt)
  expect(producerInputs.recordId).toBe(f.previewRecordId)
  if (scope === 'own') {
    expect(producerInputs.source).toBe('recorded-script-input')
    expect(readFileSync(producerInputs.prompt.attachment, 'utf8')).toBe(input)
  } else {
    expect(producerInputs.source).toContain('reconstructed')
    expect(JSON.stringify(producerInputs)).not.toContain(sourcePath)
    expect(JSON.stringify(producerInputs)).not.toContain('original script interview')
  }
})

it('distinguishes a captured resume turn from reconstructed context when the original prompt is missing', async () => {
  const f = await fixture()
  const turn = 'Resume only: verify the final chart.'
  db().prepare('INSERT INTO workflow_stage_inputs (record_id,cwd,prompt,turn_prompt) VALUES (?,?,?,?)')
    .run(f.previewRecordId, '/resume-checkout', '', turn)
  db().prepare('UPDATE tasks SET notes=? WHERE id=?').run('Available task notes', f.taskId)
  f.post()
  const runner = vi.fn(async (_options: CodexOptions) => answer())
  await drainCanvasReplies(runner)
  const { producerInputs } = JSON.parse(runner.mock.calls[0][0].prompt)
  expect(producerInputs).toMatchObject({ recordId: f.previewRecordId, turnPrompt: turn })
  expect(producerInputs.source).toContain('reconstructed')
  expect(producerInputs.prompt).toBeUndefined()
  expect(JSON.stringify(producerInputs.context)).toContain('Available task notes')
})
it('runs two canvases of one task independently and serializes turns within either canvas', async () => {
  const f = await fixture(); f.post()
  const other = `${f.canvasId}-second`
  db().prepare(`INSERT INTO canvases SELECT ?,host_kind,host_id,'other','Other',visit_id,current_rev,0,version,created_at,updated_at,kind FROM canvases WHERE id=?`).run(other, f.canvasId)
  db().prepare('INSERT INTO canvas_revisions SELECT ?,rev,doc,visit_id,record_id,sources,created_at FROM canvas_revisions WHERE canvas_id=?').run(other, f.canvasId)
  commentOnCanvas({ id: 'second-thread', messageId: 'second-message', itemId: 'second-item', canvasId: other, anchor: { pageId: f.doc.pages[0].id, blockId: null, shape: { kind: 'page' } }, anchorRev: 1, body: '@agent 第二張？' })
  const pending: Array<() => void> = [], seen: CodexOptions[] = []
  const runner = vi.fn((options: CodexOptions) => new Promise<ReturnType<typeof answer>>(resolve => { seen.push(options); pending.push(() => resolve(answer('各自回答'))) }))
  const running = drainCanvasReplies(runner)
  await vi.waitFor(() => expect(pending).toHaveLength(2))
  replyOnCanvas({ id: 'next-message', itemId: 'next-item', threadId: 'second-thread', body: '@agent 再解釋' })
  expect(seen.every(options => !options.continueSessionId)).toBe(true)
  pending[1]()
  await vi.waitFor(() => expect(seen).toHaveLength(3))
  expect((await detail(f.canvasId)).threads[0].messages).toHaveLength(1)
  pending[0](); pending[2]()
  await running
  expect(seen[2].continueSessionId).toBe('isolated-session')
  expect((await detail(other)).threads[0].messages).toHaveLength(4)
})
it('recovery revokes an interrupted turn and retries its durable message exactly once', async () => {
  const f = await fixture(); f.post()
  db().prepare("UPDATE canvas_reply_jobs SET status='running',token_hash='old' WHERE canvas_id=?").run(f.canvasId)
  db().prepare("UPDATE canvas_sessions SET session_id='old-session' WHERE canvas_id=?").run(f.canvasId)
  recoverCanvasReplies()
  const runner = vi.fn(async (options: CodexOptions) => { expect(options.continueSessionId).toBeUndefined(); return answer() })
  await drainCanvasReplies(runner); recoverCanvasReplies(); await drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledOnce()
  expect((await detail(f.canvasId)).threads[0].messages).toHaveLength(2)
})
it('carries running original words on decision and refuses the late reply', async () => {
  const f = await fixture(); f.post()
  let finish!: (value: ReturnType<typeof answer>) => void
  const running = drainCanvasReplies(() => new Promise(resolve => { finish = resolve }))
  await vi.waitFor(() => expect(finish).toBeDefined())
  const carried = carryCanvases(f.taskId, f.visitId, { revisions: { [f.canvasId]: 1 }, items: [`${f.id}-item`] })!
  expect('refusal' in carried).toBe(false)
  if ('refusal' in carried) throw new Error('unexpected refusal')
  expect(carried.output({}).feedback).toContain('@agent 為什麼這樣？')
  db().transaction(() => carried.send())()
  finish(answer('late')); await running
  expect((await detail(f.canvasId)).threads[0].messages).toHaveLength(1)
  expect(db().prepare('SELECT status,token_hash FROM canvas_reply_jobs WHERE message_id=?').get(`${f.id}-message`)).toEqual({ status: 'canceled', token_hash: null })
})
it.each([
  1
])('rejects an oversized whole turn of %s replies without consuming user words, then retries', async count => {
  const f = await fixture(); f.post()
  if (count === 2) replyOnCanvas({ id: 'oversized-second', itemId: null, threadId: f.id, body: '@agent 第二句' })
  const before = await detail(f.canvasId)
  const respond = (options: CodexOptions) => {
    const requests = JSON.parse(options.prompt).requests as Array<{ messageId: string }>
    return requests.length === 1 ? answer() : { ...answer(), reply: JSON.stringify({ replies: requests.map(request => ({
      messageId: request.messageId, ...JSON.parse(answer().reply)
    })) }) }
  }
  await drainCanvasReplies(async options => ({ ...respond(options), reply: respond(options).reply.padEnd(CANVAS_REPLY_CHARS + 1, ' ') }))
  const failed = await detail(f.canvasId)
  expect(failed.threads[0].messages).toEqual(before.threads[0].messages)
  expect(failed.threads[0].items.map(item => [item.text, item.state])).toEqual(before.threads[0].items.map(item => [item.text, 'open']))
  expect(failed.doc).toEqual(before.doc)
  retryCanvasAgent({ threadId: f.id })
  await drainCanvasReplies(async options => respond(options))
  const recovered = await detail(f.canvasId)
  expect(recovered.threads[0].messages.filter(message => message.author.kind === 'agent')).toHaveLength(count)
  expect(recovered.threads[0].items.every(item => item.handledByAgent)).toBe(true)
})

it('pins the declared answer node runtime and instructions without inheriting the producer account', async () => {
  const f = await fixture()
  db().prepare("UPDATE workflow_nodes SET model='gpt-6.1-sol',role='Answer role',goal='Answer goal' WHERE id=?").run(f.node('dev'))
  db().prepare("UPDATE task_stage_records SET lane='codex2' WHERE id=?").run(f.previewRecordId)
  db().prepare('INSERT INTO workflow_node_canvas (node_id,key,answer_node_id,gate) SELECT ?,key,?,0 FROM canvases WHERE id=?')
    .run(f.node('preview'), f.node('dev'), f.canvasId)
  f.post()
  const seen: CodexOptions[] = []
  await drainCanvasReplies(async options => { seen.push(options); return answer() })
  expect(seen[0]).toMatchObject({ model: 'gpt-6.1-sol' })
  expect(seen[0].pinned).toBeUndefined()
  expect(JSON.parse(seen[0].prompt).roleContext).toBe('Answer role\nAnswer goal')
  expect(db().prepare('SELECT runtime,model,lane FROM canvas_sessions WHERE canvas_id=?').get(f.canvasId))
    .toEqual({ runtime: 'codex', model: 'gpt-6.1-sol', lane: null })
  db().prepare("UPDATE workflow_nodes SET assignee_type='claude',model=NULL,goal='Changed goal' WHERE id=?").run(f.node('dev'))
  replyOnCanvas({ id: 'declared-answer-next', itemId: 'declared-answer-next-item', threadId: f.id, body: '@agent 再說明' })
  await drainCanvasReplies(async options => { seen.push(options); return answer() })
  expect(seen[1]).toMatchObject({ model: 'gpt-6.1-sol', continueSessionId: 'isolated-session' })
  expect(JSON.parse(seen[1].prompt).roleContext).toBe('Answer role\nAnswer goal')
})

it('rebuilds an unavailable account cleanly and carries only the successful session usage baseline', async () => {
  const f = await fixture(); f.post()
  const total = { inputTokens: 100, cachedInputTokens: 50, outputTokens: 10, reasoningTokens: 0 }
  await drainCanvasReplies(async options => { options.onAccount?.('codex1'); return { ...answer(), usage: total } })
  replyOnCanvas({ id: 'unavailable-next', itemId: null, threadId: f.id, body: '@agent 繼續' })
  const seen: CodexOptions[] = []
  await drainCanvasReplies(async options => {
    seen.push(options)
    if (seen.length === 1) throw new AccountUnavailable('Unavailable account')
    options.onAccount?.('codex2'); return answer()
  })
  expect(seen).toHaveLength(2)
  expect(seen[0]).toMatchObject({ pinned: 'codex1', continueSessionId: 'isolated-session', usageBaseline: total })
  expect(seen[1].pinned).toBeUndefined(); expect(seen[1].continueSessionId).toBeUndefined(); expect(seen[1].usageBaseline).toBeUndefined()
  expect(db().prepare('SELECT lane,generation FROM canvas_sessions WHERE canvas_id=?').get(f.canvasId)).toEqual({ lane: 'codex2', generation: 2 })
  expect((await detail(f.canvasId)).threads[0].messages.filter(message => message.author.kind === 'agent')).toHaveLength(2)
})

it('revokes one item within a batch without dropping the other reply', async () => {
  const f = await fixture(); f.post()
  replyOnCanvas({ id: 'partial-second', itemId: 'partial-second-item', threadId: f.id, body: '@agent 第二則' })
  await drainCanvasReplies(async () => {
    dropCanvasItem({ itemId: `${f.id}-item` })
    return { ...answer(), reply: JSON.stringify({ replies: [
      { messageId: `${f.id}-message`, body: 'Revoked', results: [{ id: 'one', kind: 'answered', text: 'Revoked' }] },
      { messageId: 'partial-second', body: 'Retained', results: [{ id: 'two', kind: 'answered', text: 'Retained' }] }
    ] }) }
  })
  expect((await detail(f.canvasId)).threads[0].messages.filter(message => message.author.kind === 'agent').map(message => message.body)).toEqual(['Retained'])
  expect(db().prepare('SELECT COUNT(*) AS n FROM canvas_reply_jobs WHERE canvas_id=? AND token_hash IS NOT NULL').get(f.canvasId)).toEqual({ n: 0 })
})

it('queues a host-authorized cross-canvas request once only after the user selects it', async () => {
  const f = await fixture(); f.post()
  const other = `${f.canvasId}-related`
  db().prepare(`INSERT INTO canvases SELECT ?,host_kind,host_id,'related','Related',visit_id,current_rev,0,version,created_at,updated_at,kind FROM canvases WHERE id=?`).run(other, f.canvasId)
  db().prepare('INSERT INTO canvas_revisions SELECT ?,rev,doc,visit_id,record_id,sources,created_at FROM canvas_revisions WHERE canvas_id=?').run(other, f.canvasId)
  await drainCanvasReplies(async () => answer('Also related', [{ id: 'also', kind: 'answered', text: 'Also related', related: [{ canvasId: other, pageId: f.doc.pages[0].id, text: 'Explain the related content' }] }]))
  expect(db().prepare('SELECT COUNT(*) AS n FROM canvas_reply_jobs WHERE canvas_id=?').get(other)).toEqual({ n: 0 })
  const choice = { messageId: `agent:${f.id}-message`, outcomeId: 'also', choice: '一併處理' }
  canvasHandlers['canvas.resolveOutcome'](choice); canvasHandlers['canvas.resolveOutcome'](choice)
  const runner = vi.fn(async () => answer('Related answer'))
  await drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledOnce()
  const related = (await detail(other)).threads[0]
  expect(related.messages).toHaveLength(2)
  expect(related.messages[0].author.kind).toBe('agent')
  expect(related.messages[0].body).toContain('使用者選擇一併處理')
  expect(related.messages[1].body).toBe('Related answer')
})

it.each([
  true
])('attaches only this canvas images with page/comment mappings on first and resumed turns (saved crop=%s)', async crop => {
  const pageBytes = png(41), cropBytes = png(42), otherBytes = png(43), nextBytes = png(44)
  const f = await published([{ title: 'Catalog', after: { text: 'Catalog', screenshot: writeOutput('catalog.png', pageBytes) } }])
  const page = f.doc.pages[0], id = `images-${++seq}`
  const other = `${f.canvasId}-private`, otherImage = storeCanvasImage(f.taskId, otherBytes)!
  const otherDoc = { pages: [{ ...page, blocks: [{ id: 'after', nature: 'evidence', image: otherImage }] }] }
  db().prepare("INSERT INTO canvases SELECT ?,host_kind,host_id,'private','Private',visit_id,current_rev,0,version,created_at,updated_at,kind FROM canvases WHERE id=?").run(other, f.canvasId)
  db().prepare('INSERT INTO canvas_revisions SELECT ?,rev,?,visit_id,record_id,sources,created_at FROM canvas_revisions WHERE canvas_id=?').run(other, JSON.stringify(otherDoc), f.canvasId)
  const shape = { kind: 'region' as const, rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }
  commentOnCanvas({ id, messageId: `${id}-message`, itemId: `${id}-item`, canvasId: f.canvasId,
    anchor: { pageId: page.id, blockId: 'after', shape }, anchorRev: 1, body: '@agent Explain this region',
    cropPath: crop ? writeAttachment('catalog-region.png', cropBytes) : null })
  const files: string[] = []
  for (const resumed of [false, true]) {
    if (resumed) {
      const nextImage = storeCanvasImage(f.taskId, nextBytes)!
      const nextDoc = { pages: [{ ...page, blocks: [{ id: 'after', nature: 'evidence', image: nextImage }] }] }
      db().prepare('INSERT INTO canvas_revisions SELECT canvas_id,2,?,visit_id,record_id,sources,created_at FROM canvas_revisions WHERE canvas_id=? AND rev=1').run(JSON.stringify(nextDoc), f.canvasId)
      db().prepare('UPDATE canvases SET current_rev=2 WHERE id=?').run(f.canvasId)
      replyOnCanvas({ id: `${id}-next`, itemId: `${id}-next-item`, threadId: id, body: '@agent Explain again' })
    }
    const runner = vi.fn(async (options: CodexOptions) => {
      expect(options.canvas?.mcpUrl).toBeTruthy()
      expect(options.continueSessionId).toBe(resumed ? 'isolated-session' : undefined)
      const images = options.images!.map(file => readFileSync(file)); files.push(...options.images!)
      expect(images).toEqual(resumed ? [nextBytes, ...(crop ? [cropBytes] : []), pageBytes] : [pageBytes, ...(crop ? [cropBytes] : [])])
      expect(images.some(bytes => bytes.equals(otherBytes))).toBe(false)
      const input = JSON.parse(options.prompt)
      const refs = input.imageAttachments.references
      expect(refs.every((ref: { canvasId: string }) => ref.canvasId === f.canvasId)).toBe(true)
      expect(refs).toContainEqual({ attachment: 1, path: options.images![0], canvasId: f.canvasId, pageId: page.id, blockId: 'after', revision: resumed ? 2 : 1, kind: 'page-image' })
      const original = refs.find((ref: { kind: string }) => ref.kind === 'comment-image')
      expect(original).toMatchObject({ canvasId: f.canvasId, pageId: page.id, blockId: 'after', revision: 1, threadId: id, shape,
        messageIds: expect.arrayContaining([`${id}-message`, ...(resumed ? [`${id}-next`] : [])]) })
      expect(images[original.attachment - 1]).toEqual(pageBytes)
      const saved = refs.find((ref: { kind: string }) => ref.kind === 'comment-crop')
      if (crop) { expect(saved.threadId).toBe(id); expect(images[saved.attachment - 1]).toEqual(cropBytes) }
      else expect(saved).toBeUndefined()
      return answer()
    })
    await drainCanvasReplies(runner)
    expect(runner).toHaveBeenCalledOnce()
    // The host catches runner failures. Surface assertions from inside the callback.
    await runner.mock.results[0].value
  }
  expect(files.every(file => !existsSync(file))).toBe(true)
})

async function sourceFixture(body = '@agent 把標題改成建立') {
  const f = await fixture(body)
  const doc = structuredClone(f.doc)
  doc.pages[0].blocks[0].nature = 'source'
  doc.pages.push({ id: 'other-page', title: 'Other page', blocks: [{ id: 'text', nature: 'source', text: 'Untouched' }] })
  db().prepare('UPDATE canvas_revisions SET doc=? WHERE canvas_id=? AND rev=1').run(JSON.stringify(doc), f.canvasId)
  return { ...f, doc }
}
function editAnswer(f: Awaited<ReturnType<typeof sourceFixture>>, text = 'Create', extra: Record<string, unknown> = {}) {
  const page = structuredClone(f.doc.pages[0]); page.title = text
  return { ...answer(), reply: JSON.stringify({ body: '已改好', results: [{ id: 'changed', kind: 'applied', text: '已改標題' }],
    edits: [{ pageId: page.id, expectedVersion: 1, page }], ...extra }) }
}
it.each(['valid', 'invalid'] as const)('corrects a fresh reply with a page id as decision scope once when the second reply is %s', async second => {
  const original = '@agent 1. 本頁 Brief 改稱「選品需求」'
  const f = await sourceFixture(original); f.post()
  const messageId = `${f.id}-message`
  const decision = { text: '本頁改稱「選品需求」', messageId }
  const invalid = editAnswer(f, '選品需求', { decisions: [{ ...decision, scope: 'screen-02' }] })
  const corrected = editAnswer(f, '選品需求', { decisions: [{ ...decision, scope: 'canvas' }] })
  const runner = vi.fn(async (_options: CodexOptions) => invalid)
    .mockResolvedValueOnce(invalid).mockResolvedValueOnce(second === 'valid' ? corrected : invalid)
  await drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledTimes(2)
  const [initial, retry] = runner.mock.calls.map(([options]) => JSON.parse(options.prompt))
  expect(initial.correction).toBeUndefined()
  expect(initial.requests).toEqual([{ messageId, threadId: f.id, message: original, appliedEdits: [] }])
  expect(retry.requests).toEqual(initial.requests)
  expect(initial.pageVersions).toEqual({ [f.doc.pages[0].id]: 1, 'other-page': 1 })
  expect(retry.pageVersions).toEqual(initial.pageVersions)
  expect(retry.correction.validationError).toMatch(/範圍/)
  expect(retry.decisionContract.scope.enum).toEqual(expect.arrayContaining(['canvas', 'task']))
  const read = await detail(f.canvasId)
  if (second === 'valid') {
    expect(read.threads[0].messages.map(message => message.body)).toEqual([original, '已改好'])
    expect(read.decisions).toEqual([expect.objectContaining({ ...decision, quote: original, scope: 'canvas' })])
    expect(read.pageVersions).toEqual({ [f.doc.pages[0].id]: 2, 'other-page': 1 })
    expect(read.edits).toHaveLength(1)
  } else {
    expect(read.threads[0].agent).toMatchObject({ status: 'failed', error: retry.correction.validationError })
    expect(read.threads[0].messages.map(message => message.body)).toEqual([original])
    expect(read.threads[0].items[0]).toMatchObject({ text: original, state: 'open' })
    expect(read.decisions).toEqual([])
    expect(read.edits).toEqual([])
    expect(read.pageVersions).toEqual(initial.pageVersions)
  }
})
it.each(['missing', 'wrong-location', 'pending', 'text-only', 'new-image'] as const)(
  'verifies the visible image or its outstanding work before accepting edits on an illustrated page: %s', async mode => {
    const body = mode === 'text-only' ? '@agent 只改圖說，圖不用改' : '@agent 本頁 Brief 改稱選品需求'
    const f = await sourceFixture(body)
    const page = f.doc.pages[0]
    const image = storeCanvasImage(f.taskId, png(42))!
    page.blocks.push({ id: 'mockup', nature: 'evidence', image })
    db().prepare('UPDATE canvas_revisions SET doc=? WHERE canvas_id=? AND rev=1').run(JSON.stringify(f.doc), f.canvasId)
    f.post()
    const reply = JSON.parse(editAnswer(f, '選品需求').reply)
    if (mode === 'pending' || mode === 'wrong-location') reply.results.push({
      id: 'render', kind: 'item', text: '更新畫面圖中的 Brief 用詞',
      locations: [mode === 'pending' ? `${page.id}/mockup` : 'another-page/mockup']
    })
    if (mode === 'text-only') reply.edits[0].textOnly = true
    if (mode === 'new-image') reply.edits[0].page.blocks.unshift({ id: 'new-design', nature: 'source', imageData: png(43).toString('base64') })
    const runner = vi.fn(async () => ({ ...answer(), reply: JSON.stringify(reply) }))
    await drainCanvasReplies(runner)
    const read = await detail(f.canvasId)
    if (mode === 'missing' || mode === 'wrong-location') {
      expect(runner).toHaveBeenCalledTimes(2)
      expect(read.canvas.rev).toBe(1)
      expect(read.threads[0].agent?.error).toContain('修正版圖片')
      expect(read.threads[0].items[0].state).toBe('open')
    } else {
      expect(runner).toHaveBeenCalledOnce()
      expect(read.canvas.rev).toBe(2)
      expect(read.doc.pages[0].blocks.at(-1)?.image).toEqual(image)
      expect(read.threads[0].items.filter(item => item.state === 'open')).toHaveLength(mode === 'pending' ? 1 : 0)
    }
  }
)
it('edits a Claude-produced source through its declared Codex answer node', async () => {
  const page = { id: 'design-page', title: 'Before', blocks: [{ id: 'body', nature: 'source', text: 'Design' }] }
  const f = seedReviewTask([], { output: { canvasSources: [{ key: 'design-01', title: 'Design', pages: [page] }] } })
  const answerNode = await dispatch('workflow.nodeCreate', { workflowId: f.taskId, name: 'Canvas replies', kind: 'stage',
    assigneeType: 'codex', modelTier: 'main', role: 'Canvas editor', goal: 'Answer comments and edit this source canvas using its structured protocol.' }) as { id: string }
  await dispatch('workflow.nodeUpdate', { id: f.node('preview'), assigneeType: 'claude', modelTier: 'main',
    canvases: Array.from({ length: 20 }, (_, i) => ({ key: `design-${String(i + 1).padStart(2, '0')}`, answerNodeId: answerNode.id, gate: false })) })
  await publish(f.taskId)
  const canvas = (await list(f.taskId)).canvases.find(canvas => canvas.key === 'design-01')!
  commentOnCanvas({ id: 'configured-source-thread', messageId: 'configured-source-message', itemId: 'configured-source-item',
    canvasId: canvas.id, anchor: { pageId: page.id, blockId: null, shape: { kind: 'page' } }, anchorRev: 1, body: '@agent 改標題' })
  const runner = vi.fn(async (options: CodexOptions) => {
    expect(options.continueSessionId).toBeUndefined()
    expect(options.pinned).toBeUndefined()
    expect(JSON.parse(options.prompt).pageVersions[page.id]).toBe(1)
    return { ...answer(), reply: JSON.stringify({ body: '已改標題', results: [{ id: 'applied', kind: 'applied', text: '已改標題' }],
      edits: [{ pageId: page.id, expectedVersion: 1, page: { ...page, title: 'After' } }] }) }
  })
  await drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledOnce()
  const read = await detail(canvas.id)
  expect(read.doc.pages[0].title).toBe('After')
  expect(read.edits![0]).toMatchObject({ before: page, after: { ...page, title: 'After' } })
  expect(read.threads[0].items[0]).toMatchObject({ state: 'dropped', handledByAgent: true, text: '@agent 改標題' })
  expect(db().prepare('SELECT runtime,session_id FROM canvas_sessions WHERE canvas_id=?').get(canvas.id))
    .toEqual({ runtime: 'codex', session_id: 'isolated-session' })
})
it('commits a source edit and its reply atomically, restores idempotently, and preserves original words and decisions', async () => {
  const f = await sourceFixture(); f.post()
  await drainCanvasReplies(async options => {
    expect(JSON.parse(options.prompt).pageVersions[f.doc.pages[0].id]).toBe(1)
    return editAnswer(f, 'Create', { decisions: [{ text: 'Use create for new actions', messageId: `${f.id}-message`, scope: 'task' }] })
  })
  const read = await detail(f.canvasId), edit = read.edits![0]
  expect(read.doc.pages[0].title).toBe('Create')
  expect(read.pageVersions).toEqual({ [f.doc.pages[0].id]: 2, 'other-page': 1 })
  expect(read.threads[0].messages[1].results![0]).toMatchObject({ kind: 'applied', editIds: [edit.id] })
  expect(edit).toMatchObject({ before: f.doc.pages[0], after: read.doc.pages[0], rev: 2 })
  const input = { id: 'restore-source', canvasId: f.canvasId, editId: edit.id, expectedVersion: 2 }
  expect(canvasHandlers['canvas.restoreEdit'](input)).toEqual({ ok: true })
  expect(canvasHandlers['canvas.restoreEdit'](input)).toEqual({ ok: true })
  const restored = await detail(f.canvasId)
  expect(restored.doc).toEqual(f.doc)
  expect(restored.canvas.rev).toBe(3)
  expect(restored.pageVersions![f.doc.pages[0].id]).toBe(3)
  expect(restored.threads).toEqual(read.threads)
  expect(restored.decisions).toEqual(read.decisions)
  expect(restored.edits![0].restoredBy).toBe(input.id)
  expect(() => canvasHandlers['canvas.restoreEdit']({ ...input, expectedVersion: 3 })).toThrow('識別碼')
  expect(carryCanvases(f.taskId, f.visitId, { revisions: { [f.canvasId]: 2 }, items: [] })).toHaveProperty('refusal')
})
it.each(['stale', 'evidence', 'foreign-page', 'foreign-image', 'partial', 'missing-version'] as const)('refuses invalid source changes without consuming original words: %s', async mode => {
  const f = await sourceFixture(); f.post()
  const payload = JSON.parse(editAnswer(f).reply)
  if (mode === 'stale') payload.edits[0].expectedVersion = 999
  if (mode === 'evidence') {
    const doc = structuredClone(f.doc); doc.pages[0].blocks[0].nature = 'evidence'
    db().prepare('UPDATE canvas_revisions SET doc=? WHERE canvas_id=?').run(JSON.stringify(doc), f.canvasId)
  }
  if (mode === 'foreign-page') { payload.edits[0].pageId = 'foreign-page'; payload.edits[0].page.id = 'foreign-page' }
  if (mode === 'foreign-image') payload.edits[0].page.blocks[0].image = { sha256: 'f'.repeat(64) }
  if (mode === 'partial') payload.edits.push({ pageId: 'missing', expectedVersion: 1, page: { id: 'missing', title: 'Missing', blocks: [{ id: 'b', nature: 'source', text: 'Bad' }] } })
  if (mode === 'missing-version') delete payload.edits[0].expectedVersion
  await drainCanvasReplies(async () => ({ ...answer(), reply: JSON.stringify(payload) }))
  const read = await detail(f.canvasId)
  expect(read.canvas.rev).toBe(1); expect(read.edits).toEqual([])
  expect(read.threads[0].messages).toHaveLength(1)
  expect(read.threads[0].items[0]).toMatchObject({ state: 'open', text: '@agent 把標題改成建立' })
})
it('keeps concurrent-page writes independent, and rejects stale undo and writes after an ABA restore', async () => {
  const f = await sourceFixture(); f.post()
  await drainCanvasReplies(async () => editAnswer(f))
  const first = await detail(f.canvasId), edit = first.edits![0]
  replyOnCanvas({ id: 'next-edit', itemId: 'next-edit-item', threadId: f.id, body: '@agent 另一頁' })
  const other = { ...first.doc.pages[1], title: 'Changed separately' }
  await drainCanvasReplies(async () => editAnswer(f, 'ignored', { edits: [{ pageId: other.id, expectedVersion: 1, page: other }] }))
  expect((await detail(f.canvasId)).pageVersions).toEqual({ [f.doc.pages[0].id]: 2, 'other-page': 3 })
  expect(() => canvasHandlers['canvas.restoreEdit']({ id: 'wrong-version', canvasId: f.canvasId, editId: edit.id, expectedVersion: 1 })).toThrow('更新')
  canvasHandlers['canvas.restoreEdit']({ id: 'undo-independent', canvasId: f.canvasId, editId: edit.id, expectedVersion: 2 })
  const restored = await detail(f.canvasId)
  expect(restored.doc.pages[1].title).toBe(other.title)
  expect(restored.pageVersions![f.doc.pages[0].id]).toBe(4)
  replyOnCanvas({ id: 'aba-edit', itemId: 'aba-edit-item', threadId: f.id, body: '@agent 改第一頁' })
  await drainCanvasReplies(async () => editAnswer(f))
  expect((await detail(f.canvasId)).doc.pages[0].title).toBe(f.doc.pages[0].title)
})

it('updates the existing picture block over MCP before the prose reply and reuses its durable receipt after a failed turn', async () => {
  const oldImage = writeOutput('previous-mockup.png', png(31))
  const replacement = join(directory, 'generated-mockup.png')
  writeFileSync(replacement, png(32))
  const page = { id: 'mockup-page', title: 'Before', blocks: [{ id: 'mockup', nature: 'evidence', imagePath: oldImage }] }
  const f = seedReviewTask([], { output: { canvasSources: [{ key: 'mockup', title: 'Design', pages: [page] }] } })
  await publish(f.taskId)
  const canvas = (await list(f.taskId)).canvases.find(entry => entry.key === 'mockup')!
  const messageId = 'in-place-mockup-message', threadId = 'in-place-mockup-thread'
  commentOnCanvas({ id: threadId, messageId, itemId: 'in-place-mockup-item', canvasId: canvas.id,
    anchor: { pageId: page.id, blockId: 'mockup', shape: { kind: 'point', x: 0.5, y: 0.5 } }, anchorRev: 1, body: '@agent 更新原圖' })
  const first = await detail(canvas.id)
  expect(first.doc.pages[0].blocks[0].image?.sha256).toBeTruthy()
  let editId: string | undefined
  let attempts = 0
  const patch = { messageId, pageId: page.id, expectedVersion: 1, title: 'After', blocks: [{ id: 'mockup', imagePath: replacement }] }
  const call = async (options: CodexOptions, name: string, args: Record<string, unknown>) => {
    const response = await fetch(options.canvas!.mcpUrl!, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
    return (await response.json()).result
  }
  const runner = async (options: CodexOptions) => {
    attempts++
    expect((await call(options, 'read_page', { pageId: page.id, messageId })).structuredContent.version).toBe(attempts === 1 ? 1 : 2)
    const receipt = await call(options, 'edit_page', patch)
    expect(receipt.structuredContent).toMatchObject({ pageId: page.id, version: 2 })
    const current = await detail(canvas.id)
    expect(current.doc.pages[0].id).toBe(page.id)
    expect(current.doc.pages[0].blocks.map(block => block.id)).toEqual(['mockup'])
    expect(current.doc.pages[0].blocks[0].image?.sha256).not.toBe(first.doc.pages[0].blocks[0].image?.sha256)
    expect(current.threads[0].messages).toHaveLength(1)
    if (attempts === 1) {
      editId = receipt.structuredContent.editId
      throw new Error('Runtime exited after publishing the edit')
    }
    expect(receipt.structuredContent.editId).toBe(editId)
    expect(JSON.parse(options.prompt).requests[0].appliedEdits).toMatchObject([{ id: editId, version: 2 }])
    return { reply: '已在原頁換上新圖。', sessionId: 'new-runtime', usage: null }
  }
  await drainCanvasReplies(runner)
  const interrupted = await detail(canvas.id)
  expect(interrupted.canvas.rev).toBe(2)
  expect(interrupted.threads[0].agent?.status).toBe('failed')
  retryCanvasAgent({ threadId })
  await drainCanvasReplies(runner)
  expect(attempts).toBe(2)
  const current = await detail(canvas.id)
  expect(current.canvas.rev).toBe(2)
  expect(current.edits).toHaveLength(1)
  expect(current.threads[0].messages[1]).toMatchObject({ body: '已在原頁換上新圖。', results: [{ kind: 'applied', editIds: [editId] }] })
  expect(current.threads[0].anchor).toEqual(first.threads[0].anchor)
  expect(current.edits![0].before).toEqual(first.doc.pages[0])
  const image = current.doc.pages[0].blocks[0].image!
  expect(await canvasHandlers['canvas.asset']({ canvasId: canvas.id, sha256: image.sha256, size: 'full' })).toMatchObject({ dataBase64: png(32).toString('base64') })
  canvasHandlers['canvas.restoreEdit']({ id: 'undo-in-place-picture', canvasId: canvas.id, editId: editId!, expectedVersion: 2 })
  expect((await detail(canvas.id)).doc.pages[0]).toEqual(first.doc.pages[0])
})

it('rejects an invented newer page version that this agent turn never read', async () => {
  const f = await sourceFixture(); f.post()
  await drainCanvasReplies(async () => {
    const doc = structuredClone(f.doc); doc.pages[0].title = 'Newer host content'
    db().prepare(`INSERT INTO canvas_revisions (canvas_id,rev,doc,visit_id,record_id,sources,created_at)
      SELECT canvas_id,2,?,visit_id,record_id,sources,created_at+1 FROM canvas_revisions WHERE canvas_id=? AND rev=1`).run(JSON.stringify(doc), f.canvasId)
    db().prepare('UPDATE canvases SET current_rev=2 WHERE id=?').run(f.canvasId)
    const payload = JSON.parse(editAnswer(f).reply); payload.edits[0].expectedVersion = 2
    return { ...answer(), reply: JSON.stringify(payload) }
  })
  const read = await detail(f.canvasId)
  expect(read.doc.pages[0].title).toBe('Newer host content')
  expect(read.edits).toEqual([])
  expect(read.threads[0].items[0].state).toBe('open')
})

function canvasOwner(handle: string) {
  const id = `canvas-owner-${handle}`
  db().prepare(`INSERT OR IGNORE INTO owners (id,handle,name,persona,conversation_id,created_at,updated_at,vendor)
    VALUES (?,?,?,?,?,1,1,'claude')`).run(id, handle, `Owner ${handle}`, `Expertise ${handle}`, `${id}-chat`)
  return id
}
it.each([
  'chat'
])('answers all mentioned owners in the %s thread without sharing the canvas session, and returns choices to their owner', async hostKind => {
  const firstId = canvasOwner('market'), secondId = canvasOwner('editor')
  const body = '@market @agent @editor compare these proposals'
  const conversationId = `proposal-chat-${++seq}`
  const f = hostKind === 'task' ? await fixture(body) : (() => {
    db().prepare('INSERT INTO conversations (id,title,created_at,updated_at) VALUES (?,?,1,1)').run(conversationId, 'Weekend proposal')
    const published = canvasHandlers['canvas.publish']({ id: `publication-${seq}`, host: { kind: 'chat', id: conversationId }, expectedRev: 0,
      source: { key: 'weekend', title: '週末讀書會提案', pages: [{ id: 'plan', title: '先試一場', blocks: [{ id: 'description', nature: 'source', text: '每週三小時，先辦小型讀書會。' }] }] },
      proposals: [{ id: 'audience', title: '先邀誰參加', options: [{ id: 'artists', label: '藝術工作者' }, { id: 'writers', label: '寫作者' }] }] })
    const canvasId = published.canvas.id, id = `proposal-thread-${seq}`
    return { canvasId, id, post: () => commentOnCanvas({ id, messageId: `${id}-message`, itemId: `${id}-item`, canvasId,
      anchor: { pageId: 'plan', blockId: null, shape: { kind: 'page' } }, anchorRev: 1, body }) }
  })()
  f.post()
  const seen: CodexOptions[] = []
  await drainCanvasReplies(async options => {
    seen.push(options)
    const context = JSON.parse(options.prompt).roleContext as string
    expect(options.canvas?.mcpUrl).toBeTruthy()
    expect(options.continueSessionId).toBeUndefined()
    return context.includes('market') ? answer('Choose audience', [{ id: 'audience', kind: 'ask', text: 'Audience?', options: ['Artists', 'Writers'] }])
      : context.includes('editor') ? answer('Editorial view', [{ id: 'fix', kind: 'item', text: 'Keep the audience narrow', locations: ['Proposal'] }]) : answer('Canvas view')
  })
  let read = await detail(f.canvasId)
  expect(read.threads[0].messages.slice(1).map(message => message.author)).toEqual([
    { kind: 'agent', ownerId: firstId, handle: 'market', name: 'Owner market' },
    { kind: 'agent' },
    { kind: 'agent', ownerId: secondId, handle: 'editor', name: 'Owner editor' }
  ])
  expect(read.threads[0].items[0]).toMatchObject({ state: 'dropped', handledByAgent: true })
  expect(db().prepare('SELECT COUNT(*) AS n FROM canvas_sessions WHERE canvas_id=?').get(f.canvasId)).toEqual({ n: 1 })
  const ownerReply = read.threads[0].messages[1]
  const choice = { messageId: ownerReply.id, outcomeId: 'audience', choice: 'Artists' }
  canvasHandlers['canvas.resolveOutcome'](choice)
  canvasHandlers['canvas.resolveOutcome'](choice)
  await drainCanvasReplies(async options => { seen.push(options); expect(JSON.parse(options.prompt).roleContext).toContain('Expertise market'); expect(options.continueSessionId).toBeUndefined(); return answer('Artists accepted') })
  read = await detail(f.canvasId)
  expect(read.threads[0].messages.at(-2)?.body).toBe('@market Artists')
  expect(read.threads[0].messages.at(-1)?.author.ownerId).toBe(firstId)
  expect(seen).toHaveLength(4)
  if (hostKind === 'chat') for (const options of seen) expect(JSON.parse(options.prompt).producerInputs).toBeFalsy()
  f.post(); await drainCanvasReplies(async () => { throw new Error('delivery replay ran') })
  expect((await detail(f.canvasId)).threads[0].messages).toHaveLength(6)
  if (hostKind === 'chat') {
    read = await detail(f.canvasId)
    const chosen = canvasHandlers['canvas.choose']({ id: `proposal-choice-${seq}`, canvasId: f.canvasId, proposalId: 'audience', optionIds: ['artists'],
      canvasRevisions: { [f.canvasId]: read.canvas.rev }, canvasVersion: read.canvas.version!, canvasItems: read.threads[0].items.filter(item => item.state === 'open').map(item => item.id) })
    expect(chosen.selections).toMatchObject([{ labels: ['藝術工作者'] }])
    const history = db().prepare('SELECT content FROM messages WHERE conversation_id=?').all(conversationId) as { content: string }[]
    expect(history).toHaveLength(1)
    expect(history[0].content).toContain(body)
    const saved = db().prepare('SELECT feedback FROM canvas_selections WHERE id=?').get(`proposal-choice-${seq}`) as { feedback: string }
    expect(JSON.parse(saved.feedback)[0].quotes).toContain(body)
    expect(chosen.decisions?.some(decision => decision.text.includes('藝術工作者'))).toBe(true)
  }
})
it('continues other recipients after an owner failure, forbids owner edits and keeps original user words for retry', async () => {
  canvasOwner('unsafe'); canvasOwner('helpful')
  const f = await sourceFixture(); f.post()
  editCanvasMessage({ messageId: `${f.id}-message`, body: '@unsafe @helpful explain this' })
  db().prepare('UPDATE canvas_sessions SET session_id=? WHERE canvas_id=?').run('existing-canvas-session', f.canvasId)
  await drainCanvasReplies(async options => JSON.parse(options.prompt).roleContext.includes('unsafe') ? editAnswer(f) : answer('Other reply'))
  const read = await detail(f.canvasId)
  expect(read.doc).toEqual(f.doc)
  expect(db().prepare('SELECT session_id FROM canvas_sessions WHERE canvas_id=?').get(f.canvasId)).toEqual({ session_id: 'existing-canvas-session' })
  expect(read.threads[0].messages.map(message => message.body)).toEqual(['@unsafe @helpful explain this', 'Other reply'])
  expect(read.threads[0].items[0]).toMatchObject({ state: 'open', text: '@unsafe @helpful explain this' })
  retryCanvasAgent({ threadId: f.id })
  const runner = vi.fn(async () => answer('Safe reply'))
  await drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledOnce()
  expect((await detail(f.canvasId)).threads[0].items[0]).toMatchObject({ state: 'dropped', handledByAgent: true })
})

it.each(['agent', 'quote-owner'])('retries malformed locations with the advertised contract and preserves original quotes for items authored by %s', async handle => {
  if (handle !== 'agent') canvasOwner(handle)
  const original = `@${handle} keep the original constraint verbatim`
  const f = await fixture(original); f.post()
  // The live failure: page/block objects must reject the whole reply, including a valid sibling.
  await drainCanvasReplies(async () => answer('Rejected reply', [
    { id: 'valid', kind: 'item', text: 'Valid sibling', locations: ['plan/copy'] },
    { id: 'fix', kind: 'item', text: 'Summary only', locations: [{ pageId: 'plan', blockId: 'copy' }] }
  ]))
  const failed = await detail(f.canvasId)
  expect(failed.threads[0].agent?.status).toBe('failed')
  expect(failed.threads[0].messages.map(message => message.body)).toEqual([original])
  expect(failed.threads[0].items).toHaveLength(1)
  expect(failed.threads[0].items[0]).toMatchObject({ state: 'open', text: original })
  recoverCanvasReplies()
  retryCanvasAgent({ threadId: f.id })
  const runner = vi.fn(async (options: CodexOptions) => {
    const { locationContract } = JSON.parse(options.prompt)
    // Use the exact producer-facing example; acceptance below exercises the real consumer.
    return answer('Summarized request', [{ id: 'fix', kind: 'item', text: 'Summary only', locations: locationContract.example }])
  })
  await drainCanvasReplies(runner)
  recoverCanvasReplies(); await drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledOnce()
  const read = await detail(f.canvasId)
  expect(read.threads[0].items[0]).toMatchObject({ state: 'dropped', handledByAgent: true })
  const item = read.threads[0].items.find(item => item.state === 'open')!
  expect(item.text).toBe('Summary only\n位置：plan/copy')
  expect(read.threads[0].messages).toHaveLength(2)
  expect(read.threads[0].messages[1].author).toMatchObject(handle === 'agent' ? { kind: 'agent' } : { kind: 'agent', handle })
  expect(canvasItemQuotes(canvasItem(item.id)!)).toEqual([original])
})

it.each(['queued', 'started', 'partial', 'legacy-partial'] as const)('preserves %s replies and original words when editing after restart', async mode => {
  const first = `first-${mode}`, second = `last-${mode}`
  canvasOwner(first); canvasOwner(second)
  const original = `@${first} @${second} original constraint`, edited = `@${first} @${second} edited constraint`
  const f = await fixture(original); f.post()
  if (mode === 'queued') {
    recoverCanvasReplies()
    const edit = editCanvasMessage({ messageId: `${f.id}-message`, body: edited })
    expect(edit.messages.map(message => [message.id, message.body])).toEqual([[`${f.id}-message`, edited]])
    const requests: string[] = []
    await drainCanvasReplies(async options => { requests.push(JSON.parse(options.prompt).requests[0].message); return answer() })
    expect(requests).toEqual([edited, edited])
    expect(db().prepare('SELECT body FROM canvas_user_quotes WHERE message_id=?').get(`${f.id}-message`)).toEqual({ body: edited })
    return
  }
  let finish!: (value: ReturnType<typeof answer>) => void
  let attempts = 0
  const resumed: Array<{ handle: string; messageId: string; message: string }> = []
  const running = drainCanvasReplies(async options => {
    attempts++
    if (mode !== 'started' && attempts === 1) return answer('First accepted')
    if (attempts === (mode === 'started' ? 1 : 2)) return new Promise(resolve => { finish = resolve })
    const input = JSON.parse(options.prompt)
    const handle = input.roleContext.includes(`Expertise ${first}`) ? first : second
    resumed.push(...input.requests.map((request: { messageId: string; message: string }) => ({ handle, ...request })))
    const replies = input.requests.map((request: { messageId: string }) => ({ messageId: request.messageId, ...JSON.parse(answer('Resumed answer').reply) }))
    return replies.length === 1 ? answer('Resumed answer') : { ...answer(), reply: JSON.stringify({ replies }) }
  })
  await vi.waitFor(() => expect(finish).toBeDefined())
  recoverCanvasReplies()
  // Rows already recovered by an older daemon may have lost their start timestamp.
  if (mode === 'legacy-partial') db().prepare('UPDATE canvas_reply_jobs SET started_at=NULL WHERE message_id=?').run(`${f.id}-message`)
  let edit!: ReturnType<typeof editCanvasMessage>
  try { edit = editCanvasMessage({ messageId: `${f.id}-message`, body: edited }) }
  finally { finish(answer('Interrupted response')); await running }
  expect(edit.messages.find(message => message.id === `${f.id}-message`)?.body).toBe(original)
  const newMessage = edit.messages.find(message => message.body === edited)!
  expect(newMessage.id).not.toBe(`${f.id}-message`)
  expect(db().prepare('SELECT body FROM canvas_user_quotes WHERE message_id=?').get(`${f.id}-message`)).toEqual({ body: original })
  expect(db().prepare('SELECT body FROM canvas_user_quotes WHERE message_id=?').get(newMessage.id)).toEqual({ body: edited })
  expect(resumed.filter(request => request.messageId === `${f.id}-message`).map(request => [request.handle, request.message])).toEqual(
    (mode === 'started' ? [first, second] : [second]).map(handle => [handle, original]))
  expect(resumed.filter(request => request.messageId === newMessage.id).map(request => [request.handle, request.message])).toEqual([first, second].map(handle => [handle, edited]))
  const read = await detail(f.canvasId)
  expect(read.threads[0].messages.filter(message => message.author.kind === 'agent')).toHaveLength(4)
  expect(read.threads[0].messages.filter(message => message.body === 'First accepted')).toHaveLength(mode === 'started' ? 0 : 1)
  expect(read.threads[0].messages.some(message => message.body === 'Interrupted response')).toBe(false)
  expect(read.threads[0].items.every(item => item.handledByAgent)).toBe(true)
  const replay = vi.fn(async () => answer())
  recoverCanvasReplies(); await drainCanvasReplies(replay)
  expect(replay).not.toHaveBeenCalled()
})
