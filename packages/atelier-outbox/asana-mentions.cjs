'use strict'

const task = /^https:\/\/app\.asana\.com\/(?:0\/\d+|1\/\d+\/(?:project\/\d+\/)?task)\/([1-9]\d*)(?:\/f)?\/?(?:\?[^#\s]*)?$/
const gid = id => typeof id === 'string' && /^[1-9]\d{0,31}$/.test(id)

async function asanaMentions({ target, query, request }) {
  const id = task.exec(target)?.[1]
  if (!gid(id)) throw new Error('請確認 Asana 任務網址。')
  // The task's workspace is authoritative. A legacy URL has only a project and a task.
  const { data } = await request('/tasks/' + id + '?opt_fields=workspace.gid')
  const workspace = data?.workspace?.gid
  if (data?.gid !== id || !gid(workspace)) throw new Error('無法確認這個 Asana 任務的工作區。')
  const result = await request('/workspaces/' + workspace + '/typeahead?resource_type=user&count=10&query=' + encodeURIComponent(query))
  if (!Array.isArray(result?.data)) throw new Error('無法查詢此 Asana 工作區可標註的人。')
  const people = new Map()
  for (const user of result.data) {
    if (!gid(user?.gid) || (user.resource_type && user.resource_type !== 'user') || typeof user.name !== 'string') continue
    const name = user.name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120)
    if (name) people.set(user.gid, { id: user.gid, label: '@' + name })
  }
  const options = [...people.values()].slice(0, 10)
  // Compact users have no email. Show the distinguishing GID only for duplicate names.
  for (const option of options) if (options.some(other => other.id !== option.id && other.label === option.label)) option.detail = option.id
  return options
}

module.exports = { asanaMentions }
