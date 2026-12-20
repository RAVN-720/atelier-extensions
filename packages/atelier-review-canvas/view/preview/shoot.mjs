// Visual proof for blocks pages: builds view/preview/blocks-preview.tsx and photographs every fixture page
// in dark and light at 900 and 1400 px page widths through headless Chrome (DevTools protocol), plus the
// slides at full screen, the diagram editor mid-edit and the narrow layouts.
// `board` photographs a canvas page placed by frames instead (view/preview/board-preview.tsx): the whole plane,
// a row read closely, a board being moved and one being resized, in dark and light.
// `drawio` drives a draw.io diagram for real (view/preview/drawio-preview.tsx): the bundled editor from the core's
// out/drawio, served from its own origin with the core's rules (src/main/drawio-protocol.ts), edited with the mouse
// on the page's tab and in its canvas card; every step is checked against what the daemon stored and photographed.
// `feedback` tells the agent about a long form and edits it in place (view/preview/blocks-preview.tsx): a selection's
// 告訴 agent popover, an open comment with the agent's reply, a sentence being edited, and the popover at phone width.
// ATELIER_CHECKOUT=/path/to/atelier node view/preview/shoot.mjs <out dir> [blocks|board|drawio|feedback]   (run from the package folder)
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { deflateRawSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { viewBundle } from '../bundle-options.mjs'

const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to the core checkout whose tokens to use')
const out = resolve(process.argv[2] ?? 'preview-shots')
const mode = process.argv[3] ?? 'blocks'
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const work = mkdtempSync(join(tmpdir(), 'blocks-preview-'))
mkdirSync(out, { recursive: true })

await build({ ...viewBundle, entryPoints: [resolve(`view/preview/${mode === 'feedback' ? 'blocks' : mode}-preview.tsx`)], outfile: join(work, 'preview.js'), target: 'chrome120' })
const styles = join(checkout, 'src/renderer/styles')
const css = (variant) => ['domains/foundation.css', 'domains/theme-dark.css', ...(variant === 'stellar' ? ['themes/glass.css', 'themes/stellar.css'] : [])]
for (const variant of ['', 'stellar']) writeFileSync(join(work, `index${variant ? `-${variant}` : ''}.html`), `<!doctype html><html lang="zh-Hant"${variant ? ` data-ui-style="glass" data-ui-variant="${variant}"` : ''}><head><meta charset="utf-8">
${css(variant).map(file => `<link rel="stylesheet" data-host-css href="${mode === 'drawio' ? `/styles/${file}` : pathToFileURL(join(styles, file))}">`).join('\n')}
<link rel="stylesheet" href="preview.css">
<style>html,body{margin:0;background:var(--canvas);font-family:var(--font-reading, var(--font));} .preview-frame{box-sizing:content-box;padding:24px;} .preview-frame > .task-page.task-page{height:100%;}</style>
</head><body><div id="host-probe"></div><div id="root"></div><script>
const theme = new URLSearchParams(location.search).get('theme'); document.getElementById('host-probe').setAttribute('data-theme', theme === 'light' ? 'light' : 'dark')
</script><script src="preview.js"></script></body></html>`)

// ---- The draw.io check is served over http: the page from one origin, the editor from another ------------------
const servers = []
let pageOrigin = '', editorOrigin = ''
if (mode === 'drawio') {
  const drawioRoot = join(checkout, 'out/drawio')
  if (!existsSync(join(drawioRoot, 'index.html'))) throw new Error('Build the core\'s draw.io bundle first (npm run build:drawio in the checkout)')
  await build({ entryPoints: [join(checkout, 'src/main/drawio-protocol.ts')], bundle: true, platform: 'node', format: 'esm', outfile: join(work, 'drawio-protocol.mjs'), logLevel: 'warning' })
  const { resolveDrawioAsset, drawioAssetHeaders } = await import(pathToFileURL(join(work, 'drawio-protocol.mjs')).href)
  const listen = handler => new Promise(done => { const server = createServer(handler).listen(0, '127.0.0.1', () => { servers.push(server); done(`http://127.0.0.1:${server.address().port}`) }) })
  const reply = (response, status, body, headers = {}) => { response.writeHead(status, headers); response.end(body) }
  editorOrigin = await listen((request, response) => {
    const asset = resolveDrawioAsset(drawioRoot, new URL(request.url, 'http://x').pathname)
    if ('status' in asset) return reply(response, asset.status, String(asset.status))
    reply(response, 200, readFileSync(asset.file), drawioAssetHeaders(asset.file))
  })
  pageOrigin = await listen((request, response) => {
    const path = new URL(request.url, 'http://x').pathname
    const file = path.startsWith('/styles/') ? join(styles, path.slice(8)) : join(work, path.slice(1))
    if (path.includes('..') || !existsSync(file)) return reply(response, 404, 'not found')
    reply(response, 200, readFileSync(file), { 'content-type': file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' })
  })
}

// ---- Chrome over the DevTools protocol ------------------------------------------------
const port = 9300 + Math.floor(Math.random() * 500)
const browser = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${join(work, 'profile')}`, '--allow-file-access-from-files', '--hide-scrollbars', '--force-color-profile=srgb', '--window-size=1500,1000', 'about:blank'], { stdio: 'ignore' })
const sleep = ms => new Promise(done => setTimeout(done, ms))
let target
for (let attempt = 0; attempt < 50 && !target; attempt++) {
  await sleep(200)
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(entry => entry.type === 'page') } catch { /* not up yet */ }
}
if (!target) throw new Error('Chrome did not start')
const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
let next = 0
const pending = new Map()
socket.onmessage = message => {
  const data = JSON.parse(message.data)
  if (data.id && pending.has(data.id)) { pending.get(data.id)(data); pending.delete(data.id) }
  if (data.method === 'Runtime.exceptionThrown') console.log(`page error: ${data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text}`)
}
const send = (method, params = {}) => new Promise((done, fail) => { const id = ++next; pending.set(id, data => data.error ? fail(new Error(`${method}: ${data.error.message}`)) : done(data.result)); socket.send(JSON.stringify({ id, method, params })) })
const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
await send('Page.enable')
await send('Runtime.enable')

async function open({ page, theme, width, variant = '', height = 900, query = '' }) {
  await send('Emulation.setDeviceMetricsOverride', { width: width + 48, height, deviceScaleFactor: 1, mobile: false })
  const index = `index${variant ? `-${variant}` : ''}.html`
  await send('Page.navigate', { url: `${pageOrigin ? `${pageOrigin}/${index}` : pathToFileURL(join(work, index))}?page=${page}&width=${width}&theme=${theme}${query}` })
  for (let attempt = 0; attempt < 100; attempt++) { await sleep(100); if (await evaluate('window.__ready === true')) break }
  await settle()
}
async function settle() {
  for (let attempt = 0; attempt < 50; attempt++) { await sleep(100); if (await evaluate("!document.querySelector('.bk-page .loading-skeleton')")) break }
  await evaluate('document.fonts.ready.then(() => true)')
  await sleep(250)
}
async function shoot(name, { full = true } = {}) {
  const metrics = await send('Page.getLayoutMetrics')
  const width = Math.ceil(metrics.cssContentSize.width), height = full ? Math.ceil(metrics.cssContentSize.height) : Math.ceil(metrics.cssLayoutViewport.clientHeight)
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, clip: { x: 0, y: full ? 0 : metrics.cssVisualViewport.pageY, width, height, scale: 1 } })
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'))
  console.log(`${name}.png  ${width}×${height}`)
}
const center = async selector => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'mouse' })
async function click(selector) { const { x, y } = await center(selector); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(120) }
async function clickAt(x, y) { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(120) }
async function drag(selector, dx, dy) {
  const { x, y } = await center(selector)
  await mouse('mousePressed', x, y)
  for (let step = 1; step <= 8; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx * step / 8, y: y + dy * step / 8, button: 'left', buttons: 1 })
  await mouse('mouseReleased', x + dx, y + dy)
  await sleep(150)
}
async function type(text) { await send('Input.insertText', { text }); await sleep(80) }
async function key(name, code = name) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: name === 'Enter' ? 13 : 0 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code }) ; await sleep(80) }

async function shootBoard() {
  const press = async (x, y, type) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
  const dragBy = async (x, y, dx, dy, release) => {
    await press(x, y, 'mousePressed')
    for (let step = 1; step <= 10; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx * step / 10, y: y + dy * step / 10, button: 'left', buttons: 1 })
    if (release) await press(x + dx, y + dy, 'mouseReleased')
    await sleep(250)
  }
  const openBoard = async theme => {
    await open({ page: 'board', theme, width: 1400, height: 948 })
    for (let attempt = 0; attempt < 50; attempt++) { await sleep(100); if (await evaluate("!document.querySelector('.cv-board-image[data-loading]')")) break }
    await sleep(200)
  }
  const keyOn = async name => { await evaluate("document.querySelector('.cv-board').focus()"); await key(name, name === '0' ? 'Digit0' : name) }
  for (const theme of ['dark', 'light']) {
    // The whole plane, then the opening look (the plane's width), then a row read closely.
    await openBoard(theme)
    await keyOn('0'); await sleep(900)
    await shoot(`board-all-${theme}`)
    await openBoard(theme)
    await shoot(`board-open-${theme}`)
    for (let step = 0; step < 4; step++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 40, y: 60, deltaX: 0, deltaY: -40, modifiers: 2 }); await sleep(60) }
    await sleep(400)
    await shoot(`board-row-${theme}`)
    // Moving a board by its name (mid-drag), then resizing one by its right edge (hovered, then saved).
    await openBoard(theme)
    const name = await center('.cv-board-label[data-page="screen-1-2"] [data-move]')
    await dragBy(name.x, name.y, 60, 140, false)
    await shoot(`board-moving-${theme}`)
    await press(name.x + 60, name.y + 140, 'mouseReleased'); await sleep(400)
    const edge = await evaluate(`(() => { const r = document.querySelector('[data-resize="screen-1-1"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x - 20, y: edge.y })
    await sleep(250)
    await shoot(`board-hover-${theme}`)
    await dragBy(edge.x, edge.y, 80, 0, true)
    await sleep(400)
    await shoot(`board-resized-${theme}`)
    const saves = await evaluate("JSON.stringify(window.__daemon.calls.filter(call => call.path === 'taskPage.arrange').map(call => call.input.frames))")
    console.log(`${theme}: arrange ${saves}`)
  }
}

try {
  if (mode === 'board') await shootBoard()
  else if (mode === 'drawio') await checkDrawio()
  else if (mode === 'feedback') await shootFeedback()
  else for (const page of ['longform', 'dashboard', 'slides', 'columns', 'diagram']) for (const theme of ['dark', 'light']) for (const width of [900, 1400]) {
    await open({ page, theme, width })
    await shoot(`${page}-${theme}-${width}`)
  }
  if (mode === 'blocks') await shootBlocks()
} finally {
  socket.close()
  browser.kill()
  for (const server of servers) server.close()
  await sleep(300)
  rmSync(work, { recursive: true, force: true })
}

async function shootFeedback() {
  // The screen box of characters [start, end) of a field's words (offsets as the page counts them).
  const wordsBox = (path, start, end) => evaluate(`(() => {
    const field = document.querySelector('.bk-field[data-path="${path}"]'), walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT), range = document.createRange()
    let total = 0, began = false
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.trim() && node.data.includes('\\n')) continue
      const next = total + node.data.length
      if (!began && ${start} < next) { range.setStart(node, ${start} - total); began = true }
      if (began && ${end} <= next) { range.setEnd(node, ${end} - total); break }
      total = next
    }
    const rects = [...range.getClientRects()], first = rects[0], last = rects[rects.length - 1]
    return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 }
  })()`)
  const dragWords = async (path, start, end) => {
    const box = await wordsBox(path, start, end)
    await mouse('mousePressed', box.x1, box.y1)
    for (let step = 1; step <= 8; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x1 + (box.x2 - box.x1) * step / 8, y: box.y1 + (box.y2 - box.y1) * step / 8, button: 'left', buttons: 1 })
    await mouse('mouseReleased', box.x2, box.y2)
    await sleep(400)
  }
  const pop = name => evaluate(`!!document.querySelector('.bk-pop[aria-label="${name}"]')`)
  const must = async (check, what) => { if (!await check) throw new Error(`feedback: ${what}`) }
  for (const theme of ['dark', 'light']) {
    // A selection in the long form opens 告訴 agent; the words typed wait for 送給 agent.
    await open({ page: 'longform', theme, width: 900, height: 900 })
    await dragWords('s0.b3.markdown', 0, 16)
    await must(pop('告訴 agent 選取的文字要怎麼調整'), 'no popover for the selection')
    await type('這句改成三個重點列出來')
    await shoot(`feedback-selection-${theme}-900`, { full: false })
    // Open comments: marked words open the thread with the agent's reply; a block's comment shows at its corner.
    await open({ page: 'longform', theme, width: 900, height: 900, query: '&seed=feedback' })
    const marked = await wordsBox('s0.b3.markdown', 26, 30)
    await clickAt((marked.x1 + marked.x2) / 2, marked.y1)
    await sleep(300)
    await must(pop('留言'), 'no thread for the marked words')
    await shoot(`feedback-thread-${theme}-900`, { full: false })
    // 編輯 a sentence in place: the words keep their look; the saved change shows 交給 agent in the bar.
    await open({ page: 'longform', theme, width: 900, height: 900 })
    const lead = await wordsBox('s0.b0.lead', 3, 4)
    await clickAt(lead.x1, lead.y1)
    await sleep(300)
    await click('.bk-pop button[aria-label="編輯這一句"]')
    await sleep(200)
    await type('（第二輪）')
    await sleep(1400)
    const saved = await evaluate("JSON.stringify(window.__daemon.calls.filter(call => call.path === 'taskPage.edit').map(call => call.input.op))")
    console.log(`${theme}: text edits ${saved}`)
    await must(evaluate("!!document.querySelector('[data-editing] [contenteditable], [contenteditable][data-editing]')"), 'no editor')
    await shoot(`feedback-editing-${theme}-900`, { full: false })
  }
  // Phone width: a selection still opens 告訴 agent.
  await open({ page: 'longform', theme: 'dark', width: 390, height: 844 })
  await dragWords('s0.b3.markdown', 0, 10)
  await must(pop('告訴 agent 選取的文字要怎麼調整'), 'no popover at phone width')
  await shoot('feedback-selection-dark-390', { full: false })
}

async function shootBlocks() {
  // Long form scrolled: the contents stay at the top of the page and mark the section being read.
  for (const theme of ['dark', 'light']) {
    await open({ page: 'longform', theme, width: 1400, height: 800 })
    await evaluate('window.scrollTo(0, document.documentElement.scrollHeight * 0.55)')
    await sleep(400)
    await shoot(`longform-scrolled-${theme}-1400`, { full: false })
  }
  // Narrow pages: stacked dashboard and columns, view-only diagram.
  for (const page of ['dashboard', 'columns', 'diagram']) { await open({ page, theme: 'dark', width: 600 }); await shoot(`${page}-dark-600`) }
  // Slides at full screen.
  for (const theme of ['dark', 'light']) {
    await open({ page: 'slides', theme, width: 1400, height: 860 })
    await click('.bk-slide-thumbs button:nth-of-type(4)')
    await click('.task-page-full-button')
    await settle()
    await shoot(`slides-fullscreen-${theme}-1400`, { full: false })
  }
  // The diagram in Excalidraw: loading saves nothing; R then a drag draws a box, A then a drag draws an arrow, and the drawing is saved once it rests.
  const diagramSaves = "window.__daemon.calls.filter(call => call.path === 'taskPage.edit' && call.input.op.kind === 'diagram').length"
  for (const theme of ['dark', 'light']) for (const width of [1400, 900]) {
    await open({ page: 'diagram', theme, width })
    await sleep(1500)
    if (await evaluate(diagramSaves) !== 0) throw new Error('loading the diagram saved it')
    const stage = await evaluate(`(() => { const r = document.querySelector('.bk-dg-stage').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
    const [x, y] = [stage.x + stage.w * 0.72, stage.y + stage.h * 0.72]
    await clickAt(x, y)
    await key('r', 'KeyR')
    await mouse('mousePressed', x, y)
    for (let step = 1; step <= 8; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 18 * step, y: y + 8 * step, button: 'left', buttons: 1 })
    await mouse('mouseReleased', x + 144, y + 64)
    await key('a', 'KeyA')
    await mouse('mousePressed', x + 72, y - 10)
    for (let step = 1; step <= 8; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 72 - 10 * step, y: y - 10 - 12 * step, button: 'left', buttons: 1 })
    await mouse('mouseReleased', x - 8, y - 106)
    await sleep(1500)
    if (await evaluate(diagramSaves) !== 1) throw new Error(`drawing saved ${await evaluate(diagramSaves)} times, not once`)
    await shoot(`diagram-editing-${theme}-${width}`)
  }
  // Before and after side by side.
  await open({ page: 'slides', theme: 'dark', width: 1400 })
  await click('.bk-slide-thumbs button:nth-of-type(4)')
  await click('[aria-label="對照方式"] button:nth-of-type(2)')
  await settle()
  await shoot('compare-side-dark-1400')
  // A month's edition: the same page under the 星潮 tokens.
  for (const theme of ['dark', 'light']) { await open({ page: 'longform', theme, width: 900, variant: 'stellar' }); await shoot(`longform-stellar-${theme}-900`) }
}

async function checkDrawio() {
  const assert = (ok, what) => { if (!ok) throw new Error(`draw.io check: ${what}`); console.log(`ok  ${what}`) }
  const until = async (expression, what, timeout = 15000) => {
    for (let waited = 0; waited < timeout; waited += 150) { if (await evaluate(expression)) return; await sleep(150) }
    throw new Error(`draw.io check: timed out waiting for ${what}`)
  }
  const edits = "window.__daemon.calls.filter(call => call.path === 'taskPage.edit' && call.input.op.kind === 'drawio')"
  const stored = "window.__daemon.doc('drawio').sections[0].blocks[0].xml"
  /** A cell of the stored file, by id, on the diagram's first page. */
  const cell = id => evaluate(`(() => { const doc = new DOMParser().parseFromString(${stored}, 'application/xml'); const c = doc.getElementsByTagName('diagram')[0].querySelector('[id="${id}"]'); if (!c) return null; const g = c.querySelector('mxGeometry'); return { value: c.getAttribute('value'), x: Number(g?.getAttribute('x') ?? 0), y: Number(g?.getAttribute('y') ?? 0) } })()`)
  const firstPageIds = () => evaluate(`[...new DOMParser().parseFromString(${stored}, 'application/xml').getElementsByTagName('diagram')[0].querySelectorAll('mxCell')].map(c => c.getAttribute('id')).join(',')`)

  // The editor's frame (one at a time: the other place says it is being edited elsewhere), evaluated in its own world.
  const inEditor = async expression => {
    const { frameTree } = await send('Page.getFrameTree')
    const frame = (frameTree.childFrames ?? []).map(child => child.frame).find(entry => entry.url.startsWith(editorOrigin))
    if (!frame) return undefined
    const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'check' })
    return (await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true })).result.value
  }
  /** Where a shape's label is on the screen: its place in the editor plus the editor frame's place on the page. */
  const labelAt = async (label, place) => {
    const inner = await inEditor(`(() => { const el = [...document.querySelectorAll('.geDiagramContainer div, .geDiagramContainer text')].filter(el => el.textContent.trim() === ${JSON.stringify(label)} && !el.querySelector('div')).at(-1); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    const outer = await evaluate(`(() => { const f = document.querySelector('${place} iframe'); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.x + f.clientLeft, y: r.y + f.clientTop } })()`)
    return inner && outer ? { x: outer.x + inner.x, y: outer.y + inner.y } : null
  }
  const editorShows = async (label, place) => {
    for (let waited = 0; waited < 20000; waited += 200) { if (await labelAt(label, place)) return; await sleep(200) }
    await shoot('drawio-failed', { full: false })
    console.log(JSON.stringify((await send('Page.getFrameTree')).frameTree.childFrames?.map(child => child.frame.url)))
    console.log(await inEditor(`document.body.innerHTML.slice(0, 1500)`))
    throw new Error(`draw.io check: the editor in ${place} never showed ${label}`)
  }
  const dragShape = async (label, place, dx, dy) => {
    const at = await labelAt(label, place)
    await mouse('mousePressed', at.x, at.y)
    for (let step = 1; step <= 12; step++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + dx * step / 12, y: at.y + dy * step / 12, button: 'left', buttons: 1 }); await sleep(30) }
    await mouse('mouseReleased', at.x + dx, at.y + dy)
    await sleep(200)
  }
  const reveal = async selector => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'start' })`); await sleep(300) }
  const pageText = text => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`)
  const TAB = '[data-pane="tab"]', CARD = '.cv-board-drawio'

  await open({ page: 'drawio', theme: 'dark', width: 1400, height: 1000, query: `&drawio=${encodeURIComponent(`${editorOrigin}/index.html`)}` })

  // 1. The tab: the bundled editor opens the stored diagram; opening it saves nothing.
  await reveal(TAB)
  await editorShows('開始', TAB)
  await sleep(1500)
  assert(await evaluate(`${edits}.length`) === 0, 'opening the diagram on its tab saves nothing')
  // The editor takes the page's whole column and most of the window, not the text's reading width.
  const stage = await evaluate(`(() => { const box = document.querySelector('${TAB} .bk-dg-stage').getBoundingClientRect(), column = document.querySelector('${TAB} .bk-flow').getBoundingClientRect(); return { w: box.width, column: column.width, h: box.height, window: innerHeight } })()`)
  assert(stage.w >= stage.column - 1 && stage.h >= stage.window * 0.6, `the editor fills the column and most of the window (${Math.round(stage.w)}/${Math.round(stage.column)} × ${Math.round(stage.h)}/${stage.window})`)
  assert(await pageText('已儲存 · 第 3 版'), 'the tab says 已儲存 · 第 3 版')
  await shoot('drawio-1-tab-open', { full: false })

  // 2. Dragging a shape with the mouse saves once, as a new version, keeping every cell's id.
  const idsBefore = await firstPageIds(), checkBefore = await cell('check'), startBefore = await cell('start')
  await dragShape('開始', TAB, 160, 120)
  await until(`${edits}.length === 1`, 'the drag to be saved')
  await sleep(1200)
  assert(await evaluate(`${edits}.length`) === 1, 'the drag is saved once')
  const startAfter = await cell('start')
  assert(startAfter.x > startBefore.x && startAfter.y > startBefore.y, `the shape moved in the stored file (${startBefore.x},${startBefore.y} → ${startAfter.x},${startAfter.y})`)
  assert(await firstPageIds() === idsBefore, 'every cell keeps its id')
  assert(JSON.stringify(await cell('check')) === JSON.stringify(checkBefore), 'the shapes not touched keep their place')
  await until(`document.body.innerText.includes('已儲存 · 第 4 版')`, 'the tab to say 第 4 版')
  const handover = () => evaluate(`document.querySelector('.bk-dg-changes')?.textContent ?? ''`)
  const handoverBefore = await handover()
  assert(/你改了 \d+ 處/.test(handoverBefore), `the tab counts the person's change for 交給 agent (${handoverBefore})`)
  await shoot('drawio-2-tab-dragged', { full: false })

  // 3. The agent changes a label and adds a box: merged into the open editor (not reloaded), the person's move kept.
  await inEditor(`document.body.dataset.checkMark = 'kept'`)
  await evaluate(`(() => {
    window.__daemon.agentWrite('drawio', doc => {
      const block = doc.sections[0].blocks[0], file = new DOMParser().parseFromString(block.xml, 'application/xml')
      const page = file.getElementsByTagName('diagram')[0], root = page.getElementsByTagName('root')[0]
      page.querySelector('[id="check"]').setAttribute('value', '版本相符？（agent 改）')
      const box = new DOMParser().parseFromString('<mxCell id="agent-box" value="人工驗收" style="rounded=0;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="440" y="40" width="120" height="60" as="geometry"/></mxCell>', 'application/xml').documentElement
      root.appendChild(file.importNode(box, true))
      block.xml = new XMLSerializer().serializeToString(file)
    })
    return window.__store.refresh().then(() => true)
  })()`)
  await until(`document.body.innerText.includes('agent 剛更新了')`, 'the agent-update notice')
  await editorShows('人工驗收', TAB)
  await editorShows('版本相符？（agent 改）', TAB)
  assert(await inEditor(`document.body.dataset.checkMark`) === 'kept', 'the editor was merged into, not reloaded')
  // The agent's change is not the person's: once draw.io saves the merged file back, nothing new is saved.
  await sleep(2000)
  assert(await evaluate(`${edits}.length`) === 1, 'the merged update saves nothing more')
  assert(await handover() === handoverBefore, 'the handover still counts only the person\'s change')
  const startMerged = await cell('start')
  assert(startMerged.x === startAfter.x && startMerged.y === startAfter.y, 'the person\'s move survives the agent\'s update')
  assert((await cell('agent-box'))?.value === '人工驗收', 'the agent\'s box is in the stored file')
  await click('.bk-drawio-more')
  await shoot('drawio-3-tab-agent-merged', { full: false })
  await click('.bk-drawio-dismiss')

  // 4. Closing and reopening the task: the editor opens the stored version with both changes.
  const revBefore = await evaluate(`window.__daemon.rev('drawio')`)
  await evaluate('window.__reopen()')
  await sleep(800)
  await until(`!!document.querySelector('${TAB} iframe')`, 'the tab to open again')
  await editorShows('人工驗收', TAB)
  assert(await pageText(`已儲存 · 第 ${revBefore} 版`), `reopened at 第 ${revBefore} 版`)
  const reopenedAt = await labelAt('開始', TAB), checkAt = await labelAt('人工驗收', TAB)
  assert(reopenedAt && checkAt, 'the reopened editor shows the moved shape and the agent\'s box')
  await shoot('drawio-4-tab-reopened', { full: false })

  // 5. The canvas card: a double click edits the same diagram in place (the tab steps aside), a drag saves, Esc ends it.
  await reveal('[data-pane="canvas"]')
  await until(`!!document.querySelector('${CARD} svg[role="img"]')`, 'the card preview')
  const savesBefore = await evaluate(`${edits}.length`), checkStart = await cell('check')
  const middle = await center(CARD)
  for (const clickCount of [1, 2]) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: middle.x, y: middle.y, button: 'left', buttons: 1, clickCount })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: middle.x, y: middle.y, button: 'left', buttons: 0, clickCount })
  }
  await until(`!!document.querySelector('${CARD} iframe')`, 'the card editor')
  await editorShows('人工驗收', CARD)
  assert(await pageText('編輯中 · Esc 結束'), 'the card says 編輯中 · Esc 結束')
  assert(await pageText('這張圖正在另一處編輯'), 'the tab says the diagram is being edited elsewhere')
  await dragShape('人工驗收', CARD, 0, 140)
  await until(`${edits}.length === ${savesBefore + 1}`, 'the card drag to be saved')
  const boxMoved = await cell('agent-box')
  assert(boxMoved.y > 40, `the card drag is stored on the same page (agent box y 40 → ${boxMoved.y})`)
  assert(JSON.stringify(await cell('check')) === JSON.stringify(checkStart), 'the card edit keeps the other shapes')
  await shoot('drawio-5-card-editing', { full: false })
  await key('Escape')
  await until(`!document.querySelector('${CARD} iframe')`, 'Esc to end the card editing')
  assert(await evaluate(`!!document.querySelector('${CARD} svg[role="img"]')`), 'the card shows the diagram again after Esc')
  await shoot('drawio-6-card-done', { full: false })

  // 6. Back on the tab: 在這裡編輯 takes the editing back and shows the card's change.
  await reveal(TAB)
  if (await pageText('在這裡編輯')) await click(`${TAB} .bk-drawio-away button`)
  await editorShows('人工驗收', TAB)
  assert(await evaluate(`${edits}.length`) === savesBefore + 1, 'taking the editing back saves nothing more')
  await shoot('drawio-7-tab-after-card', { full: false })

  // 7. Export writes the stored file; a native compressed .drawio imports, stays editable and is saved expanded.
  const downloads = join(out, 'downloads')
  rmSync(downloads, { recursive: true, force: true })
  mkdirSync(downloads, { recursive: true })
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads })
  await evaluate(`[...document.querySelectorAll('${TAB} button')].find(b => b.textContent.includes('匯出 .drawio')).click()`)
  const exported = join(downloads, '送出流程.drawio')
  for (let waited = 0; waited < 5000 && !existsSync(exported); waited += 200) await sleep(200)
  const exportedText = existsSync(exported) ? readFileSync(exported, 'utf8') : ''
  assert(exportedText.startsWith('<mxfile') && exportedText.includes('id="agent-box"') && exportedText.includes('id="start"'), 'export writes the stored .drawio file')
  const model = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="imp-a" value="匯入的步驟" style="rounded=1;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="140" height="60" as="geometry"/></mxCell><mxCell id="imp-b" value="匯入的結果" style="ellipse;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="120" height="60" as="geometry"/></mxCell><mxCell id="imp-e" edge="1" parent="1" source="imp-a" target="imp-b" style="endArrow=classic;"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel>'
  const native = join(work, 'native.drawio')
  writeFileSync(native, `<mxfile host="app.diagrams.net"><diagram id="imp" name="匯入">${deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64')}</diagram></mxfile>`)
  const { root } = await send('DOM.getDocument', { depth: -1, pierce: false })
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: `${TAB} input[type="file"]` })
  const importsBefore = await evaluate(`${edits}.length`)
  await send('DOM.setFileInputFiles', { nodeId, files: [native] })
  await editorShows('匯入的步驟', TAB)
  await until(`${edits}.length > ${importsBefore}`, 'the import to be saved')
  assert(await evaluate(`${stored}.includes('id="imp-a"') && ${stored}.includes('匯入的結果')`), 'the imported compressed file is stored expanded')
  await dragShape('匯入的步驟', TAB, 0, 120)
  await until(`${edits}.length > ${importsBefore + 1}`, 'an edit of the imported diagram to be saved')
  assert((await cell('imp-a')).y > 40, 'the imported diagram stays editable')
  await shoot('drawio-8-tab-imported', { full: false })
  await evaluate(`[...document.querySelectorAll('${TAB} button')].find(b => b.textContent.includes('匯出 .drawio')).click()`)
  await sleep(1500)
  console.log(`saves: ${JSON.stringify(await evaluate(`${edits}.map(call => ({ baseRev: call.input.baseRev }))`))}`)
}
