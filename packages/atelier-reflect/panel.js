(() => {
  const bridge = globalThis.atelierView
  const root = document.getElementById('root')
  let locale
  const t = (zh, en) => locale === 'en' ? en : zh
  const layerNames = () => ({
    none: t('只留在這次對話', 'This chat only'), step_goal: t('步驟目標', 'Step goal'), step_skill: t('步驟技能', 'Step skill'), workflow_prompt: t('流程提示', 'Workflow prompt'),
    project_rules: t('專案規則', 'Project rules'), project_skill: t('專案技能', 'Project skill'), routing: t('分派規則', 'Routing rules'), system: t('系統指令', 'System instructions'), global: t('全域指令', 'Global instructions')
  })
  const node = (tag, text, parent) => {
    const element = document.createElement(tag)
    if (text) element.textContent = text
    parent.append(element)
    return element
  }
  let current
  function panel(taskId) {
    let data, seq = 0, active = false, pending = false, last, retry, poll, dirty = false
    const section = document.createElement('section')
    section.setAttribute('aria-label', t('自動回顧', 'Auto review'))
    const message = node('div', '', section)
    message.setAttribute('role', 'alert')
    const body = node('div', '', section)
    const header = node('header', '', body)
    const list = node('div', '', body)
    const footer = node('footer', '', body)
    list.dataset.appendScope = taskId
    const scope = ['reflect.get', taskId]
    const rows = new Map()
    root.replaceChildren(section)
    const button = (parent, label, run) => {
      const el = node('button', label, parent)
      el.type = 'button'
      el.onclick = run
      return el
    }
    const show = (next, force = false) => {
      const layers = layerNames()
      if (next.taskId !== taskId || !force && next.revision === data?.revision) return
      data = next
      header.replaceChildren()
      footer.replaceChildren()
      const present = new Set(next.items.map(item => item.id))
      for (const [id, entry] of rows) {
        if (present.has(id)) continue
        entry.row.remove()
        rows.delete(id)
      }
      if (['none', 'empty'].includes(data.state)) return
      node('h3', t('自動回顧', 'Auto review'), header)
      if (data.error) node('p', data.error, header)
      if (data.state === 'running') node('p', t('正在整理這次任務的回饋…', 'Reviewing feedback on this task…'), header)
      if (['pending', 'failed', 'deferred'].includes(data.state)) {
        button(header, data.state === 'pending' ? t('產生回顧', 'Create review') : t('重新產生', 'Regenerate'), () => write('generate', {}))
      }
      let previous
      for (const item of data.items) {
        const old = rows.get(item.id)
        const row = old?.row ?? document.createElement('article')
        const before = previous ? previous.nextSibling : list.firstChild
        if (row !== before) list.insertBefore(row, before)
        previous = row
        const raw = JSON.stringify(item)
        if (!force && old?.raw === raw) continue
        row.dataset.appendKey = item.id
        rows.set(item.id, { row, raw })
        row.replaceChildren()
        const label = node('label', '', row)
        if (item.sentAt === null) {
          const box = node('input', '', label)
          box.type = 'checkbox'
          box.checked = item.selected
          box.onchange = () => {
            const selected = box.checked
            box.checked = item.selected
            write('update', { itemId: item.id, selected })
          }
        }
        node('strong', item.what, label)
        node('p', item.rule, row)
        node('small', item.reason, row)
        if (item.sentAt !== null) node('small', t('已送出 · ', 'Sent · ') + layers[item.layer], row)
        else {
          const select = node('select', '', row)
          select.setAttribute('aria-label', t('套用位置 · ', 'Apply to · ') + item.what)
          for (const [key, value] of Object.entries(layers)) node('option', value, select).value = key
          select.value = item.layer
          select.onchange = () => {
            const layer = select.value
            select.value = item.layer
            write('update', { itemId: item.id, layer })
          }
        }
      }
      const items = data.items.filter(row => row.selected && row.sentAt === null).map(row => ({ itemId: row.id, layer: row.layer }))
      if (items.length) button(footer, t('幫我整理（', 'Apply (') + items.length + t('）', ')'), () => write('apply', { items }))
      if (data.conversationId) button(footer, t('開啟整理對話', 'Open review chat'), () => bridge.emit('openChat', data.conversationId))
    }
    async function write(action, fields) {
      if (pending || !active || current !== state) return
      pending = true
      const before = data
      const key = JSON.stringify([action, fields])
      const id = retry?.key === key ? retry.id : crypto.randomUUID()
      const input = { taskId, ...fields }
      if (action !== 'update') input.requestId = id
      const timer = setTimeout(() => { body.setAttribute('aria-busy', 'true') }, 1000)
      try {
        const result = await bridge.call('reflect.' + action, input, id)
        // A concurrent read may already have a newer revision than a replayed receipt.
        seq++
        if (result.state === 'running' || before !== data) dirty = true
        retry = undefined
        message.replaceChildren()
        if (before === data && current === state && result.taskId === taskId) {
          show(result)
          void bridge.saveConfirmed?.(scope, result)?.catch(() => {})
        }
        if (action === 'apply' && active && current === state && result.conversationId) bridge.emit('openChat', result.conversationId)
      } catch (error) {
        retry = error.definitive ? undefined : { key, id }
        message.textContent = error.message || t('回顧尚未儲存。', 'Review could not be saved.')
        button(message, t('重試', 'Retry'), () => write(action, fields))
      } finally {
        pending = false
        clearTimeout(timer)
        body.removeAttribute('aria-busy')
        if (dirty) read()
      }
    }
    async function read() {
      if (!active || current !== state) return
      dirty = pending
      clearTimeout(poll)
      const version = ++seq
      let failed = false
      if (!data) void bridge.readConfirmed?.(scope)?.then(saved => {
        if (active && current === state && !data && saved?.taskId === taskId && Array.isArray(saved.items)) show(saved)
      }).catch(() => {})
      try {
        const live = bridge.call('reflect.get', { taskId })
        const result = await (bridge.trackRead?.(live, scope) ?? live)
        if (version !== seq || result.taskId !== taskId) return
        if (result.revision !== data?.revision) void bridge.saveConfirmed?.(scope, result)?.catch(() => {})
        show(result)
      } catch {
        failed = true
      } finally {
        if (version === seq && active && current === state && (failed || data?.state === 'running')) poll = setTimeout(read, 3000)
      }
    }
    const state = { taskId, receive(next) {
      if (locale !== next.locale) {
        locale = next.locale
        section.setAttribute('aria-label', t('自動回顧', 'Auto review'))
        if (data) show(data, true)
      }
      const refresh = next.active && (!active || last !== next.revision)
      active = next.active
      last = next.revision
      if (!active) { clearTimeout(poll); seq++ }
      else if (refresh) read()
    } }
    return state
  }
  bridge.onState(next => {
    const id = next.params?.taskId
    if (current && current.taskId !== id) current.receive({ active: false })
    if (!id) { current = undefined; root.replaceChildren(); return }
    if (id !== current?.taskId) current = panel(id)
    current.receive(next)
  })
})()
