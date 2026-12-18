(() => {
  const bridge = globalThis.atelierView
  const root = document.getElementById('root')
  const layers = {
    none: '只留在這次對話', step_goal: '步驟目標', step_skill: '步驟技能', workflow_prompt: '流程提示',
    project_rules: '專案規則', project_skill: '專案技能', routing: '分派規則', system: '系統指令', global: '全域指令'
  }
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
    section.setAttribute('aria-label', '自動回顧')
    const message = node('div', '', section)
    message.setAttribute('role', 'alert')
    const body = node('div', '', section)
    root.replaceChildren(section)
    const button = (parent, label, run) => {
      const el = node('button', label, parent)
      el.type = 'button'
      el.onclick = run
      return el
    }
    const show = next => {
      if (next.taskId !== taskId || next.revision === data?.revision) return
      data = next
      body.replaceChildren()
      if (['none', 'empty'].includes(data.state)) return
      node('h3', '自動回顧', body)
      if (data.error) node('p', data.error, body)
      if (data.state === 'running') node('p', '正在整理這次任務的回饋…', body)
      if (['pending', 'failed', 'deferred'].includes(data.state)) {
        button(body, data.state === 'pending' ? '產生回顧' : '重新產生', () => write('generate', {}))
      }
      for (const item of data.items) {
        const row = node('article', '', body)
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
        if (item.sentAt !== null) node('small', '已送出 · ' + layers[item.layer], row)
        else {
          const select = node('select', '', row)
          select.setAttribute('aria-label', '套用位置 · ' + item.what)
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
      if (items.length) button(body, '幫我整理（' + items.length + '）', () => write('apply', { items }))
      if (data.conversationId) button(body, '開啟整理對話', () => bridge.emit('openChat', data.conversationId))
    }
    async function write(action, fields) {
      if (pending || !active || current !== state) return
      pending = true
      seq++
      clearTimeout(poll)
      const key = JSON.stringify([action, fields])
      const id = retry?.key === key ? retry.id : crypto.randomUUID()
      const input = { taskId, ...fields }
      if (action !== 'update') input.requestId = id
      const timer = setTimeout(() => { body.setAttribute('aria-busy', 'true') }, 1000)
      try {
        const result = await bridge.call('reflect.' + action, input, id)
        // A replayed mobile receipt may still say running after completion.
        if (result.state === 'running') dirty = true
        retry = undefined
        message.replaceChildren()
        show(result)
        if (action === 'apply' && active && current === state && result.conversationId) bridge.emit('openChat', result.conversationId)
      } catch (error) {
        retry = error.definitive ? undefined : { key, id }
        message.textContent = error.message || '回顧尚未儲存。'
        button(message, '重試', () => write(action, fields))
      } finally {
        pending = false
        clearTimeout(timer)
        body.removeAttribute('aria-busy')
        if (dirty) read()
      }
    }
    async function read() {
      if (!active || current !== state) return
      if (pending) { dirty = true; return }
      dirty = false
      clearTimeout(poll)
      const version = ++seq
      try {
        const result = await bridge.call('reflect.get', { taskId })
        if (version !== seq) return
        if (message.dataset.read) {
          message.replaceChildren()
          delete message.dataset.read
        }
        show(result)
      } catch {
        if (version !== seq || data) return
        message.dataset.read = '1'
        message.textContent = '讀不到回顧。'
        button(message, '重試', read)
      } finally {
        // Recover from a missed host notification while this task is open.
        if (version === seq && active && current === state && data?.state === 'running') poll = setTimeout(read, 3000)
      }
    }
    const state = { taskId, receive(next) {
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
