import { canvasKernel, smallKernel } from '../src/host'
import { agentPage, sectionBlockId, sectionOf } from '../view/src/shared/canvas-doc'

const before = ['before', '修改前'], after = ['after', '修改後']
const rest = smallKernel.rest_ms
const sides = [[1, before], [4, after]]

// The host provides digests. The guest chooses identities, including collision
// suffixes. Never keep a typed view over memory across a growing guest call.
function identities(guest, rows, digest, order) {
  const ids = new Array(rows.length)
  const output = size => Buffer.from(guest.memory.buffer, guest.page_output(), size).toString()
  const slot = n => {
    const address = guest.page_input(n)
    return Buffer.from(guest.memory.buffer, address, n)
  }
  for (let i = 0; i < rows.length; i++) {
    const index = order ? order[i] : i
    const { key, group, title } = rows[index]
    const first = key ?? '', second = order ? group ?? '' : ''
    const a = Buffer.byteLength(first), b = Buffer.byteLength(second)
    const bytes = slot(a + b + Buffer.byteLength(title))
    bytes.write(first)
    bytes.write(second, a)
    bytes.write(title, a + b)
    const hash = digest(output(guest.page_identity(a, b, !order)))
    slot(Buffer.byteLength(hash)).write(hash)
    ids[index] = output(guest.page_id(!order))
  }
  return ids
}

function layout(guest, { cases, producerOrder, pages }) {
  const order = producerOrder ?? [], groups = pages ?? []
  const count = order.length + cases.length + groups.reduce((n, group) => n + group.items.length, 0)
  const address = guest.order_input(count), input = new Uint32Array(guest.memory.buffer, address, count)
  const keys = new Map()
  let cursor = 0
  const put = key => {
    if (!keys.has(key)) keys.set(key, keys.size)
    input[cursor++] = keys.get(key)
  }
  for (const id of order) put(id)
  for (const row of cases) put(row.id)
  for (const group of groups) for (const id of group.items) put(id)
  const size = guest.order_plan(order.length, cases.length, keys.size)
  return new Uint32Array(guest.memory.buffer, guest.order_output(), size).slice()
}

// Bind only the pictures requested by the current cases. Never build an
// index of every old block or retain a large guest during a file copy.
function prepare({ report, previous, digest }) {
  const wanted = new Map(), keys = [], kept = new Map()
  const old = previous?.doc.pages
  const kernel = canvasKernel({
    blocks: p => old[p].blocks.length,
    target(p, b) {
      const page = old[p], block = page.blocks[b]
      if (!block.image) return 0
      const key = page.sections ? block.id : sectionBlockId(page.id, block.id)
      return wanted.get(key) ?? 0
    },
    keep(i, p, b) {
      const key = keys[i]
      kept.set(key, { path: previous.sources[key], image: old[p].blocks[b].image })
    }
  })
  const rows = report.cases
  const order = layout(kernel, report)
  const ids = identities(kernel, rows, digest, order.subarray(1, 1 + rows.length))
  if (order[0]) {
    const aliases = new Map()
    rows.forEach((row, i) => aliases.set(row, ids[i]))
    rows.forEach((row, i) => { ids[i] = aliases.get(row) })
  }
  const flags = new Uint8Array(rows.length)
  function ask(at) {
    if (!wanted.has(at)) wanted.set(at, keys.push(at))
  }
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i].before, b = rows[i].after
    const mask = flags[i] = kernel.sides(!!a, !!a?.shot, !!b, !!b?.shot)
    if (old && (mask & 2)) ask(sectionBlockId(ids[i], 'before'))
    if (old && (mask & 8)) ask(sectionBlockId(ids[i], 'after'))
  }
  kernel.select_images(keys.length, old?.length ?? 0)
  const groups = report.pages ?? []
  const groupIds = groups.length ? identities(canvasKernel(), groups, digest) : []
  return { ids, flags, kept, plan: order.slice(rows.length + 1), groups, groupIds }
}

function copier(copyPicture) {
  let wait = rest(0)
  return async input => {
    await new Promise(resolve => setTimeout(resolve, wait))
    const start = performance.now()
    try { return copyPicture(input) }
    finally { wait = rest(performance.now() - start) }
  }
}

async function report(args) {
  const { ids, flags, kept, plan, groups, groupIds } = prepare(args)
  const { report } = args, copy = copier(args.copyPicture)
  args = undefined
  const sources = {}, pages = []
  let cursor = 0
  async function page() {
    const i = plan[cursor++], row = report.cases[i], id = ids[i], blocks = []
    for (const [bit, side] of sides) {
      if (!(flags[i] & bit)) continue
      const [name, label] = side, data = row[name]
      const block = { id: name, nature: 'evidence', label }
      if (data.text) block.text = data.text
      if (data.provenance) block.provenance = data.provenance
      if (data.shot) {
        const key = sectionBlockId(id, name)
        sources[key] = data.shot.path
        const old = kept.get(key)
        try {
          const image = old && old.path === data.shot.path ? old.image : await copy(data.shot)
          if (image) block.image = image
        } catch { /* Reports retain text on a missing picture. */ }
      }
      blocks.push(block)
    }
    return { id, title: row.title, group: row.group, result: row.result, ...(row.reason ? {reason: row.reason} : {}),
      blocks, sourceCaseId: row.id }
  }
  for (const [i, group] of groups.entries()) {
    const sections = []
    for (let n = 0; n < group.items.length; n++) sections.push(sectionOf(await page()))
    pages.push(agentPage(groupIds[i], group.title, sections))
  }
  while (cursor < plan.length) pages.push(await page())
  const doc = { pages }
  for (const key of ['previewUrl','testedSha','completedAt']) if (report[key]) doc[key] = report[key]
  return { sources, doc }
}

async function source({ source, copyPicture }) {
  const pages = [], copy = copier(copyPicture)
  for (const item of source.pages) {
    const blocks = []
    for (const {imagePath, ...block} of item.blocks) {
      if (imagePath) {
        const image = await copy(imagePath)
        if (!image) throw Error('Source canvas image is not a supported picture')
        block.image = image
      }
      blocks.push(block)
    }
    pages.push({id:item.id, title:item.title, ...(item.reason ? {reason:item.reason} : {}), blocks})
  }
  return {pages, ...(source.proposals?.length ? {proposals:source.proposals} : {})}
}

export const canvasMaterializer = { report, source }
