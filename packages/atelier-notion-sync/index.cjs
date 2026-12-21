'use strict'
const { createNotion } = require('./notion.cjs')
const { createStore, round } = require('./sync.cjs')

const interval = 5 * 60_000
/** Comments from just before the sync was switched on usually still wait for an answer. */
const lookBack = 3 * 86_400_000
const reasons = {
  unauthorized: 'Notion 權杖無效，請更新。',
  restricted_resource: 'Notion 權杖沒有讀取留言的權限。',
  personal_token_required: '請使用你本人的 Notion 權杖。',
  other_account: '這個權杖屬於另一個 Notion 帳號。',
}
const explain = (e) => reasons[e?.code] || '目前無法讀取 Notion，稍後會重試。'

exports.activate = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  const store = createStore(db)
  const controller = new AbortController()
  const read = () => store.get('config') || {}
  let busy = null, status = null, closed = false
  const client = (token) => createNotion({ token, signal: controller.signal })

  async function sync() {
    const config = read()
    if (!config.enabled) return
    try {
      const token = await ws.secrets.read('token')
      const stamp = config.since
      const result = await round({
        client: client(token),
        store,
        config,
        intake: ws.intake,
        // Pausing or changing the project ends the running round.
        alive: () => !closed && read().enabled && read().since === stamp,
      })
      status = { ...result, at: Date.now() }
    } catch (e) {
      if (!closed) status = { ...status, error: explain(e) }
    }
  }
  function run() {
    busy ||= sync().finally(() => {
      busy = null
      if (closed) db.close()
    })
    return busy
  }
  const timer = setInterval(run, interval)
  timer.unref()
  run()
  context.onDispose(() => {
    clearInterval(timer)
    closed = true
    controller.abort()
    if (!busy) db.close()
  })

  const commands = {
    list: () => {
      const { self, ...config } = read()
      return { ...config, projects: ws.intake.projects(), status, busy: !!busy }
    },
    async connect({ token }) {
      if (typeof token !== 'string' || !token.trim()) throw new context.commands.ValidationError('請輸入 Notion 權杖。')
      const previous = read()
      let person
      try {
        person = await client(token.trim()).identify()
        if (previous.account && previous.account !== person.account) throw { code: 'other_account' }
      } catch (e) {
        throw new context.commands.ValidationError(explain(e))
      }
      await ws.secrets.write('token', token.trim())
      store.set('config', { ...read(), ...person })
      status = null
      run()
    },
    configure({ projectId, workflowId, enabled }) {
      const previous = read()
      const project = ws.intake.projects().find((p) => p.id === projectId)
      if (!previous.account) throw new context.commands.ValidationError('請先連接 Notion。')
      if (typeof enabled !== 'boolean' || !project) throw new context.commands.ValidationError('請選擇專案。')
      if (workflowId && !project.workflows.some((w) => w.id === workflowId))
        throw new context.commands.ValidationError('請選擇這個專案的工作流程。')
      if (previous.projectId && previous.projectId !== projectId) ws.intake.authorize(previous.projectId, false)
      ws.intake.authorize(projectId, enabled)
      store.set('config', {
        ...previous,
        projectId,
        workflowId: workflowId || null,
        enabled,
        // Editing the settings keeps the start; switching on again starts a new one.
        since: previous.enabled && enabled ? previous.since : Date.now() - (previous.since ? 0 : lookBack),
      })
      status = null
      if (enabled) run()
    },
    sync: () => void run(),
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) throw new context.commands.ValidationError('請從 Notion 同步設定操作。')
      return (await handler(input || {})) ?? { ok: true }
    })
}
